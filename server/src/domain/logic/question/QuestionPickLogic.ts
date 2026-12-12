import { Game } from "domain/entities/game/Game";
import { GameStateTimer } from "domain/entities/game/GameStateTimer";
import { ClientResponse } from "domain/enums/ClientResponse";
import { ClientError } from "domain/errors/ClientError";
import { PlayerRole } from "domain/types/game/PlayerRole";
import { QuestionPickResult, QuestionPickType } from "domain/types/question/QuestionPickTypes";
import { MediaDownloadLogic } from "domain/logic/question/MediaDownloadLogic";
import { GameQuestionMapper } from "domain/mappers/GameQuestionMapper";
import { GamePhase, TransitionResult } from "domain/state-machine/types";
import { PackageQuestionDTO } from "domain/types/dto/package/PackageQuestionDTO";
import { PackageThemeDTO } from "domain/types/dto/package/PackageThemeDTO";
import { SecretQuestionPickedBroadcastData } from "domain/types/socket/events/game/SecretQuestionPickedEventPayload";
import { StakeQuestionPickedBroadcastData } from "domain/types/socket/events/game/StakeQuestionPickedEventPayload";
import {
  ChoosingToSecretTransferMutationData,
  ChoosingToStakeBiddingMutationData
} from "domain/types/socket/transition/choosing";

export interface QuestionPickValidationResult {
  question: PackageQuestionDTO;
  theme: PackageThemeDTO;
}

/**
 * Logic class for handling question pick processing.
 * Extracts validation and result building from QuestionPickUseCase.
 */
export class QuestionPickLogic {
  /**
   * Validate and get question data for the pick action.
   * Throws ClientError if question not found or already played.
   * @param game Game entity
   * @param questionData Pre-fetched question+theme data from PackageStore
   */
  public static validateQuestionPick(
    game: Game,
    questionData: {
      question: PackageQuestionDTO;
      theme: PackageThemeDTO;
    } | null
  ): QuestionPickValidationResult {
    const question = questionData?.question;
    const theme = questionData?.theme;
    if (question?.id == null || theme?.id == null) {
      throw new ClientError(ClientResponse.QUESTION_NOT_FOUND);
    }

    if (GameQuestionMapper.isQuestionPlayed(game, question.id, theme.id)) {
      throw new ClientError(ClientResponse.QUESTION_ALREADY_PLAYED);
    }

    return { question, theme };
  }

  /**
   * Process marking question as played and updating current question.
   */
  public static processNormalQuestionPick(
    game: Game,
    question: PackageQuestionDTO,
    themeId: number
  ): void {
    const currentQuestion = GameQuestionMapper.mapToSimpleQuestion(question);
    GameQuestionMapper.setQuestionPlayed(game, question.id!, themeId);
    game.gameState.answerShowData = null;
    game.gameState.submittedAnswer = null;
    game.gameState.submittedChoiceOrder = null;
    game.gameState.currentQuestion = currentQuestion;
  }

  /**
   * The player a stake, secret or no-risk question belongs to. When the showman picks
   * on someone's behalf, it is the player whose turn it was, never the
   * showman: the showman cannot bid, receive the question or score.
   */
  public static resolvePickerPlayerId(game: Game, triggeringPlayerId: number): number {
    const triggering = game.getPlayer(triggeringPlayerId, { fetchDisconnected: true });
    if (triggering?.role === PlayerRole.PLAYER) {
      return triggeringPlayerId;
    }

    const inGamePlayers = game.getInGamePlayers();
    const turnPlayerId = game.gameState.currentTurnPlayerId;
    if (turnPlayerId != null && inGamePlayers.some((p) => p.meta.id === turnPlayerId)) {
      return turnPlayerId;
    }

    return inGamePlayers[0]?.meta.id ?? triggeringPlayerId;
  }

  /** Mark a special question as played on the board. */
  public static markQuestionPlayed(game: Game, questionId: number, themeId: number): void {
    GameQuestionMapper.setQuestionPlayed(game, questionId, themeId);
    game.gameState.submittedAnswer = null;
    game.gameState.submittedChoiceOrder = null;
  }

  /**
   * Reset media download status for all players.
   */
  public static resetMediaDownloadStatus(game: Game): void {
    MediaDownloadLogic.resetAllPlayerStatus(game);
    game.gameState.mediaDurations = null;
    game.gameState.questionContentPlan = null;
  }

  public static buildResult(
    game: Game,
    question: PackageQuestionDTO,
    timer: GameStateTimer | null,
    transitionResult: TransitionResult
  ): {
    success: boolean;
    data: QuestionPickResult;
  } {
    const timerDto = timer?.value() ?? undefined;

    switch (transitionResult.toPhase) {
      case GamePhase.SECRET_QUESTION_TRANSFER: {
        const data = transitionResult.data as ChoosingToSecretTransferMutationData;

        const secretData: SecretQuestionPickedBroadcastData = {
          pickerPlayerId: data.pickerPlayerId,
          transferType: data.transferType,
          questionId: data.questionId
        };

        return {
          success: true,
          data: {
            type: QuestionPickType.SECRET,
            gameId: game.id,
            secretData
          }
        };
      }

      case GamePhase.STAKE_BIDDING: {
        const data = transitionResult.data as ChoosingToStakeBiddingMutationData;

        const biddingTimer = transitionResult.timer ?? data.timer ?? timerDto;

        const stakeData: StakeQuestionPickedBroadcastData = {
          pickerPlayerId: data.pickerPlayerId,
          questionId: data.questionId,
          maxPrice: data.maxPrice,
          biddingOrder: data.biddingOrder,
          timer: biddingTimer ?? {
            durationMs: 0,
            elapsedMs: 0,
            startedAt: new Date(),
            resumedAt: null
          }
        };

        return {
          success: true,
          data: {
            type: QuestionPickType.STAKE,
            gameId: game.id,
            timer: biddingTimer ?? undefined,
            question,
            stakeData,
            automaticNominalBid: data.automaticBid ?? null
          }
        };
      }

      case GamePhase.ALL_PLAY_BIDDING:
        return {
          success: true,
          data: { type: QuestionPickType.ALL_PLAY, gameId: game.id, timer: timerDto }
        };

      case GamePhase.MEDIA_DOWNLOADING:
      case GamePhase.SHOWING: {
        if (timerDto || game.gameState.questionTransition) {
          return {
            success: true,
            data: {
              type: QuestionPickType.NORMAL,
              gameId: game.id,
              timer: timerDto ?? null,
              question
            }
          };
        }

        return {
          success: false,
          data: {
            type: QuestionPickType.NORMAL,
            gameId: game.id
          }
        };
      }

      case GamePhase.ANSWERING: {
        const questionPickType = game.gameState.stakeQuestionData
          ? QuestionPickType.STAKE
          : game.gameState.secretQuestionData
            ? QuestionPickType.SECRET
            : QuestionPickType.NORMAL;

        return {
          success: true,
          data: {
            type: questionPickType,
            gameId: game.id,
            ...(questionPickType === QuestionPickType.NORMAL && timerDto
              ? { timer: timerDto, question }
              : {})
          }
        };
      }

      default:
        return {
          success: false,
          data: {
            type: QuestionPickType.NORMAL,
            gameId: game.id
          }
        };
    }
  }
}
