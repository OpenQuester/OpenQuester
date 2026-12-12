import { afterAll, afterEach, beforeAll, describe, expect, it } from "@jest/globals";
import { type Express } from "express";
import { Repository } from "typeorm";

import { GameActionType } from "domain/enums/GameActionType";
import { SocketIOEvents, SocketIOGameEvents } from "domain/enums/SocketIOEvents";
import { PlayerDTO } from "domain/types/dto/game/player/PlayerDTO";
import { GameJoinMode } from "domain/types/dto/game/state/GameStateDTO";
import { PlayerRole } from "domain/types/game/PlayerRole";
import { PlayerRoleChangeBroadcastData } from "domain/types/socket/events/SocketEventInterfaces";
import { User } from "infrastructure/database/models/User";
import { SocketGameTestUtils } from "tests/socket/game/utils/SocketIOGameTestUtils";
import { SocketGameTestSuite } from "tests/socket/game/utils/SocketGameTestSuite";
import { TEST_TIMEOUTS } from "tests/utils/TestTimeouts";

describe("Socket IO Self Role Change", () => {
  let suite: SocketGameTestSuite;
  let app: Express;
  let utils: SocketGameTestUtils;
  let userRepo: Repository<User>;

  beforeAll(async () => {
    suite = await SocketGameTestSuite.start();
    app = suite.app;
    utils = suite.utils;
    userRepo = suite.userRepo;
  });

  afterEach(async () => {
    await suite?.reset();
  });

  afterAll(async () => {
    await suite?.stop();
  });

  describe("Self Role Changes in Lobby", () => {
    it.each([PlayerRole.PLAYER, PlayerRole.SHOWMAN])(
      "denies a new spectator the vacant %s role in a spectators-only room",
      (newRole) =>
        suite.scenario(async (scenario) => {
          const { gameId, showmanSocket, playerSockets } = await utils.setupGameTestEnvironment(
            userRepo,
            app,
            1,
            0
          );
          const mode = SocketIOGameEvents.GAME_JOIN_MODE_CHANGE;
          await scenario.emitAndWaitForEvent(showmanSocket, mode, () =>
            scenario.actor(showmanSocket).emit(mode, { joinMode: GameJoinMode.SPECTATORS_ONLY })
          );
          const { socket, user } = await utils.createGameClient(app, userRepo);
          await utils.joinSpecificGameWithData(socket, gameId, PlayerRole.SPECTATOR);
          const becomeShowman = newRole === PlayerRole.SHOWMAN;
          if (becomeShowman) {
            await utils.leaveGame(showmanSocket);
          }

          const mark = scenario.mark();
          const event = SocketIOGameEvents.PLAYER_ROLE_CHANGE;
          const submitted = utils.waitForSubmittedActions(
            gameId,
            1,
            GameActionType.PLAYER_ROLE_CHANGE
          );
          const denied = scenario.waitForEvent<{ message: string }>(socket, SocketIOEvents.ERROR);
          scenario
            .actor(socket)
            .emit(event, becomeShowman ? { playerId: user.id, newRole } : { newRole });
          const [error] = await Promise.all([denied, submitted]);
          expect(error.message).toContain("spectators only");
          await scenario.assert.waitForActionsComplete({ gameId });
          await scenario.assert.noInboundMany({
            actors: [scenario.actor(socket), scenario.actor(playerSockets[0])],
            event,
            afterSequence: mark,
            durationMs: TEST_TIMEOUTS.SOCKET_NO_EVENT_WAIT_MS
          });
          const game = await utils.getGameFromGameService(gameId);
          expect(game.getPlayer(user.id, { fetchDisconnected: false })).toMatchObject({
            role: PlayerRole.SPECTATOR,
            gameSlot: null
          });

          if (!becomeShowman) {
            const assigned = scenario.waitForEvent<PlayerRoleChangeBroadcastData>(socket, event);
            scenario.actor(showmanSocket).emit(event, { playerId: user.id, newRole });
            expect(await assigned).toMatchObject({ playerId: user.id, newRole });
            await utils.leaveGame(socket);
            const returned = await utils.joinSpecificGameWithData(
              socket,
              gameId,
              PlayerRole.PLAYER
            );
            expect(returned.players.find((p) => p.meta.id === user.id)?.role).toBe(
              PlayerRole.PLAYER
            );
          }
        })
    );

    it("should allow player to change to spectator", async () => {
      await suite.scenario(async (scenario) => {
        const setup = await utils.setupGameTestEnvironment(userRepo, app, 2, 0);

        const playerUserId = setup.playerUsers[0].id;
        const newRole = PlayerRole.SPECTATOR;

        // Wait for PLAYER_ROLE_CHANGE event
        const roleChangeEventPromise = scenario.waitForEvent<PlayerRoleChangeBroadcastData>(
          setup.playerSockets[0],
          SocketIOGameEvents.PLAYER_ROLE_CHANGE
        );

        // Player changes their own role
        scenario.actor(setup.playerSockets[0]).emit(SocketIOGameEvents.PLAYER_ROLE_CHANGE, {
          playerId: playerUserId,
          newRole
        });

        // Wait for event to be received
        const roleData = await roleChangeEventPromise;

        // Verify event data
        expect(roleData.playerId).toBe(playerUserId);
        expect(roleData.newRole).toBe(newRole);
        expect(roleData.players).toBeDefined();
        expect(Array.isArray(roleData.players)).toBe(true);

        // Verify player role was actually changed
        const updatedPlayer = roleData.players.find((p: PlayerDTO) => p.meta.id === playerUserId);
        expect(updatedPlayer).toBeDefined();
        expect(updatedPlayer!.role).toBe(PlayerRole.SPECTATOR);
        expect(updatedPlayer!.slot).toBeNull(); // Spectators don't have slots
      });
    });

    it("should treat a null playerId as a change of your own role", async () => {
      await suite.scenario(async (scenario) => {
        const setup = await utils.setupGameTestEnvironment(userRepo, app, 2, 0);
        const playerUserId = setup.playerUsers[0].id;

        const roleChangeEventPromise = scenario.waitForEvent<PlayerRoleChangeBroadcastData>(
          setup.playerSockets[0],
          SocketIOGameEvents.PLAYER_ROLE_CHANGE
        );
        scenario.actor(setup.playerSockets[0]).emit(SocketIOGameEvents.PLAYER_ROLE_CHANGE, {
          playerId: null,
          newRole: PlayerRole.SPECTATOR
        });

        const roleData = await roleChangeEventPromise;
        expect(roleData.playerId).toBe(playerUserId);
        expect(roleData.newRole).toBe(PlayerRole.SPECTATOR);
      });
    });

    it("should allow showman to step down to player", async () => {
      await suite.scenario(async (scenario) => {
        const setup = await utils.setupGameTestEnvironment(userRepo, app, 1, 0);

        const showmanUserId = setup.showmanUser.id;
        const newRole = PlayerRole.PLAYER;

        // Wait for PLAYER_ROLE_CHANGE event
        const roleChangeEventPromise = scenario.waitForEvent<PlayerRoleChangeBroadcastData>(
          setup.showmanSocket,
          SocketIOGameEvents.PLAYER_ROLE_CHANGE
        );

        // Showman changes to player
        scenario.actor(setup.showmanSocket).emit(SocketIOGameEvents.PLAYER_ROLE_CHANGE, {
          playerId: showmanUserId,
          newRole
        });

        // Wait for event to be received
        const roleData = await roleChangeEventPromise;

        // Verify event data
        expect(roleData.playerId).toBe(showmanUserId);
        expect(roleData.newRole).toBe(PlayerRole.PLAYER);

        // Verify showman role was changed and assigned a slot
        const updatedPlayer = roleData.players.find((p: PlayerDTO) => p.meta.id === showmanUserId);
        expect(updatedPlayer).toBeDefined();
        expect(updatedPlayer!.role).toBe(PlayerRole.PLAYER);
        expect(updatedPlayer!.slot).not.toBeNull(); // New player gets assigned a slot

        // Verify no showman exists anymore (slot is now open)
        const showmanExists = roleData.players.some(
          (p: PlayerDTO) => p.role === PlayerRole.SHOWMAN
        );
        expect(showmanExists).toBe(false);
      });
    });
  });

  describe("Self Role Change Restrictions", () => {
    it("should prevent changing to same role", async () => {
      await suite.scenario(async (scenario) => {
        const setup = await utils.setupGameTestEnvironment(userRepo, app, 1, 0);

        const playerUserId = setup.playerUsers[0].id;
        const currentRole = PlayerRole.PLAYER; // Same as current role

        // Wait for error event
        const errorPromise = scenario.waitForEvent(
          setup.playerSockets[0],
          SocketIOEvents.ERROR,
          2000
        );

        // Try to change to same role (should fail)
        scenario.actor(setup.playerSockets[0]).emit(SocketIOGameEvents.PLAYER_ROLE_CHANGE, {
          playerId: playerUserId,
          newRole: currentRole
        });

        const error = await errorPromise;
        expect(error.message).toContain("Invalid role change");
      });
    });

    it("should prevent taking showman role when already taken", async () => {
      await suite.scenario(async (scenario) => {
        const setup = await utils.setupGameTestEnvironment(userRepo, app, 1, 0);

        const playerUserId = setup.playerUsers[0].id;
        const newRole = PlayerRole.SHOWMAN;

        // Wait for error event
        const errorPromise = scenario.waitForEvent(
          setup.playerSockets[0],
          SocketIOEvents.ERROR,
          2000
        );

        // Try to become showman when slot is taken (should fail)
        scenario.actor(setup.playerSockets[0]).emit(SocketIOGameEvents.PLAYER_ROLE_CHANGE, {
          playerId: playerUserId,
          newRole
        });

        const error = await errorPromise;
        expect(error.message).toContain("Showman slot is already taken");
      });
    });

    it("should prevent non-self role changes", async () => {
      await suite.scenario(async (scenario) => {
        const setup = await utils.setupGameTestEnvironment(userRepo, app, 2, 0);

        const targetPlayerId = setup.playerUsers[1].id;
        const newRole = PlayerRole.SPECTATOR;

        // Wait for error event
        const errorPromise = scenario.waitForEvent(
          setup.playerSockets[0],
          SocketIOEvents.ERROR,
          2000
        );

        // Try to change another player's role from non-showman (should fail)
        scenario.actor(setup.playerSockets[0]).emit(SocketIOGameEvents.PLAYER_ROLE_CHANGE, {
          playerId: targetPlayerId,
          newRole
        });

        const error = await errorPromise;
        expect(error.message).toContain("Only showman can manage players");
      });
    });
  });

  describe("Backward Compatibility", () => {
    it("should allow showman to change player's role", async () => {
      await suite.scenario(async (scenario) => {
        const setup = await utils.setupGameTestEnvironment(userRepo, app, 1, 0);

        const playerUserId = setup.playerUsers[0].id;
        const newRole = PlayerRole.SPECTATOR;

        // Wait for PLAYER_ROLE_CHANGE event
        const roleChangeEventPromise = scenario.waitForEvent<PlayerRoleChangeBroadcastData>(
          setup.showmanSocket,
          SocketIOGameEvents.PLAYER_ROLE_CHANGE
        );

        // Showman changes another player's role
        scenario.actor(setup.showmanSocket).emit(SocketIOGameEvents.PLAYER_ROLE_CHANGE, {
          playerId: playerUserId,
          newRole
        });

        // Wait for event to be received
        const roleData = await roleChangeEventPromise;

        // Verify event data
        expect(roleData.playerId).toBe(playerUserId);
        expect(roleData.newRole).toBe(newRole);

        // Verify player role was actually changed
        const updatedPlayer = roleData.players.find((p: PlayerDTO) => p.meta.id === playerUserId);
        expect(updatedPlayer).toBeDefined();
        expect(updatedPlayer!.role).toBe(PlayerRole.SPECTATOR);
        expect(updatedPlayer!.slot).toBeNull(); // Spectators don't have slots
      });
    });
  });

  describe("Mid-Game Role Changes", () => {
    it("should allow self role changes during mid-game (not answering)", async () => {
      await suite.scenario(async (scenario) => {
        const setup = await utils.setupGameTestEnvironment(userRepo, app, 2, 0);
        const { showmanSocket, playerSockets, playerUsers } = setup;

        // Start the game first
        const gameStartPromise = scenario.waitForEvent(showmanSocket, SocketIOGameEvents.START);

        scenario.actor(showmanSocket).emit(SocketIOGameEvents.START, {});
        await gameStartPromise;

        const playerUserId = playerUsers[0].id;
        const newRole = PlayerRole.SPECTATOR;

        // Wait for PLAYER_ROLE_CHANGE event
        const roleChangeEventPromise = scenario.waitForEvent<PlayerRoleChangeBroadcastData>(
          playerSockets[0],
          SocketIOGameEvents.PLAYER_ROLE_CHANGE
        );

        // Player changes their own role during mid-game
        scenario.actor(playerSockets[0]).emit(SocketIOGameEvents.PLAYER_ROLE_CHANGE, {
          newRole
        });

        // Wait for event to be received
        const roleData = await roleChangeEventPromise;

        // Verify the change happened
        expect(roleData.playerId).toBe(playerUserId);
        expect(roleData.newRole).toBe(newRole);

        const updatedPlayer = roleData.players.find((p: PlayerDTO) => p.meta.id === playerUserId);
        expect(updatedPlayer!.role).toBe(PlayerRole.SPECTATOR);
        expect(updatedPlayer!.slot).toBeNull();
      });
    });

    it("should prevent self role changes during question answering", async () => {
      await suite.scenario(async (scenario) => {
        const setup = await utils.setupGameTestEnvironment(userRepo, app, 2, 0);
        const { showmanSocket, playerSockets, playerUsers } = setup;

        // Start the game
        await utils.startGame(showmanSocket);
        // Pick a question to enter answering state
        await utils.pickQuestion(showmanSocket, undefined, playerSockets);

        // Have a player answer the question to enter ANSWERING state
        await utils.answerQuestion(playerSockets[0], showmanSocket);

        const playerUserId = playerUsers[0].id;

        // Wait for error event - role changes should be blocked during answering
        const errorPromise = scenario.waitForEvent(playerSockets[0], SocketIOEvents.ERROR, 2000);

        // Try to change role during answering (should fail)
        scenario.actor(setup.playerSockets[0]).emit(SocketIOGameEvents.PLAYER_ROLE_CHANGE, {
          playerId: playerUserId,
          newRole: PlayerRole.SPECTATOR
        });

        const error = await errorPromise;
        expect(error.message).toContain("Cannot change role while answering");
      });
    });
  });
});
