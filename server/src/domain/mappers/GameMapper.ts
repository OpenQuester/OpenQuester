import { Game } from "domain/entities/game/Game";
import { Player } from "domain/entities/game/Player";
import { AgeRestriction } from "domain/enums/game/AgeRestriction";
import { GameRedisHashDTO } from "domain/types/dto/game/GameRedisHashDTO";
import { PlayerDTO } from "domain/types/dto/game/player/PlayerDTO";
import { PlayerGameStatus } from "domain/types/game/PlayerGameStatus";
import { PlayerRole } from "domain/types/game/PlayerRole";
import { asUserId } from "domain/types/ids";

export class GameMapper {
  /**
   * @param game Game instance
   * @returns Serialized save-ready Game object for Redis
   */
  public static serializeGameToHash(game: Game): GameRedisHashDTO {
    const showman = game.players.find(
      (p) => p.role === PlayerRole.SHOWMAN && p.gameStatus === PlayerGameStatus.IN_GAME && !p.isBanned
    );
    return {
      id: game.id,
      createdBy: game.createdBy.toString(),
      title: game.title,
      createdAt: game.createdAt.getTime().toString(),
      isPrivate: game.isPrivate ? "1" : "0",
      ageRestriction: game.ageRestriction,
      maxPlayers: game.maxPlayers.toString(),
      roundIndex: JSON.stringify(game.roundIndex),
      startedAt: game.startedAt ? game.startedAt.getTime().toString() : "",
      finishedAt: game.finishedAt ? game.finishedAt.getTime().toString() : "",
      roundsCount: game.roundsCount.toString(),
      questionsCount: game.questionsCount.toString(),
      players: JSON.stringify(game.players.map((p) => p.toDTO())),
      activeShowmanId: showman ? String(showman.meta.id) : "",
      mediaEligiblePlayerIds: JSON.stringify(game.getMediaEligiblePlayerIds()),
      gameState: JSON.stringify(game.gameState),
      settings: JSON.stringify(game.settings)
    };
  }

  /**
   * @param data Redis hash data is basically object with key-value pairs of strings
   * @returns Game instance
   */
  public static deserializeGameHash(data: GameRedisHashDTO): Game {
    return new Game({
      id: data.id,
      title: data.title,
      createdBy: asUserId(parseInt(data.createdBy)),
      createdAt: new Date(parseInt(data.createdAt)),
      isPrivate: data.isPrivate === "1",
      ageRestriction: data.ageRestriction as AgeRestriction,
      maxPlayers: parseInt(data.maxPlayers),
      startedAt: data.startedAt ? new Date(parseInt(data.startedAt)) : null,
      finishedAt: data.finishedAt ? new Date(parseInt(data.finishedAt)) : null,
      roundIndex: JSON.parse(data.roundIndex),
      roundsCount: parseInt(data.roundsCount),
      questionsCount: parseInt(data.questionsCount),
      players: JSON.parse(data.players).map((p: PlayerDTO) => new Player(p)),
      mediaEligiblePlayerIds: data.mediaEligiblePlayerIds
        ? JSON.parse(data.mediaEligiblePlayerIds)
        : null,
      gameState: JSON.parse(data.gameState),
      settings: JSON.parse(data.settings)
    });
  }
}
