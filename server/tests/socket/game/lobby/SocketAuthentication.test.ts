import { afterAll, afterEach, beforeAll, describe, expect, it } from "@jest/globals";
import { container } from "tsyringe";
import { SocketUserDataService } from "application/services/socket/SocketUserDataService";
import { type RealtimeGateway } from "application/ports/realtime/RealtimeGateway";
import { DI_TOKENS } from "shared/di/tokens";
import { createHttpTestClient, type HttpTestClient } from "tests/e2e/harness/HttpTestClient";
import { socketCredentials } from "tests/e2e/harness/socketCredentials";
import { SocketGameTestSuite } from "tests/socket/game/utils/SocketGameTestSuite";

describe("Game socket authentication", () => {
  let suite: SocketGameTestSuite;
  let http: HttpTestClient;
  let sessions: SocketUserDataService;
  beforeAll(async () => {
    suite = await SocketGameTestSuite.start();
    http = createHttpTestClient(suite.serverUrl);
    sessions = container.resolve(SocketUserDataService);
  });
  afterEach(async () => {
    await suite?.reset();
  });
  afterAll(async () => {
    await suite?.stop();
  });

  const bind = (cookie: string, body: { socketId: string; challenge?: string }) =>
    http.post("/v1/auth/socket").set("Cookie", cookie).send(body);

  it("rejects a room name and an unused socket ID without disturbing any connection", () =>
    suite.scenario(async () => {
      const { utils, app, userRepo } = suite;
      const { gameId, showmanSocket, playerSockets } = await utils.setupGameTestEnvironment(
        userRepo,
        app,
        1,
        0
      );
      const { cookie, user } = await utils.createAndLoginUser(userRepo, app, "socket_visitor");
      const first = await bind(cookie[0], { socketId: gameId });
      const second = await bind(cookie[0], { socketId: "unused_connection_id" });
      expect([first.status, second.status]).toEqual([400, 400]);
      const guest = await utils.createUnauthenticatedGameClient();
      const proof = await socketCredentials(guest);
      const host = await sessions.getSocketData(showmanSocket.id!);
      for (const socketId of [gameId, showmanSocket.id!, "unused_connection_id"]) {
        await bind(cookie[0], { ...proof, socketId }).expect(400);
      }
      expect(await sessions.getSocketData(showmanSocket.id!)).toEqual(host);
      expect(await sessions.getSocketData(gameId)).toBeNull();
      expect(await sessions.findSocketIdByUserId(user.id)).toBeNull();
      expect(showmanSocket.connected).toBe(true);
      expect(playerSockets[0].connected).toBe(true);
      await utils.startGame(showmanSocket);
    }));

  it("requires an unused challenge from the same live socket before changing a binding", () =>
    suite.scenario(async () => {
      const { utils, app, userRepo } = suite;
      const { socket, cookie, user } = await utils.createGameClient(app, userRepo);
      const next = await utils.createUnauthenticatedGameClient();
      const another = await utils.createUnauthenticatedGameClient();
      const superseded = await socketCredentials(next);
      const challenge = await socketCredentials(next);
      await bind(cookie[0], superseded).expect(400);
      for (const socketId of [another.id!, "unused_connection_id"]) {
        await bind(cookie[0], { ...challenge, socketId }).expect(400);
        expect(await sessions.getSocketData(socketId)).toBeNull();
      }
      expect(await sessions.findSocketIdByUserId(user.id)).toBe(socket.id);
      expect(socket.connected).toBe(true);
      const replaced = suite.currentScenario.waitForEvent(socket, "disconnect");
      await bind(cookie[0], challenge).expect(200);
      await replaced;
      await bind(cookie[0], challenge).expect(400);
      expect(await sessions.findSocketIdByUserId(user.id)).toBe(next.id);
      await sessions.revoke(user.id, next.id);
      await bind(cookie[0], challenge).expect(400);
      expect(await sessions.findSocketIdByUserId(user.id)).toBeNull();
    }));

  it("replaces only the owned socket when another connection shares its room", () =>
    suite.scenario(async (scenario) => {
      const { utils, app, userRepo } = suite;
      const { gameId, playerSockets, showmanSocket, playerUsers } =
        await utils.setupGameTestEnvironment(userRepo, app, 1, 0);
      const previous = playerSockets[0].id!;
      const gateway = container.resolve<RealtimeGateway>(DI_TOKENS.RealtimeGateway);
      gateway.joinRoom(showmanSocket.id!, previous);
      expect(
        await suite.testUtils.waitForCondition(async () =>
          (await gateway.getRoomSocketIds(previous)).includes(showmanSocket.id!)
        )
      ).toBe(true);
      const replaced = scenario.waitForEvent(playerSockets[0], "disconnect");
      const replacement = await utils.createSocketForExistingUser(app, playerUsers[0].id);
      await replaced;
      expect(showmanSocket.connected).toBe(true);
      expect(await sessions.getSocketData(previous)).toBeNull();
      expect(await sessions.findSocketIdByUserId(playerUsers[0].id)).toBe(replacement.socket.id);
      await scenario.assert.waitForActionsComplete({ gameId });
    }));
});
