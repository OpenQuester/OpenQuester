import { afterAll, afterEach, beforeAll, describe, expect, it } from "@jest/globals";
import { container } from "tsyringe";
import { MINUTE_MS } from "domain/constants/time";
import { INSTANT_BUZZER_SETTINGS } from "tests/socket/game/utils/SocketGameTestLobbyUtils";
import { GameActionType } from "domain/enums/GameActionType";
import { TEST_TIMEOUTS } from "tests/utils/TestTimeouts";
import { SocketIOEvents, SocketIOGameEvents } from "domain/enums/SocketIOEvents";
import { PackageStore } from "infrastructure/database/repositories/PackageStore";
import { RedisRepository } from "infrastructure/database/repositories/RedisRepository";
import { SocketGameTestSuite } from "tests/socket/game/utils/SocketGameTestSuite";
import { PackageUtils } from "tests/utils/PackageUtils";

describe("Picking from the current round", () => {
  let suite: SocketGameTestSuite;
  beforeAll(async () => {
    suite = await SocketGameTestSuite.start();
  });
  afterEach(async () => {
    await suite?.reset();
  });
  afterAll(async () => {
    await suite?.stop();
  });

  it("rejects future, prior and mismatched picks without changing state or scores", () =>
    suite.scenario(async (scenario) => {
      const { utils } = suite;
      utils.gameSettings = {
        ...INSTANT_BUZZER_SETTINGS,
        timers: { ...INSTANT_BUZZER_SETTINGS.timers, roundMs: 5 * MINUTE_MS }
      };
      const { gameId, playerSockets, playerUsers, showmanSocket } =
        await utils.setupGameTestEnvironment(suite.userRepo, suite.app, 1, 0, false);
      await utils.startGame(showmanSocket);
      const store = container.resolve(PackageStore);
      const first = await utils.getFirstAvailableQuestionId(gameId);
      const second = (await store.getRound(gameId, 1))!.themes[0].questions[0].id;

      const rejectPick = async (questionId: number) => {
        const before = await utils.getGameFromGameService(gameId);
        expect(before.gameState.currentTurnPlayerId).toBe(playerUsers[0].id);
        const player = playerSockets[0];
        const recipients = [player, showmanSocket].map((socket) => scenario.actor(socket));
        const mark = scenario.mark();
        const accepted = utils.waitForSubmittedActions(gameId, 1, GameActionType.QUESTION_PICK);
        const rejected = scenario.waitForEvent<{ message: string }>(player, SocketIOEvents.ERROR);
        scenario.actor(player).emit(SocketIOGameEvents.QUESTION_PICK, { questionId });
        const [error] = await Promise.all([rejected, accepted]);
        await scenario.assert.waitForActionsComplete({ gameId });
        await scenario.assert.noInboundMany({
          actors: recipients,
          event: SocketIOGameEvents.QUESTION_DATA,
          afterSequence: mark,
          durationMs: TEST_TIMEOUTS.SOCKET_NO_EVENT_WAIT_MS
        });
        expect(error.message).toBe("Question not found");
        const after = await utils.getGameFromGameService(gameId);
        expect(after.gameState).toEqual(before.gameState);
        expect(after.players.map((p) => p.score)).toEqual(before.players.map((p) => p.score));
      };
      await rejectPick(second);

      // An invalid pick must not advance an expired round.
      const game = await utils.getGameFromGameService(gameId);
      game.gameState.roundStartedAt = Date.now() - 6 * MINUTE_MS;
      await utils.updateGame(game);
      await rejectPick(second);
      await utils.progressToNextRound(showmanSocket);
      await rejectPick(first);

      const redis = container.resolve(RedisRepository);
      const key = store.getPackageKey(gameId);
      const current = await store.getQuestionWithTheme(gameId, second);
      await redis.hset(key, {
        [`q:${first}`]: JSON.stringify(current!.question),
        [`q:${first}:theme`]: JSON.stringify(current!.theme)
      });
      await rejectPick(first);

      const accepted = utils.waitForSubmittedActions(gameId, 1, GameActionType.QUESTION_PICK);
      await Promise.all([utils.pickQuestion(showmanSocket, second, playerSockets), accepted]);
      await scenario.assert.waitForActionsComplete({ gameId });
      expect(
        (await utils.getGameState(gameId))!.currentRound!.themes[0].questions[0].isPlayed
      ).toBe(true);
    }));

  it("discards stale questions and cached rounds when replacing the game package", () =>
    suite.scenario(async () => {
      const store = container.resolve(PackageStore);
      const key = store.getPackageKey("SWAP");
      const redis = container.resolve(RedisRepository);
      await redis.hset(key, {
        "q:999": "{}",
        "q:999:theme": "{}",
        "round:9": "{}",
        "roundState:9": "{}"
      });
      const pack = new PackageUtils().createTestPackageData({ id: 1, username: "owner" }, false);
      pack.rounds = pack.rounds.slice(0, 1);
      const theme = pack.rounds[0].themes[0];
      theme.id = 10;
      theme.questions = theme.questions.map((question, index) => ({ ...question, id: index + 1 }));
      await store.storePackage("SWAP", pack);
      expect(await store.getQuestionWithTheme("SWAP", 999)).toBeNull();
      expect(await store.getRound("SWAP", 9)).toBeNull();
      expect(await store.getQuestionWithTheme("SWAP", 1)).toMatchObject({
        question: { id: 1 },
        theme: { id: 10 }
      });
      expect(await redis.hmget(key, ["q:999", "q:999:theme", "round:9", "roundState:9"])).toEqual([
        null,
        null,
        null,
        null
      ]);
      const expiry = await redis.multi().ttl(key).exec();
      expect(expiry?.[0][1]).toBeGreaterThan(0);
    }));
});
