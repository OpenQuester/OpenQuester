import { afterAll, beforeAll, afterEach, describe, expect, it } from "@jest/globals";
import { type Express } from "express";
import { createHttpTestClient, type HttpTestClient } from "tests/e2e/harness/HttpTestClient";
import { container } from "tsyringe";
import { UserRepository } from "infrastructure/database/repositories/UserRepository";
import { Repository } from "typeorm";

import { UpdateUserInputDTO } from "application/types/user/UpdateUserInputDTO";
import { HttpStatus } from "domain/enums/HttpStatus";
import { SocketIOUserEvents } from "domain/enums/SocketIOEvents";
import { PlayerRole } from "domain/types/game/PlayerRole";
import { UserChangeBroadcastData } from "domain/types/socket/events/SocketEventInterfaces";
import { FileSource } from "domain/enums/file/FileSource";
import { Permissions } from "domain/enums/Permissions";
import { File } from "infrastructure/database/models/File";
import { Permission } from "infrastructure/database/models/Permission";
import { User } from "infrastructure/database/models/User";
import { SocketGameTestSuite } from "tests/socket/game/utils/SocketGameTestSuite";
import { SocketGameTestUtils } from "tests/socket/game/utils/SocketIOGameTestUtils";
import { TEST_TIMEOUTS } from "tests/utils/TestTimeouts";

describe("User Notification Rooms Tests", () => {
  let suite: SocketGameTestSuite;
  let app: Express;
  let http: HttpTestClient;
  let userRepo: Repository<User>;
  let utils: SocketGameTestUtils;

  beforeAll(async () => {
    suite = await SocketGameTestSuite.start();
    app = suite.app;
    utils = suite.utils;
    userRepo = suite.userRepo;
    http = createHttpTestClient(suite.serverUrl);
  });

  afterEach(async () => {
    await suite?.reset();
  });

  afterAll(async () => {
    await suite?.stop();
  });

  describe("User Change Notifications During Gameplay", () => {
    it("shares only public profile fields with an earlier player and a late guest spectator", () =>
      suite.scenario(async (scenario) => {
        const { gameId, showmanSocket, playerSockets, playerUsers } =
          await utils.setupGameTestEnvironment(userRepo, app, 2, 0);
        const owner = playerUsers[1];
        const guest = await http
          .post("/v1/auth/guest")
          .send({ username: "Guest observer" })
          .expect(200);
        expect(guest.body.isGuest).toBe(true);
        const { socket: spectator } = await utils.createSocketForExistingUser(app, guest.body.id);
        await utils.joinSpecificGame(spectator, gameId, PlayerRole.SPECTATOR);
        await utils.startGame(showmanSocket);

        const avatar = await suite.dataSource.getRepository(File).save({
          filename: "123456789abcdef0123456789abcdef0",
          path: "",
          source: FileSource.S3,
          created_at: new Date()
        });
        const roles = suite.dataSource.getRepository(Permission);
        const name = Permissions.GET_ANOTHER_USER;
        const permission = (await roles.findOneBy({ name })) ?? (await roles.save({ name }));
        await container.resolve(UserRepository).save(
          userRepo.create({
            id: owner.id,
            discord_id: "123456789012345678",
            birthday: new Date(1998, 2, 20),
            avatar,
            permissions: [permission]
          })
        );
        const { cookie } = await utils.loginExistingUser(app, owner.id);
        const updates = [playerSockets[0], spectator].map((socket) =>
          scenario.waitForEvent(socket, SocketIOUserEvents.USER_CHANGE)
        );
        const response = await http
          .patch("/v1/me")
          .set("Cookie", cookie[0])
          .send({ username: "updatedself", name: "Public name" })
          .expect(HttpStatus.OK);
        expect(response.body).toMatchObject({
          email: owner.email,
          birthday: expect.stringContaining("1998-03-20"),
          discordId: "123456789012345678",
          permissions: [expect.objectContaining({ name })],
          avatar: expect.stringContaining(avatar.filename)
        });

        for (const event of await Promise.all(updates)) {
          expect(event).toStrictEqual({
            userData: {
              id: owner.id,
              username: "updatedself",
              name: "Public name",
              avatar: response.body.avatar
            }
          });
        }
      }));

    it("should not notify players in a different game when a user updates themself", () =>
      suite.scenario(async (scenario) => {
        const game1Setup = await utils.setupGameTestEnvironment(userRepo, app, 1, 0);
        const game2Setup = await utils.setupGameTestEnvironment(userRepo, app, 1, 0);

        await utils.startGame(game1Setup.showmanSocket);
        await utils.startGame(game2Setup.showmanSocket);

        const updateData: UpdateUserInputDTO = { username: "updatedingame2" };
        const { cookie: game2PlayerCookie } = await utils.loginExistingUser(
          app,
          game2Setup.playerUsers[0].id
        );
        const isolatedPlayer = scenario.actor(game1Setup.playerSockets[0]);
        const beforeUpdate = scenario.mark();
        const delivered = scenario.waitForEvent(
          game2Setup.showmanSocket,
          SocketIOUserEvents.USER_CHANGE
        );

        await http
          .patch("/v1/me")
          .set("Cookie", game2PlayerCookie[0])
          .send(updateData)
          .expect(HttpStatus.OK);

        expect((await delivered).userData).toMatchObject({
          id: game2Setup.playerUsers[0].id,
          username: updateData.username
        });
        await scenario.assert.noInbound({
          actor: isolatedPlayer,
          event: SocketIOUserEvents.USER_CHANGE,
          afterSequence: beforeUpdate,
          durationMs: TEST_TIMEOUTS.SOCKET_NO_EVENT_WAIT_MS,
          description: "a profile update must remain isolated from the other game"
        });
      }));

    it(
      "should broadcast a self-update to all other players in a large game",
      () =>
        suite.scenario(async (scenario) => {
          const setup = await utils.setupGameTestEnvironment(userRepo, app, 10, 0);
          const { showmanSocket, playerSockets, playerUsers } = setup;

          await utils.startGame(showmanSocket);

          const userChangePromises = playerSockets.map((socket, idx) =>
            idx === 0
              ? Promise.resolve(undefined)
              : scenario.waitForEvent(socket, SocketIOUserEvents.USER_CHANGE)
          );

          const updateData: UpdateUserInputDTO = { username: "updatedmass" };
          const { cookie: player1Cookie } = await utils.loginExistingUser(app, playerUsers[0].id);

          await http
            .patch("/v1/me")
            .set("Cookie", player1Cookie[0])
            .send(updateData)
            .expect(HttpStatus.OK);

          const receivedEvents = (await Promise.all(userChangePromises)).filter(
            Boolean
          ) as UserChangeBroadcastData[];

          receivedEvents.forEach((event: UserChangeBroadcastData) => {
            expect(event.userData.username).toBe("updatedmass");
            expect(event.userData.id).toBe(playerUsers[0].id);
          });
        }),
      20000
    );

    it("should stop receiving updates after a player leaves the game", () =>
      suite.scenario(async (scenario) => {
        const setup = await utils.setupGameTestEnvironment(userRepo, app, 2, 0);
        const { showmanSocket, playerSockets, playerUsers } = setup;

        await utils.startGame(showmanSocket);
        await utils.leaveGame(playerSockets[0]);

        const updateData: UpdateUserInputDTO = {
          username: "updatedafterleave"
        };

        const { cookie: player2Cookie } = await utils.loginExistingUser(app, playerUsers[1].id);
        const departedPlayer = scenario.actor(playerSockets[0]);
        const beforeUpdate = scenario.mark();
        const delivered = scenario.waitForEvent(showmanSocket, SocketIOUserEvents.USER_CHANGE);

        await http
          .patch("/v1/me")
          .set("Cookie", player2Cookie[0])
          .send(updateData)
          .expect(HttpStatus.OK);

        expect((await delivered).userData).toMatchObject({
          id: playerUsers[1].id,
          username: updateData.username
        });
        await scenario.assert.noInbound({
          actor: departedPlayer,
          event: SocketIOUserEvents.USER_CHANGE,
          afterSequence: beforeUpdate,
          durationMs: TEST_TIMEOUTS.SOCKET_NO_EVENT_WAIT_MS,
          description: "a departed player must not receive later profile updates"
        });
      }));

    it("should notify late joiners of future self-updates of existing players", () =>
      suite.scenario(async (scenario) => {
        const setup = await utils.setupGameTestEnvironment(userRepo, app, 1, 0);
        const { showmanSocket, playerUsers } = setup;

        await utils.startGame(showmanSocket);

        const { socket: newPlayerSocket } = await utils.createGameClient(app, userRepo);

        await utils.joinSpecificGame(newPlayerSocket, setup.gameId, PlayerRole.PLAYER);

        const userChangePromise = scenario.waitForEvent(
          newPlayerSocket,
          SocketIOUserEvents.USER_CHANGE
        );

        const updateData: UpdateUserInputDTO = {
          username: "originalplayerupdated"
        };

        const { cookie: originalPlayerCookie } = await utils.loginExistingUser(
          app,
          playerUsers[0].id
        );

        await http
          .patch("/v1/me")
          .set("Cookie", originalPlayerCookie[0])
          .send(updateData)
          .expect(HttpStatus.OK);

        const receivedEvent = await userChangePromise;

        expect(receivedEvent.userData).toStrictEqual({
          id: playerUsers[0].id,
          username: "originalplayerupdated",
          name: null,
          avatar: null
        });
        await utils.disconnectAndCleanup(newPlayerSocket);
      }));
  });
});
