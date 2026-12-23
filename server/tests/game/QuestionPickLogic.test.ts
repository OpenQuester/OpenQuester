import { describe, expect, it } from "@jest/globals";
import { ClientResponse } from "domain/enums/ClientResponse";
import { QuestionPickLogic } from "domain/logic/question/QuestionPickLogic";
import { buildGame } from "tests/integration/recovery/SingleInstanceRestartRecoveryFixtures";
import { PackageUtils } from "tests/utils/PackageUtils";

function board() {
  const game = buildGame("PICK", null);
  const pack = new PackageUtils().createTestPackageData({ id: 1, username: "owner" });
  const theme = { ...pack.rounds[0].themes[0], id: 10 };
  const question = { ...theme.questions[0], id: 20 };
  const cell = { id: 20, price: 100, order: 0, isPlayed: false, questionComment: null };
  game.gameState.currentRound!.themes = [
    { ...theme, description: null, questions: [cell] },
    { ...theme, id: 11, description: null, questions: [] }
  ];
  return { game, question, theme, cell };
}

describe("Active board membership", () => {
  it("permits an unplayed cell once and keeps completion idempotent", () => {
    const { game, question, theme, cell } = board();
    const pick = { question, theme };
    expect(QuestionPickLogic.validateQuestionPick(game, pick)).toEqual(pick);
    QuestionPickLogic.processNormalQuestionPick(game, question, theme.id);
    expect(cell.isPlayed).toBe(true);
    expect(() => QuestionPickLogic.validateQuestionPick(game, pick)).toThrow(
      ClientResponse.QUESTION_ALREADY_PLAYED
    );
    QuestionPickLogic.markQuestionPlayed(game, question.id, theme.id);
  });

  it("requires the exact theme and an explicit unplayed flag for every package question type", () => {
    const { game, question, theme, cell } = board();
    for (const source of theme.questions) {
      expect(() =>
        QuestionPickLogic.validateQuestionPick(game, {
          question: { ...source, id: 20 },
          theme: { ...theme, id: 11 }
        })
      ).toThrow(ClientResponse.QUESTION_NOT_FOUND);
    }
    Reflect.deleteProperty(cell, "isPlayed");
    expect(() => QuestionPickLogic.validateQuestionPick(game, { question, theme })).toThrow(
      ClientResponse.QUESTION_NOT_FOUND
    );
    game.gameState.currentRound = null;
    expect(() => QuestionPickLogic.validateQuestionPick(game, { question, theme })).toThrow(
      ClientResponse.QUESTION_NOT_FOUND
    );
  });

  it("fails a missing played-state write before touching a question or pending answer", () => {
    const { game, question } = board();
    const before = structuredClone(game.gameState);
    expect(() => QuestionPickLogic.processNormalQuestionPick(game, question, 11)).toThrow(
      ClientResponse.QUESTION_NOT_FOUND
    );
    expect(() => QuestionPickLogic.markQuestionPlayed(game, question.id, 11)).toThrow(
      ClientResponse.QUESTION_NOT_FOUND
    );
    expect(game.gameState).toEqual(before);
  });
});
