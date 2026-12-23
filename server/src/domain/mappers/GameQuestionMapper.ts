import { ClientResponse } from "domain/enums/ClientResponse";
import { ClientError } from "domain/errors/ClientError";
import type { GameStateQuestionDTO } from "domain/types/dto/game/state/GameStateQuestionDTO";
import { PackageQuestionType } from "domain/enums/package/QuestionType";
import { QuestionContentPlanLogic } from "domain/logic/question/QuestionContentPlanLogic";
import { Game } from "domain/entities/game/Game";
import { SocketIOGameEvents } from "domain/enums/SocketIOEvents";
import type { GameStateTimerDTO } from "domain/types/dto/game/state/GameStateTimerDTO";
import type { BroadcastEvent } from "domain/types/service/ServiceResult";
import type { AllPlayStartEventPayload } from "domain/types/socket/events/game/AllPlayEventPayloads";
import { GameStateDTO } from "domain/types/dto/game/state/GameStateDTO";
import {
  type QuestionTextItemDTO,
  PackageQuestionDTO
} from "domain/types/dto/package/PackageQuestionDTO";
import { SimplePackageQuestionDTO } from "domain/types/dto/package/SimplePackageQuestionDTO";
import { PackageDTO } from "domain/types/dto/package/PackageDTO";

export class GameQuestionMapper {
  public static buildEveryoneQuestionStartBroadcast(
    game: Game,
    timer: GameStateTimerDTO | null
  ): BroadcastEvent<AllPlayStartEventPayload> {
    const data = game.gameState.allPlay!;

    return {
      event: SocketIOGameEvents.ALL_PLAY_START,
      data: {
        mode: data.mode,
        questionId: data.questionId,
        players: data.entries.map((entry) => entry.playerId),
        price: data.price,
        maxStake: data.maxStake,
        priceMultiplier: data.priceMultiplier,
        wrongAnswerPenalty: data.wrongAnswerPenalty,
        timer
      },
      room: game.id
    };
  }

  /**
   * Retrieve DTO of question by package data, round and questionId (from DB)
   * @param pack package DTO
   * @param roundId id of round
   * @param questionId question id from DB
   */
  public static getQuestionAndTheme(pack: PackageDTO, roundId: number, questionId: number) {
    const round = pack.rounds.find((round) => round.id === roundId);
    if (!round?.themes?.length) {
      return null;
    }

    for (const theme of round.themes) {
      const question = theme.questions.find((q) => q.id === questionId);
      if (question) {
        return { question, theme };
      }
    }

    return null;
  }

  /** Excludes answerText, answerFiles, and answerHint */
  public static mapToSimpleQuestion(
    question: PackageQuestionDTO,
    revealPrice = question.type !== PackageQuestionType.SECRET
  ): SimplePackageQuestionDTO {
    return {
      id: question.id,
      answerDelay: question.answerDelay,
      answerDurationMs: question.answerDurationMs ?? null,
      // Players receive the answer format. Correct values stay in the full server-side question.
      answerType: question.answerType ?? null,
      pointImageOrder: question.pointImageOrder ?? null,
      isHidden: question.isHidden,
      order: question.order,
      price: question.price,
      ...(revealPrice && question.realPrice != null ? { realPrice: question.realPrice } : {}),
      subType: question.subType,
      type: question.type,
      allowedPrices: question.allowedPrices,
      answers: question.answers,
      maxPrice: question.maxPrice,
      priceMultiplier: question.priceMultiplier,

      questionFiles: question.questionFiles,
      showAnswerDuration: question.showAnswerDuration,
      showDelay: question.showDelay,
      text: question.text,
      textOrder: question.textOrder ?? null,
      textDurationMs: question.textDurationMs ?? null,
      textWaitForFinish: question.textWaitForFinish ?? null,
      textItems: this.mapPublicTextItems(question.textItems),
      playMediaSimultaneously: question.playMediaSimultaneously ?? true,
      transferType: question.transferType
    };
  }

  public static mapPublicTextItems(
    items: QuestionTextItemDTO[] | null | undefined
  ): QuestionTextItemDTO[] | null {
    return (
      items?.map((item) =>
        item.placement === "replic"
          ? {
              ...item,
              text: "",
              durationMs: item.durationMs ?? QuestionContentPlanLogic.textDuration(item.text)
            }
          : item
      ) ?? null
    );
  }

  public static setQuestionPlayed(game: Game, questionId: number, themeId: number): void {
    this.requireBoardQuestion(game, questionId, themeId).isPlayed = true;
  }

  public static isQuestionPlayed(game: Game, questionId: number, themeId: number): boolean {
    return this.requireBoardQuestion(game, questionId, themeId).isPlayed;
  }

  public static getPlayedAndAllQuestions(gameState: GameStateDTO) {
    const played = [];
    const all = [];

    if (!gameState.currentRound) {
      return { played: [], all: [] };
    }

    for (const theme of gameState.currentRound.themes) {
      for (const question of theme.questions) {
        all.push(question);
        if (question.isPlayed) {
          played.push(question);
        }
      }
    }

    return { played, all };
  }

  private static requireBoardQuestion(
    game: Game,
    questionId: number,
    themeId: number
  ): GameStateQuestionDTO {
    const theme = game.gameState.currentRound?.themes.find((item) => item.id === themeId);
    const cell = theme?.questions.find((item) => item.id === questionId);
    if (!cell || typeof cell.isPlayed !== "boolean") {
      throw new ClientError(ClientResponse.QUESTION_NOT_FOUND);
    }

    return cell;
  }
}
