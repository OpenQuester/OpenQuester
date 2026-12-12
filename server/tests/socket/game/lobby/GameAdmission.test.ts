import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "@jest/globals";
import { GameActionType } from "domain/enums/GameActionType";
import { SocketIOGameEvents } from "domain/enums/SocketIOEvents";
import { GameJoinMode } from "domain/types/dto/game/state/GameStateDTO";
import { PlayerRole } from "domain/types/game/PlayerRole";
import { createHttpTestClient, type HttpTestClient } from "tests/e2e/harness/HttpTestClient";
import { SocketGameTestSuite } from "tests/socket/game/utils/SocketGameTestSuite";
import { PackageUtils } from "tests/utils/PackageUtils";

describe("Room admission during game state resets", () => {
  let suite: SocketGameTestSuite;
  let http: HttpTestClient;
  beforeAll(async () => {
    suite = await SocketGameTestSuite.start();
  });
  beforeEach(() => {
    http = createHttpTestClient(suite.serverUrl);
  });
  afterEach(async () => {
    await suite?.reset();
  });
  afterAll(async () => {
    await suite?.stop();
  });

  async function privateGame(password?: string) {
    const { app, userRepo, utils, currentScenario: scenario } = suite;
    const setup = await utils.setupGameTestEnvironment(userRepo, app, 1, 0, false);
    const { gameId, showmanUser, showmanSocket } = setup;
    const { cookie } = await utils.loginExistingUser(app, showmanUser.id);
    const path = `/v1/games/${gameId}`;
    await http.patch(path).set("Cookie", cookie[0]).send({ isPrivate: true, password }).expect(200);
    const setMode = async (joinMode: GameJoinMode) => {
      const accepted = utils.waitForSubmittedActions(
        gameId,
        1,
        GameActionType.GAME_JOIN_MODE_CHANGE
      );
      await Promise.all([
        accepted,
        scenario.emitAndWaitForEvent(showmanSocket, SocketIOGameEvents.GAME_JOIN_MODE_CHANGE, () =>
          scenario.actor(showmanSocket).emit(SocketIOGameEvents.GAME_JOIN_MODE_CHANGE, { joinMode })
        )
      ]);
      await scenario.assert.waitForActionsComplete({ gameId });
    };

    return { ...setup, path, cookie, setMode };
  }

  it.each([
    { start: "manual", mode: GameJoinMode.CLOSED, custom: "KeepMe" },
    { start: "all-ready", mode: GameJoinMode.SPECTATORS_ONLY, custom: undefined }
  ])(
    "preserves a private $mode room on $start start and showman advance",
    ({ start, mode, custom }) =>
      suite.scenario(async (scenario) => {
        const { app, userRepo, utils } = suite;
        const { gameId, showmanSocket, playerSockets, setMode } = await privateGame(custom);
        const password = (await utils.getGameState(gameId))!.password!;
        expect(password).toEqual(custom ?? expect.stringMatching(/^[A-Z]{4}$/));
        const { socket: outsider } = await utils.createGameClient(app, userRepo);
        const denied = (pass?: string) =>
          utils.joinGameWithPasswordExpectError(outsider, gameId, PlayerRole.PLAYER, pass);

        expect((await denied()).message).toContain("Password");
        await setMode(mode);

        const automatic = start === "all-ready";
        const accepted = utils.waitForSubmittedActions(
          gameId,
          1,
          automatic ? GameActionType.PLAYER_READY : GameActionType.START
        );
        const started = scenario.waitForEvent(showmanSocket, SocketIOGameEvents.START);
        if (automatic) {
          scenario.actor(playerSockets[0]).emit(SocketIOGameEvents.PLAYER_READY);
        } else {
          scenario.actor(showmanSocket).emit(SocketIOGameEvents.START);
        }
        const [payload] = await Promise.all([started, accepted]);
        expect(payload).not.toHaveProperty("password");
        await scenario.assert.waitForActionsComplete({ gameId });
        expect(await utils.getGameState(gameId)).toMatchObject({ password, joinMode: mode });
        expect((await denied()).message).toContain("Password");
        expect((await denied("wrong")).message).toContain("Password");
        const refusal = mode === GameJoinMode.CLOSED ? "closed" : "spectators only";
        expect((await denied(password)).message).toContain(refusal);

        const advance = utils.waitForSubmittedActions(gameId, 1, GameActionType.NEXT_ROUND);
        await Promise.all([advance, utils.progressToNextRound(showmanSocket)]);
        await scenario.assert.waitForActionsComplete({ gameId });
        expect(await utils.getGameState(gameId)).toMatchObject({
          password,
          joinMode: mode,
          currentRound: { order: 1 }
        });
        expect((await denied(password)).message).toContain(refusal);

        await setMode(GameJoinMode.OPEN);
        const joined = await utils.joinSpecificGameWithData(
          outsider,
          gameId,
          PlayerRole.PLAYER,
          password
        );
        expect(joined.gameState.password).toBe(password);
      })
  );

  it.each([GameJoinMode.CLOSED, GameJoinMode.SPECTATORS_ONLY])(
    "preserves %s and the password on package replacement",
    (mode) =>
      suite.scenario(async () => {
        const { gameId, showmanUser, cookie, path, setMode } = await privateGame("Original");
        await setMode(mode);
        const content = new PackageUtils().createTestPackageData(
          { id: showmanUser.id, username: showmanUser.username },
          false,
          1
        );
        const replacement = await http
          .post("/v1/packages")
          .set("Cookie", cookie[0])
          .send({ content })
          .expect(200);
        const result = await http
          .patch(path)
          .set("Cookie", cookie[0])
          .send({ packageId: replacement.body.id })
          .expect(200);
        expect(result.body.joinMode).toBe(mode);
        expect(result.body).not.toHaveProperty("password");
        expect(await suite.utils.getGameState(gameId)).toMatchObject({
          password: "Original",
          joinMode: mode
        });
      })
  );
});
