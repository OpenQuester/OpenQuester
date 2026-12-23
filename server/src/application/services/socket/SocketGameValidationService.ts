import { singleton } from "tsyringe";

import { UserSessionService } from "application/services/user/UserSessionService";
import { SYSTEM_SOCKET_ID } from "domain/constants/game";
import { Game } from "domain/entities/game/Game";
import { Player } from "domain/entities/game/Player";
import { ClientResponse } from "domain/enums/ClientResponse";
import { Permissions } from "domain/enums/Permissions";
import { ClientError } from "domain/errors/ClientError";
import { GameJoinLogic } from "domain/logic/game/GameJoinLogic";
import { QuestionState } from "domain/types/dto/game/state/QuestionState";
import { PlayerGameStatus } from "domain/types/game/PlayerGameStatus";
import { PlayerRole } from "domain/types/game/PlayerRole";
import { QuestionAction } from "domain/types/game/QuestionAction";
import { ShowmanAction } from "domain/types/game/ShowmanAction";
import { PackageRoundType } from "domain/types/package/PackageRoundType";
import { type ActionExecutionContext } from "domain/types/action/ActionExecutionContext";
import { type GameAction } from "domain/types/action/GameAction";
import { GameValidator } from "domain/validators/GameValidator";

/**
 * Validation service for socket game operations.
 */
@singleton()
export class SocketGameValidationService {
  constructor(private readonly userSessionService: UserSessionService) {}

  public async validateModerator(action: GameAction): Promise<void> {
    if (
      action.socketId !== SYSTEM_SOCKET_ID ||
      !(await this.userSessionService.hasPermission({
        sessionUserId: action.playerId,
        permission: Permissions.MANAGE_GAMES
      }))
    ) {
      throw new ClientError(ClientResponse.ACCESS_DENIED);
    }
  }

  public async validateShowmanOrModerator<T>(
    ctx: ActionExecutionContext<T>,
    action: ShowmanAction
  ): Promise<void> {
    if (ctx.action.socketId === SYSTEM_SOCKET_ID) {
      await this.validateModerator(ctx.action);

      return;
    }

    GameValidator.validatePlayerAuthenticated(ctx);
    this.validateShowmanRole(ctx.currentPlayer, action);
  }

  /**
   * Validates that the player has showman role and throws error based on action
   */
  public validateShowmanRole(currentPlayer: Player | null, action: ShowmanAction): void {
    if (currentPlayer?.role !== PlayerRole.SHOWMAN) {
      switch (action) {
        case ShowmanAction.START:
          throw new ClientError(ClientResponse.ONLY_SHOWMAN_CAN_START);
        case ShowmanAction.PAUSE:
          throw new ClientError(ClientResponse.ONLY_SHOWMAN_CAN_PAUSE);
        case ShowmanAction.UNPAUSE:
          throw new ClientError(ClientResponse.ONLY_SHOWMAN_CAN_UNPAUSE);
        case ShowmanAction.NEXT_ROUND:
          throw new ClientError(ClientResponse.ONLY_SHOWMAN_NEXT_ROUND);
        case ShowmanAction.MANAGE_PLAYERS:
        case ShowmanAction.KICK_PLAYER:
        case ShowmanAction.CHANGE_SCORE:
        case ShowmanAction.CHANGE_TURN_PLAYER:
          throw new ClientError(ClientResponse.ONLY_SHOWMAN_CAN_MANAGE_PLAYERS);
      }
    }
  }

  /**
   * Validates that player can perform question-related actions
   */
  public validateQuestionAction(
    currentPlayer: Player | null,
    game: Game,
    action: QuestionAction
  ): void {
    switch (action) {
      case QuestionAction.PLAYER_SKIP:
        if (currentPlayer?.role !== PlayerRole.PLAYER) {
          throw new ClientError(ClientResponse.ONLY_PLAYERS_CAN_SKIP);
        }

        break;
      case QuestionAction.ANSWER:
        if (
          currentPlayer?.role === PlayerRole.SHOWMAN ||
          currentPlayer?.role === PlayerRole.SPECTATOR
        ) {
          throw new ClientError(ClientResponse.YOU_CANNOT_ANSWER_QUESTION);
        }

        break;
      case QuestionAction.SUBMIT_ANSWER:
        if (currentPlayer?.role !== PlayerRole.PLAYER) {
          throw new ClientError(ClientResponse.INSUFFICIENT_PERMISSIONS);
        }

        break;
      case QuestionAction.ANSWER_RESULT:
        if (currentPlayer?.role !== PlayerRole.SHOWMAN) {
          throw new ClientError(ClientResponse.ONLY_SHOWMAN_SEND_ANSWER_RESULT);
        }

        break;
      case QuestionAction.FORCE_SKIP:
        if (currentPlayer?.role !== PlayerRole.SHOWMAN) {
          throw new ClientError(ClientResponse.ONLY_SHOWMAN_SKIP_QUESTION_FORCE);
        }

        break;
      case QuestionAction.PICK:
        if (
          currentPlayer?.role !== PlayerRole.PLAYER &&
          currentPlayer?.role !== PlayerRole.SHOWMAN
        ) {
          throw new ClientError(ClientResponse.YOU_CANNOT_PICK_QUESTION);
        }

        // If simple round, restrict to showman or currentTurnPlayerId
        if (
          game.gameState.currentRound?.type === PackageRoundType.SIMPLE &&
          game.gameState.currentTurnPlayerId !== currentPlayer.meta.id &&
          currentPlayer?.role !== PlayerRole.SHOWMAN
        ) {
          throw new ClientError(ClientResponse.NOT_YOUR_TURN);
        }

        break;
    }
  }

  /**
   * Validates that current round is set
   */
  public validateCurrentRound(game: Game): void {
    if (!game.gameState.currentRound) {
      throw new ClientError(ClientResponse.ROUND_NOT_STARTED);
    }
  }

  /**
   * Validates conditions for final round answer submission
   */
  public validateFinalAnswerSubmission(game: Game, currentPlayer: Player | null): void {
    if (!currentPlayer) {
      throw new ClientError(ClientResponse.PLAYER_NOT_FOUND);
    }

    if (currentPlayer.role !== PlayerRole.PLAYER) {
      throw new ClientError(ClientResponse.INSUFFICIENT_PERMISSIONS);
    }

    if (!game.isPlayerEligibleToAnswer(currentPlayer.meta.id)) {
      throw new ClientError(ClientResponse.YOU_CANNOT_PARTICIPATE_IN_CURRENT_QUESTION);
    }

    this.validateCurrentRound(game);

    // Check if it's a final round
    if (game.gameState.currentRound?.type !== PackageRoundType.FINAL) {
      throw new ClientError(ClientResponse.INVALID_ROUND_TYPE);
    }

    // Check if in answering phase
    if (game.gameState.questionState !== QuestionState.ANSWERING) {
      throw new ClientError(ClientResponse.INVALID_QUESTION_STATE);
    }

    // Check if player has already submitted an answer
    const finalRoundData = game.gameState.finalRoundData;
    if (finalRoundData) {
      const existingAnswer = finalRoundData.answers.find(
        (answer) => answer.playerId === currentPlayer.meta.id
      );
      if (existingAnswer) {
        throw new ClientError(ClientResponse.ALREADY_ANSWERED);
      }
    }
  }

  /**
   * Validates player management operations (restrict/ban/kick)
   */
  public validatePlayerManagement(currentPlayer: Player | null): void {
    this.validateShowmanRole(currentPlayer, ShowmanAction.MANAGE_PLAYERS);
  }

  /**
   * Validates player role change
   */
  public validatePlayerRoleChange(
    currentPlayer: Player | null,
    targetPlayer: Player | null,
    newRole: PlayerRole,
    game: Game
  ): void {
    if (!currentPlayer || !targetPlayer) {
      throw new ClientError(ClientResponse.PLAYER_NOT_FOUND);
    }

    const isSelfChange = currentPlayer.meta.id === targetPlayer.meta.id;

    if (isSelfChange) {
      // Validate self-role change
      this.validateSelfRoleChange(currentPlayer, newRole, game);
    } else {
      // Validate showman-initiated role change (existing behavior)
      this.validatePlayerManagement(currentPlayer);

      // Check if trying to change to showman when slot is taken
      if (newRole === PlayerRole.SHOWMAN && game.checkShowmanSlotIsTaken()) {
        throw new ClientError(ClientResponse.SHOWMAN_SLOT_TAKEN);
      }
    }

    // Common validation - cannot change to same role
    if (targetPlayer.role === newRole) {
      throw new ClientError(ClientResponse.INVALID_ROLE_CHANGE);
    }

    // Prevent changing to PLAYER role during final round
    // Players who weren't in the game at the start of the final round
    // cannot participate in bidding or answering
    if (
      newRole === PlayerRole.PLAYER &&
      game.gameState.currentRound?.type === PackageRoundType.FINAL
    ) {
      throw new ClientError(ClientResponse.CANNOT_CHANGE_ROLE_DURING_FINAL);
    }
  }

  /**
   * Validates self-role change
   */
  private validateSelfRoleChange(currentPlayer: Player, newRole: PlayerRole, game: Game): void {
    // Check if restricted player is trying to change to non-spectator role
    if (currentPlayer.isRestricted && newRole !== PlayerRole.SPECTATOR) {
      throw new ClientError(ClientResponse.YOU_ARE_RESTRICTED);
    }

    // Check if banned player is trying to change role (shouldn't happen, but safety check)
    if (currentPlayer.isBanned) {
      throw new ClientError(ClientResponse.YOU_ARE_BANNED);
    }

    GameJoinLogic.validateRoleAdmission(game, currentPlayer, newRole);

    // Prevent role changes during active questions to avoid disrupting gameplay
    if (
      game.gameState?.currentQuestion &&
      game.gameState?.questionState === QuestionState.ANSWERING
    ) {
      throw new ClientError(ClientResponse.CANNOT_CHANGE_ROLE_WHILE_ANSWERING);
    }

    // Check if trying to become showman when slot is taken
    if (newRole === PlayerRole.SHOWMAN && game.checkShowmanSlotIsTaken()) {
      throw new ClientError(ClientResponse.SHOWMAN_SLOT_TAKEN);
    }

    // If changing to player role, check if there are available slots
    if (newRole === PlayerRole.PLAYER) {
      const activePlayers = game.players.filter(
        (p) =>
          p.role === PlayerRole.PLAYER &&
          p.gameStatus === PlayerGameStatus.IN_GAME &&
          p.meta.id !== currentPlayer.meta.id
      );

      if (activePlayers.length >= game.maxPlayers) {
        throw new ClientError(ClientResponse.GAME_IS_FULL);
      }
    }
  }

  /**
   * Validates player slot change
   */
  public validatePlayerSlotChange(
    currentPlayer: Player,
    game: Game,
    targetSlot: number,
    targetPlayer: Player
  ): void {
    const isShowmanChange =
      targetPlayer.meta.id !== undefined && targetPlayer.meta.id !== currentPlayer.meta.id;

    if (isShowmanChange) {
      this.validatePlayerManagement(currentPlayer);
    }

    // Target player must be a player (not showman or spectator)
    if (targetPlayer.role !== PlayerRole.PLAYER) {
      throw new ClientError(ClientResponse.ONLY_PLAYERS_CAN_CHANGE_SLOTS);
    }

    // Cannot change to same slot
    if (targetPlayer.gameSlot === targetSlot) {
      throw new ClientError(ClientResponse.CANNOT_CHANGE_TO_SAME_SLOT);
    }

    // Validate slot number (0-indexed slots consistent with Game entity)
    if (targetSlot < 0 || targetSlot >= game.maxPlayers) {
      throw new ClientError(ClientResponse.INVALID_SLOT_NUMBER);
    }

    // Check if slot is occupied
    const slotOccupied = game.players.some(
      (p) =>
        p.gameSlot === targetSlot &&
        p.role === PlayerRole.PLAYER &&
        p.gameStatus === PlayerGameStatus.IN_GAME &&
        p.meta.id !== targetPlayer.meta.id
    );

    if (slotOccupied) {
      throw new ClientError(ClientResponse.SLOT_ALREADY_OCCUPIED);
    }
  }
}
