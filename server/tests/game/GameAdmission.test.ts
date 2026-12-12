import { describe, expect, it } from "@jest/globals";
import { ClientResponse } from "domain/enums/ClientResponse";
import { SimpleRoundHandler } from "domain/handlers/round/SimpleRoundHandler";
import { GameJoinLogic } from "domain/logic/game/GameJoinLogic";
import { GameJoinMode } from "domain/types/dto/game/state/GameStateDTO";
import { PlayerRole } from "domain/types/game/PlayerRole";
import { buildGame } from "tests/integration/recovery/SingleInstanceRestartRecoveryFixtures";

describe("Room admission", () => {
  it.each([null, undefined, ""])(
    "protects a private room with password %p while preserving existing access",
    (password) => {
      const game = buildGame("ROOM", null);
      game.isPrivate = true;
      game.gameState.password = password;
      const join = {
        game,
        userId: 99,
        role: PlayerRole.SPECTATOR,
        existingPlayer: null,
        targetSlot: null
      };
      expect(() => GameJoinLogic.validate(join)).toThrow(ClientResponse.GAME_JOIN_PASSWORD_INVALID);
      expect(() => GameJoinLogic.validate({ ...join, password: "guess" })).toThrow(
        ClientResponse.GAME_JOIN_PASSWORD_INVALID
      );
      expect(() => GameJoinLogic.validate({ ...join, userId: game.createdBy })).not.toThrow();
      const member = game.players[1];
      expect(() =>
        GameJoinLogic.validate({
          ...join,
          userId: member.meta.id,
          existingPlayer: member,
          role: member.role
        })
      ).not.toThrow();
    }
  );

  it.each([GameJoinMode.CLOSED, GameJoinMode.SPECTATORS_ONLY])(
    "preserves %s on natural round completion",
    async (joinMode) => {
      const game = buildGame("ROOM", null);
      game.isPrivate = true;
      game.password = "PASS";
      game.gameState.joinMode = joinMode;
      const round = game.gameState.currentRound!;
      round.themes = [
        {
          id: 1,
          order: 1,
          name: "Theme",
          description: null,
          questions: [{ id: 20, order: 1, price: 100, questionComment: null, isPlayed: true }]
        }
      ];
      const nextRound = { ...round, id: round.id + 1, order: round.order + 1, themes: [] };
      const result = await new SimpleRoundHandler().handleRoundProgression(game, { nextRound });
      expect(result.nextGameState).toBe(game.gameState);
      expect(game.gameState).toMatchObject({ currentRound: nextRound, password: "PASS", joinMode });
    }
  );
});
