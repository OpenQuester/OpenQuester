import { afterAll, afterEach, beforeAll, describe, expect, it, jest } from "@jest/globals";
import { container } from "tsyringe";

import { GameActionExecutor } from "application/executors/GameActionExecutor";
import {
  DrainStatus,
  GameActionLockService
} from "application/services/lock/GameActionLockService";
import { GameActionQueueService } from "application/services/queue/GameActionQueueService";
import { UserService } from "application/services/user/UserService";
import { GameExpirationHandler } from "application/handlers/GameExpirationHandler";
import { ACTION_QUEUE_LIMITS, SYSTEM_PLAYER_ID, SYSTEM_SOCKET_ID } from "domain/constants/game";
import {
  actionRateKey,
  gameKey,
  lockKey,
  queueBytesKey,
  queueKey,
  timerKey
} from "domain/constants/redisKeys";
import { ClientResponse } from "domain/enums/ClientResponse";
import { GameActionType } from "domain/enums/GameActionType";
import { HttpStatus } from "domain/enums/HttpStatus";
import { ClientError } from "domain/errors/ClientError";
import { type GameAction } from "domain/types/action/GameAction";
import { asUserId } from "domain/types/ids";
import { RedisRepository } from "infrastructure/database/repositories/RedisRepository";
import { SocketIOEvents, SocketIOGameEvents } from "domain/enums/SocketIOEvents";
import { SOCKET_ACTION_MAP } from "presentation/controllers/io/SocketActionMap";
import { SocketGameTestSuite } from "tests/socket/game/utils/SocketGameTestSuite";

describe("Game action admission", () => {
  const gameId = "TEST";
  let suite: SocketGameTestSuite;
  let redis: RedisRepository;
  let queue: GameActionQueueService;
  let locks: GameActionLockService;

  beforeAll(async () => {
    suite = await SocketGameTestSuite.start();
    redis = container.resolve(RedisRepository);
    queue = container.resolve(GameActionQueueService);
    locks = container.resolve(GameActionLockService);
  });

  afterEach(async () => {
    await suite?.reset();
  });

  afterAll(async () => {
    await suite?.stop();
  });

  function action(id: number, playerId = id): GameAction {
    return {
      id: String(id),
      type: GameActionType.PLAYER_READY,
      gameId,
      playerId,
      socketId: "socket-" + playerId,
      timestamp: new Date(),
      userData: { id: asUserId(playerId), gameId, mutedUntil: null },
      payload: {}
    };
  }

  const enqueue = (item: GameAction) => queue.queueActionAndTryStartProcessor(item);
  const pop = (token: string) =>
    locks.drainAndReacquire(
      lockKey(gameId),
      queueKey(gameId),
      gameKey(gameId),
      timerKey(gameId),
      token,
      20,
      60
    );

  it("rejects extra fields for every empty game event before admission", () =>
    suite.scenario(async (scenario) => {
      const { gameId, showmanSocket } = await suite.utils.setupGameTestEnvironment(
        suite.userRepo,
        suite.app,
        1,
        0
      );
      for (const entry of SOCKET_ACTION_MAP) {
        if (entry.inputValidator || entry.actionType === GameActionType.DISCONNECT) {
          continue;
        }
        const probe = scenario.createAcceptedActionProbe({ gameId, actionType: entry.actionType });
        const rejected = scenario.waitForEvent(showmanSocket, SocketIOEvents.ERROR);
        scenario.actor(showmanSocket).emit(entry.event, { extra: "unexpected" });
        await rejected;
        expect(probe.records()).toHaveLength(0);
      }
    }));

  it("keeps malformed and unauthorized lifecycle commands out of the FIFO", () =>
    suite.scenario(async (scenario) => {
      const { utils, userRepo, app } = suite;
      const { gameId, showmanSocket, spectatorSockets } = await utils.setupGameTestEnvironment(
        userRepo,
        app,
        1,
        1
      );
      const spectator = spectatorSockets[0];
      const probe = scenario.createAcceptedActionProbe({
        gameId,
        actionType: GameActionType.START
      });
      const identity = (await utils.getSocketUserData(spectator))!.id;
      await redis.del(actionRateKey(identity));
      for (const payload of [
        { extra: "unexpected" },
        ["extra"],
        "extra",
        { scriptQuestionId: 1 }
      ]) {
        const rejected = scenario.waitForEvent(spectator, SocketIOEvents.ERROR);
        scenario.actor(spectator).emit(SocketIOGameEvents.START, payload);
        await rejected;
      }
      expect(await redis.get(actionRateKey(identity))).toBeNull();
      for (const event of [
        SocketIOGameEvents.START,
        SocketIOGameEvents.GAME_PAUSE,
        SocketIOGameEvents.GAME_UNPAUSE,
        SocketIOGameEvents.NEXT_ROUND
      ]) {
        const denied = scenario.waitForEvent(spectator, SocketIOEvents.ERROR);
        scenario.actor(spectator).emit(event, {});
        await denied;
      }
      expect(probe.records()).toHaveLength(0);
      // A game saved on the previous server version only has the roster.
      await redis.pipeline().hdel(gameKey(gameId), "activeShowmanId").exec();
      await utils.startGame(showmanSocket);
      await scenario.assert.waitForActionsComplete({ gameId });
      expect(probe.records()).toHaveLength(1);
    }));

  it("recovers a legacy FIFO after its lock expired without accepting the triggering action", () =>
    suite.scenario(async (scenario) => {
      const key = queueKey(gameId);
      await redis.rpush(key, queue.serializeAction(action(1)));
      const probe = scenario.createAcceptedActionProbe({
        gameId,
        actionType: GameActionType.PLAYER_READY
      });
      const result = await enqueue(action(2));
      expect(result.drainOnly).toBe(true);
      expect(probe.records()).toHaveLength(0);
      expect(await queue.getQueueLength(gameId)).toBe(1);
      const first = await pop(result.lockToken);
      if (first.status !== DrainStatus.ACTION_POPPED) {
        throw new Error("Missing legacy action");
      }
      expect(JSON.parse(first.action).id).toBe("1");
      expect(await pop(first.token)).toEqual({ status: DrainStatus.QUEUE_EMPTY });
      expect((await enqueue(action(3))).shouldProcessQueue).toBe(true);
    }));

  it.each([GameActionType.LEAVE, GameActionType.DISCONNECT])(
    "admits a disconnect once after draining a stale %s for a rejoined player",
    (type) =>
      suite.scenario(async (scenario) => {
        const { gameId, playerSockets, playerUsers, showmanSocket } =
          await suite.utils.setupGameTestEnvironment(suite.userRepo, suite.app, 2, 0);
        await scenario.assert.waitForActionsComplete({ gameId });
        // A legacy queue without a byte counter forces drainOnly on the first attempt.
        const staleCleanup = {
          ...action(1, playerUsers[1].id),
          gameId,
          type,
          userData: undefined,
          socketId: "revoked-socket"
        };
        await redis.rpush(queueKey(gameId), queue.serializeAction(staleCleanup));

        const probe = scenario.createAcceptedActionProbe({
          gameId,
          actionType: GameActionType.DISCONNECT
        });
        const accepted = probe.waitForCount(1);
        const left = scenario.waitForEvent(showmanSocket, SocketIOGameEvents.LEAVE);
        const disconnected = scenario.waitForEvent(playerSockets[0], "disconnect");
        scenario.actor(playerSockets[0]).disconnect();
        await Promise.all([disconnected, accepted, left]);
        await scenario.assert.waitForActionsComplete({ gameId });
        expect(probe.records()).toHaveLength(1);
        const game = await suite.utils.getGameFromGameService(gameId);
        const active = game.getActivePlayers().map((player) => player.meta.id);
        expect(active).not.toContain(playerUsers[0].id);
        expect(active).toContain(playerUsers[1].id);
      })
  );

  it("retries the original forced leave after revocation when the reserve is busy", () =>
    suite.scenario(async (scenario) => {
      const { gameId, playerSockets, playerUsers, showmanSocket } =
        await suite.utils.setupGameTestEnvironment(suite.userRepo, suite.app, 1, 0);
      await scenario.assert.waitForActionsComplete({ gameId });
      const probe = scenario.createAcceptedActionProbe({
        gameId,
        actionType: GameActionType.LEAVE
      });
      const accepted = probe.waitForCount(1);
      const left = scenario.waitForEvent(showmanSocket, SocketIOGameEvents.LEAVE);
      const disconnected = scenario.waitForEvent(playerSockets[0], "disconnect");
      const admission = jest
        .spyOn(queue, "queueActionAndTryStartProcessor")
        .mockRejectedValueOnce(
          new ClientError(ClientResponse.TOO_MANY_REQUESTS, HttpStatus.TOO_MANY_REQUESTS)
        );
      try {
        const revoked = container.resolve(UserService).revokeSocket(playerUsers[0].id, "moderation");
        await Promise.all([revoked, disconnected, accepted, left]);
        await scenario.assert.waitForActionsComplete({ gameId });
        expect(admission).toHaveBeenCalledTimes(2);
        expect(admission.mock.calls[1]).toEqual(admission.mock.calls[0]);
        expect(probe.records()).toHaveLength(1);
        const game = await suite.utils.getGameFromGameService(gameId);
        expect(game.getActivePlayers().map((player) => player.meta.id)).not.toContain(
          playerUsers[0].id
        );
      } finally {
        admission.mockRestore();
      }
    }));

  it("preserves timer identity on busy admission and never retries an accepted timer", () =>
    suite.scenario(async () => {
      const timer = {
        ...action(1, SYSTEM_PLAYER_ID),
        type: GameActionType.TIMER_QUESTION_SHOWING_EXPIRED,
        socketId: SYSTEM_SOCKET_ID,
        userData: undefined
      };
      const original = { id: timer.id, timestamp: new Date(timer.timestamp) };
      const busy = new ClientError(ClientResponse.TOO_MANY_REQUESTS, HttpStatus.TOO_MANY_REQUESTS);
      const admission = jest
        .spyOn(queue, "queueActionAndTryStartProcessor")
        .mockRejectedValueOnce(busy)
        .mockResolvedValueOnce({ shouldProcessQueue: true, lockToken: "owner" });
      const drain = jest.spyOn(locks, "drainAndReacquire").mockRejectedValueOnce(busy);
      try {
        await expect(container.resolve(GameActionExecutor).submitAction(timer)).rejects.toBe(busy);
        expect(admission).toHaveBeenCalledTimes(2);
        expect(admission.mock.calls[0][0]).toMatchObject(original);
        expect(admission.mock.calls[1][0]).toMatchObject(original);
        expect(drain).toHaveBeenCalledTimes(1);
      } finally {
        drain.mockRestore();
        admission.mockRestore();
      }
    }));

  it.each([
    action(1),
    { ...action(2), type: GameActionType.LEAVE },
    {
      ...action(3),
      type: GameActionType.ADMIN_GAME_CLOSE,
      socketId: SYSTEM_SOCKET_ID,
      userData: undefined
    }
  ])("does not retry rejected $type commands", (command) =>
    suite.scenario(async () => {
      const busy = new ClientError(ClientResponse.TOO_MANY_REQUESTS, HttpStatus.TOO_MANY_REQUESTS);
      const admission = jest
        .spyOn(queue, "queueActionAndTryStartProcessor")
        .mockRejectedValueOnce(busy);
      try {
        await expect(container.resolve(GameActionExecutor).submitAction(command)).rejects.toBe(
          busy
        );
        expect(admission).toHaveBeenCalledTimes(1);
      } finally {
        admission.mockRestore();
      }
    })
  );

  it("ignores auxiliary expiration notifications when maintaining game indexes", () =>
    suite.scenario(async () => {
      const handler = container.resolve(GameExpirationHandler);
      expect(handler.supports(gameKey(gameId))).toBe(true);
      for (const key of [
        actionRateKey(1),
        queueKey(gameId),
        queueBytesKey(queueKey(gameId)),
        lockKey(gameId)
      ]) {
        expect(handler.supports(key)).toBe(false);
      }
    }));

  it("bounds competing producers and drains accepted work in order, including a reserved system action", () =>
    suite.scenario(async () => {
      const { token } = await locks.acquireLock(gameId);
      const results = await Promise.allSettled(
        Array.from({ length: ACTION_QUEUE_LIMITS.count + 8 }, (_, i) => enqueue(action(i + 1)))
      );
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(
        ACTION_QUEUE_LIMITS.count
      );
      expect(await queue.getQueueLength(gameId)).toBe(ACTION_QUEUE_LIMITS.count);
      const system = {
        ...action(999),
        socketId: SYSTEM_SOCKET_ID,
        userData: undefined,
        type: GameActionType.PAUSE
      };
      await enqueue(system);
      const first = await pop(token);
      expect(first).toMatchObject({
        status: DrainStatus.ACTION_POPPED,
        action: expect.any(String)
      });
      if (first.status !== DrainStatus.ACTION_POPPED) {
        throw new Error("Missing queued action");
      }
      expect(JSON.parse(first.action).id).toBe("1");
      await expect(enqueue(action(1000))).rejects.toThrow(ClientResponse.TOO_MANY_REQUESTS);
      const second = await pop(first.token);
      expect(second.status).toBe(DrainStatus.ACTION_POPPED);
      await enqueue(action(1001));
      expect(await queue.getQueueLength(gameId)).toBe(ACTION_QUEUE_LIMITS.count);
    }));

  it("accounts for UTF-8 bytes, expires abandoned work and refunds bytes on each pop", () =>
    suite.scenario(async () => {
      const { token } = await locks.acquireLock(gameId);
      const item = { ...action(1), payload: { text: "ї".repeat(50000) } };
      const bytes = Buffer.byteLength(queue.serializeAction(item));
      const count = Math.floor(ACTION_QUEUE_LIMITS.bytes / bytes);
      expect(count).toBeGreaterThan(0);
      for (let i = 0; i < count; i++) {
        await enqueue(item);
      }
      await expect(enqueue(item)).rejects.toThrow(ClientResponse.TOO_MANY_REQUESTS);
      const key = queueBytesKey(queueKey(gameId));
      expect(await redis.get(key)).toBe(String(bytes * count));
      const ttl = await redis.pipeline().ttl(queueKey(gameId)).ttl(key).exec();
      for (const [, value] of ttl!) {
        expect(value).toBeGreaterThan(0);
        expect(value).toBeLessThanOrEqual(ACTION_QUEUE_LIMITS.ttlSeconds);
      }
      let owner = token;
      await redis.pipeline().expire(queueKey(gameId), 10).expire(key, 10).exec();
      for (let i = 0; i < count; i++) {
        const result = await pop(owner);
        if (result.status !== DrainStatus.ACTION_POPPED) {
          throw new Error("Missing queued action");
        }
        owner = result.token;
        const remaining = count - i - 1;
        if (remaining) {
          const refreshed = await redis.pipeline().ttl(queueKey(gameId)).ttl(key).exec();
          for (const [, value] of refreshed!) {
            expect(value).toBeGreaterThan(10);
          }
        }
        expect(await redis.get(key)).toBe(remaining ? String(bytes * remaining) : null);
      }
      expect(await pop(owner)).toEqual({ status: DrainStatus.QUEUE_EMPTY });
      expect((await enqueue(item)).shouldProcessQueue).toBe(true);
    }));

  it("shares the identity budget across games and sockets while allowing other users", () =>
    suite.scenario(async () => {
      const playerId = 42;
      await redis.set(actionRateKey(playerId), String(ACTION_QUEUE_LIMITS.perSecond - 1), 1000);
      await enqueue(action(1, playerId));
      await expect(
        enqueue({ ...action(2, playerId), socketId: "replacement", gameId: "NEXT" })
      ).rejects.toThrow(ClientResponse.TOO_MANY_REQUESTS);
      expect(await queue.getQueueLength("NEXT")).toBe(0);
      expect(await locks.isLocked("NEXT")).toBe(false);
      await enqueue(action(3, 43));
      await enqueue({ ...action(4, playerId), type: GameActionType.DISCONNECT });
      expect(await queue.getQueueLength(gameId)).toBe(3);
    }));
});
