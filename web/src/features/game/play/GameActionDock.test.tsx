import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { GameConnection } from "@/game/connection";
import { buildContentPlan } from "@/game/contentPlan";
import {
  ALICE,
  BOB,
  choosing,
  player,
  question,
  round,
  SAM,
  session,
  SHOWMAN,
  timer,
} from "@/game/fixtures";
import { reduce, type GameSession } from "@/game/reducer";
import { useGameStore } from "@/game/store";
import { i18n } from "@/i18n";

import { GameContext } from "../GameContext";
import { GameActionDock } from "./GameActionDock";
import { SecretStage } from "./SpecialStages";

function renderDock(s: GameSession, myId: number) {
  const emit = vi.fn();
  useGameStore.setState({ session: s, connection: "connected", pending: null });
  const connection = { emit, connected: true } as unknown as GameConnection;
  render(
    <GameContext.Provider value={{ connection, myId }}>
      <GameActionDock />
    </GameContext.Provider>,
  );
  return emit;
}

const showing = (extra = {}) =>
  session({
    currentRound: round(),
    questionState: "showing",
    currentQuestion: question(100),
    timer: timer(),
    ...extra,
  });

describe("Dock", () => {
  beforeEach(() => useGameStore.setState({ session: null, pending: null }));

  it.each([
    ["en", "user2 receives 650 points."],
    ["uk", "user2 отримує 650 балів."],
    ["ru", "user2 получает 650 баллов."],
  ])("renders the secret award in the %s dock", async (locale, announcement) => {
    await i18n.changeLanguage(locale);
    try {
      const awarded = reduce(choosing(), {
        type: "secret-question-awarded",
        payload: {
          questionId: 100,
          recipientPlayerId: ALICE,
          price: 650,
          appliedChange: 650,
          newScore: 1620,
          reason: "secretAward",
          timer: timer(),
        },
      });
      expect(awarded.players.find((player) => player.meta.id === ALICE)?.score).toBe(1620);
      renderDock(awarded, SHOWMAN);
      const status = screen.getByTestId("dock-status");
      expect(status.textContent).toBe(announcement);
      expect(within(status).getByText("user2")).toHaveClass("player-name");
      expect(within(status).getByText("650")).toHaveClass("text-success");
      expect(screen.getByRole("button", { name: i18n.t("dock.reveal.continue") })).toBeEnabled();
    } finally {
      await act(() => i18n.changeLanguage("en").then(() => undefined));
    }
  });

  it("opens direct answer input after presentation without a new timer or server event", () => {
    vi.useFakeTimers();
    try {
      const s = showing({
        questionState: "answering",
        answeringPlayer: ALICE,
        currentQuestion: question(100, {
          type: "secret",
          text: "Prompt",
          textOrder: 0,
          textDurationMs: 5000,
          answerDurationMs: 15000,
        }),
        timer: timer(20000),
        questionContentPlan: {
          totalMs: 5000,
          steps: [
            {
              startMs: 0,
              durationMs: 5000,
              items: [{ kind: "text", order: 0, placement: "screen", durationMs: 5000 }],
            },
          ],
        },
      });
      s.settings = { falseStart: false, buttonPressMode: "random_within_window" };
      renderDock(s, ALICE);
      expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
      act(() => vi.advanceTimersByTime(5001));
      expect(screen.getByRole("textbox")).toBeInTheDocument();
      expect(useGameStore.getState().session?.state.timer).toBe(s.state.timer);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([ALICE, SHOWMAN])("randomly picks only unplayed cells for eligible user %s", (id) => {
    const s = choosing();
    s.state.currentRound!.themes[0]!.questions[0]!.isPlayed = true;
    const emit = renderDock(s, id);
    const random = vi.spyOn(Math, "random");
    try {
      random.mockReturnValueOnce(0).mockReturnValueOnce(0.999);
      const button = screen.getByRole("button", { name: "Pick random question" });
      fireEvent.click(button);
      expect(emit).toHaveBeenLastCalledWith("question-pick", { questionId: 101 });
      fireEvent.click(button);
      expect(emit).toHaveBeenLastCalledWith("question-pick", { questionId: 110 });
      expect(screen.queryByRole("button", { name: "Skip to next round" })).not.toBeInTheDocument();
    } finally {
      random.mockRestore();
    }
  });

  it.each([BOB, SAM])("does not offer a random pick without board permissions to %s", (id) => {
    renderDock(choosing(), id);
    expect(screen.queryByTestId("pick-random-question")).not.toBeInTheDocument();
  });

  it("uses the board's unknown-turn fallback and explains an exhausted board", () => {
    const s = choosing();
    s.state.currentTurnPlayerId = null;
    s.turnUnknown = true;
    renderDock(s, BOB);
    expect(screen.getByTestId("pick-random-question")).toBeEnabled();
    act(() =>
      useGameStore.setState({
        session: {
          ...s,
          state: { ...s.state, currentRound: { ...s.state.currentRound!, themes: [] } },
        },
      }),
    );
    expect(screen.getByRole("button", { name: "No questions left" })).toBeDisabled();
  });

  it("waits for acceptance and rejects stale random clicks after a phase or turn change", () => {
    const s = choosing();
    const emit = renderDock(s, ALICE);
    const button = screen.getByTestId("pick-random-question");
    emit.mockImplementation(() => useGameStore.getState().setPending("question-pick"));
    fireEvent.click(button);
    fireEvent.click(button);
    expect(emit).toHaveBeenCalledTimes(1);
    act(() => useGameStore.getState().setPending(null));
    expect(button).toBeEnabled();
    // Update the store before React commits, as with an incoming socket event.
    act(() => {
      useGameStore.setState({ session: { ...s, state: { ...s.state, currentTurnPlayerId: BOB } } });
      fireEvent.click(button);
    });
    expect(emit).toHaveBeenCalledTimes(1);
    act(() => useGameStore.setState({ session: s }));
    const restored = screen.getByTestId("pick-random-question");
    act(() => {
      useGameStore.setState({ connection: "reconnecting" });
      fireEvent.click(restored);
    });
    expect(emit).toHaveBeenCalledTimes(1);
    act(() => useGameStore.setState({ connection: "connected" }));
    act(() => {
      useGameStore.setState({ session: { ...s, state: { ...s.state, questionState: "showing" } } });
      fireEvent.click(restored);
    });
    expect(emit).toHaveBeenCalledTimes(1);
  });

  it.each([ALICE, SHOWMAN])("explains final media readiness for player or showman %s", (id) => {
    const s = session({
      currentRound: round("final"),
      questionState: "media_downloading",
      finalRoundData: {
        phase: "answering",
        submittedBidPlayerIds: [],
        bids: {},
        answers: [],
        turnOrder: [ALICE],
        eliminatedThemes: [],
      },
    });
    renderDock(s, id);
    expect(
      screen.getAllByText("The final question starts when the media is ready.").length,
    ).toBeGreaterThan(0);
    expect(screen.getByTestId("dock-info")).toHaveTextContent(
      "Waiting for players to load the final question.",
    );
    expect(screen.queryByText(/buzzer opens/i)).not.toBeInTheDocument();
  });

  it.each(["bidding", "answering"] as const)(
    "preserves a final %s draft across pause and reconnect",
    (phase) => {
      const s = session({
        currentRound: round("final"),
        questionState: phase === "bidding" ? "bidding" : "answering",
        currentQuestion: question(200),
        timer: timer(60_000),
        finalRoundData: {
          phase,
          submittedBidPlayerIds: phase === "answering" ? [ALICE] : [],
          bids: phase === "answering" ? { [ALICE]: 100 } : {},
          answers: [],
          turnOrder: [ALICE],
          eliminatedThemes: [],
        },
      });
      s.players = s.players.map((p) => ({ ...p, score: 1000 }));
      renderDock(s, ALICE);
      const input = screen.getByRole("textbox");
      fireEvent.change(input, {
        target: { value: phase === "bidding" ? "575" : "Draft final answer" },
      });
      act(() =>
        useGameStore.setState({ session: { ...s, state: { ...s.state, isPaused: true } } }),
      );
      expect(input).not.toBeVisible();
      act(() => useGameStore.setState({ session: s, connection: "reconnecting" }));
      expect(input).not.toBeVisible();
      act(() => useGameStore.setState({ connection: "connected" }));
      expect(screen.getByRole("textbox")).toBe(input);
      expect(input).toHaveValue(phase === "bidding" ? "575" : "Draft final answer");
    },
  );

  it.each(["all-play", "final"] as const)(
    "isolates %s answer drafts across perspectives and timer submission",
    (mode) => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-10-21T12:00:00Z"));
      try {
        const entries = [ALICE, BOB].map((playerId) => ({
          playerId,
          stake: null,
          answer: null,
          submitted: false,
          isCorrect: null,
          scoreChange: null,
        }));
        const s = session({
          currentRound: round(mode === "final" ? "final" : "simple"),
          currentQuestion: question(100),
          questionState: mode === "final" ? "answering" : "showing",
          timer: timer(2000),
          ...(mode === "final"
            ? {
                finalRoundData: {
                  phase: "answering" as const,
                  submittedBidPlayerIds: [ALICE, BOB],
                  bids: { [ALICE]: 100, [BOB]: 100 },
                  answers: [],
                  turnOrder: [ALICE, BOB],
                  eliminatedThemes: [],
                },
              }
            : {
                allPlay: {
                  mode: "noRisk" as const,
                  questionId: 100,
                  price: 100,
                  maxStake: null,
                  priceMultiplier: null,
                  entries,
                },
              }),
        });
        const emit = vi.fn();
        const connection = { emit, connected: true } as unknown as GameConnection;
        useGameStore.setState({ session: s, connection: "connected", pending: null });
        const ui = (myId: number) => (
          <GameContext.Provider value={{ connection, myId }}>
            <GameActionDock />
          </GameContext.Provider>
        );
        const { rerender, unmount } = render(ui(ALICE));
        fireEvent.change(screen.getByRole("textbox"), { target: { value: "private player one" } });
        rerender(ui(BOB));
        expect(screen.getByRole("textbox")).toHaveValue("");
        fireEvent.change(screen.getByRole("textbox"), { target: { value: "player two" } });
        act(() => vi.advanceTimersByTime(1250));
        expect(emit).toHaveBeenCalledExactlyOnceWith(
          mode === "final" ? "final-answer-submit" : "all-play-answer",
          { answerText: "player two" },
        );
        unmount();
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it.each(["all-play", "final"] as const)("isolates %s bid drafts across perspectives", (mode) => {
    const entries = [ALICE, BOB].map((playerId) => ({
      playerId,
      stake: null,
      answer: null,
      submitted: false,
      isCorrect: null,
      scoreChange: null,
    }));
    const s = session({
      currentRound: round(mode === "final" ? "final" : "simple"),
      questionState: "bidding",
      timer: timer(60000),
      ...(mode === "final"
        ? {
            finalRoundData: {
              phase: "bidding" as const,
              submittedBidPlayerIds: [],
              bids: {},
              answers: [],
              turnOrder: [ALICE, BOB],
              eliminatedThemes: [],
            },
          }
        : {
            allPlay: {
              mode: "stake" as const,
              questionId: 100,
              price: 100,
              maxStake: null,
              priceMultiplier: null,
              entries,
            },
          }),
    });
    s.players = s.players.map((player) => ({ ...player, score: 1000 }));
    const connection = { emit: vi.fn(), connected: true } as unknown as GameConnection;
    useGameStore.setState({ session: s, connection: "connected", pending: null });
    const ui = (myId: number) => (
      <GameContext.Provider value={{ connection, myId }}>
        <GameActionDock />
      </GameContext.Provider>
    );
    const { rerender } = render(ui(ALICE));
    fireEvent.change(screen.getByRole("textbox", { name: "Your bid" }), {
      target: { value: "137" },
    });
    rerender(ui(BOB));
    expect(screen.getByRole("textbox", { name: "Your bid" })).not.toHaveValue("137");
  });

  it("requires a fresh secret recipient for a different question and ignores a departed player", async () => {
    const s = session({
      currentRound: round(),
      questionState: "secret_transfer",
      secretQuestionData: {
        questionId: 100,
        pickerPlayerId: ALICE,
        transferType: "any",
        transferDecisionPhase: true,
      },
    });
    const connection = { emit: vi.fn(), connected: true } as unknown as GameConnection;
    useGameStore.setState({ session: s, connection: "connected" });
    render(
      <GameContext.Provider value={{ connection, myId: ALICE }}>
        <SecretStage />
        <GameActionDock />
      </GameContext.Provider>,
    );
    await userEvent.click(screen.getByRole("radio", { name: /user3/ }));
    expect(screen.getByRole("radio", { name: /user3/ })).toBeChecked();
    act(() =>
      useGameStore.setState({
        session: { ...s, players: s.players.filter((p) => p.meta.id !== BOB) },
      }),
    );
    expect(screen.queryByRole("radio", { name: /user3/ })).toBeNull();
    expect(screen.getByRole("radio", { name: /user2/ })).toHaveAttribute("tabindex", "0");
    expect(screen.getByTestId("dock-status")).not.toHaveTextContent("user3");
    act(() =>
      useGameStore.setState({
        session: {
          ...s,
          state: {
            ...s.state,
            secretQuestionData: { ...s.state.secretQuestionData!, questionId: 101 },
          },
        },
      }),
    );
    expect(screen.getByRole("radio", { name: /user3/ })).not.toBeChecked();
  });

  it("preserves the answer field across pause and reconnect, but resets it for another question", () => {
    const s = showing({ questionState: "answering", answeringPlayer: ALICE });
    renderDock(s, ALICE);
    const input = screen.getByRole("textbox");
    fireEvent.change(input, { target: { value: "draft survives" } });
    act(() => useGameStore.setState({ session: { ...s, state: { ...s.state, isPaused: true } } }));
    expect(input).not.toBeVisible();
    act(() => useGameStore.setState({ session: s, connection: "reconnecting" }));
    expect(input).not.toBeVisible();
    act(() => useGameStore.setState({ connection: "connected" }));
    expect(screen.getByRole("textbox")).toBe(input);
    expect(input).toHaveValue("draft survives");
    act(() =>
      useGameStore.setState({
        session: {
          ...s,
          state: { ...s.state, currentQuestion: { ...s.state.currentQuestion!, id: 200 } },
        },
      }),
    );
    expect(screen.getByRole("textbox")).toHaveValue("");
  });

  it("keeps the draft disabled until the server resume time reaches the client", () => {
    vi.useFakeTimers();
    try {
      const s = showing({ questionState: "answering", answeringPlayer: ALICE });
      renderDock(s, ALICE);
      const input = screen.getByRole("textbox");
      fireEvent.change(input, { target: { value: "still answering" } });
      act(() =>
        useGameStore.setState({ session: { ...s, state: { ...s.state, isPaused: true } } }),
      );
      const resumedTimer = {
        ...timer(),
        elapsedMs: 500,
        resumedAt: new Date(Date.now() + 50).toISOString(),
      };
      act(() =>
        useGameStore.setState({ session: { ...s, state: { ...s.state, timer: resumedTimer } } }),
      );
      expect(screen.getByRole("textbox")).toBe(input);
      expect(input).toBeDisabled();
      act(() => {
        vi.advanceTimersByTime(250);
      });
      expect(screen.getByRole("textbox")).toHaveValue("still answering");
      expect(input).toBeEnabled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("gives an eligible player the buzzer and sends the buzz", async () => {
    const emit = renderDock(showing(), ALICE);
    expect(screen.getByTestId("dock-phase")).toHaveTextContent("Ready to buzz");
    await userEvent.click(screen.getByTestId("buzz"));
    expect(emit).toHaveBeenCalledWith("question-answer");
  });

  it.each(["number", "point"] as const)(
    "explains automatic checking for a regular %s answer",
    (answerType) => {
      renderDock(
        showing({
          questionState: "answering",
          answeringPlayer: ALICE,
          currentQuestion: question(100, {
            answerType,
            questionFiles: [
              {
                order: 0,
                displayTime: null,
                file: { md5: "image", type: "image", link: "/image.png" },
              },
            ],
          }),
        }),
        ALICE,
      );
      expect(
        screen.getAllByText(/checked automatically\. If no result arrives, the showman can skip/i)
          .length,
      ).toBeGreaterThan(0);
    },
  );

  it("does not turn an unavailable explicit point image into a text answer", () => {
    const invalid = question(100, {
      answerType: "point",
      pointImageOrder: 3,
      questionFiles: [
        { order: 0, displayTime: null, file: { md5: "image", type: "image", link: "/image.png" } },
      ],
    });
    renderDock(
      showing({ questionState: "answering", answeringPlayer: ALICE, currentQuestion: invalid }),
      ALICE,
    );
    expect(
      screen.getAllByText("The target picture is unavailable. Ask the showman to skip.").length,
    ).toBeGreaterThan(0);
    expect(screen.queryByRole("textbox", { name: "Your answer" })).toBeNull();
  });

  it("explains automatic checking during everyone-answer review", () => {
    renderDock(
      showing({
        currentQuestion: question(100, { type: "noRisk", answerType: "number" }),
        allPlay: {
          mode: "noRisk",
          questionId: 100,
          price: 100,
          maxStake: null,
          priceMultiplier: 2,
          entries: [
            {
              playerId: ALICE,
              stake: null,
              answer: null,
              submitted: false,
              isCorrect: null,
              scoreChange: null,
            },
          ],
        },
      }),
      ALICE,
    );
    expect(
      screen.getAllByText(/checked automatically; the showman reviews unrecognized answers/i)
        .length,
    ).toBeGreaterThan(0);
  });

  it("keeps final numeric answers on the manual-review path", () => {
    const s = session({
      currentRound: round("final"),
      questionState: "answering",
      currentQuestion: question(100, { answerType: "number" }),
      timer: timer(),
      finalRoundData: {
        phase: "answering",
        submittedBidPlayerIds: [ALICE],
        bids: { [ALICE]: 100 },
        answers: [],
        turnOrder: [ALICE],
        eliminatedThemes: [],
      },
    });
    renderDock(s, ALICE);
    expect(screen.queryByText(/checked automatically/i)).toBeNull();
    expect(screen.getAllByText(/answers are revealed in the review/i).length).toBeGreaterThan(0);
  });

  it("tells a spectator why they cannot buzz", () => {
    renderDock(showing(), SAM);
    expect(screen.queryByTestId("buzz")).toBeNull();
    expect(screen.getByTestId("dock-info")).toHaveTextContent("spectators can't buzz");
  });

  it("only offers Pass for questions that accept it before buzzing", async () => {
    const emit = renderDock(showing(), ALICE);
    await userEvent.click(screen.getByRole("button", { name: "Pass" }));
    expect(emit).toHaveBeenCalledWith("question-skip");

    act(() =>
      useGameStore.setState({
        session: showing({
          currentQuestion: question(100, { type: "noRisk" }),
          questionEligiblePlayers: [ALICE],
        }),
      }),
    );
    expect(screen.getByTestId("buzz")).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Pass" })).toBeNull();
  });

  it.each(["noRisk", "secret", "stake"] as const)(
    "lets the answerer give up a %s point question",
    async (type) => {
      const currentQuestion = question(100, {
        type,
        answerType: "point",
        questionFiles: [
          {
            order: 0,
            displayTime: null,
            file: { md5: "image", type: "image", link: "https://x/map.png" },
          },
        ],
      });
      const questionContentPlan = buildContentPlan({
        ...currentQuestion,
        files: currentQuestion.questionFiles,
      })!;
      const emit = renderDock(
        showing({
          questionState: "answering",
          answeringPlayer: ALICE,
          currentQuestion,
          questionContentPlan,
          timer: { ...timer(), elapsedMs: questionContentPlan.totalMs },
        }),
        ALICE,
      );
      const giveUp = screen.getByRole("button", { name: "Give up" });
      await userEvent.click(giveUp);
      expect(emit).toHaveBeenCalledExactlyOnceWith("question-skip");
      act(() => useGameStore.setState({ pending: { action: "question-skip", at: Date.now() } }));
      expect(giveUp).toBeDisabled();
    },
  );

  it("explains an already-used buzzer", () => {
    renderDock(
      showing({
        answeredPlayers: [{ player: ALICE, result: -100, score: -100, answerType: "wrong" }],
      }),
      ALICE,
    );
    expect(screen.getByTestId("dock-info")).toHaveTextContent("You already answered this one");
  });

  it.each([
    { type: "simple" as const, answerType: "number" as const },
    { type: "simple" as const, answerType: "point" as const },
    { type: "choice" as const, answerType: "text" as const },
  ])(
    "allows only neutral skip for automatic-format answers before and after submission: %o",
    async (q) => {
      const s = showing({
        questionState: "answering",
        answeringPlayer: BOB,
        currentQuestion: question(100, q),
      });
      const emit = renderDock(s, SHOWMAN);
      expect(screen.getByText("The player must select, enter, or mark an answer.")).toBeVisible();
      expect(screen.queryByTestId("judge-correct")).toBeNull();
      expect(screen.queryByTestId("judge-wrong")).toBeNull();
      await userEvent.click(screen.getByTestId("judge-skip"));
      expect(emit).toHaveBeenCalledWith("answer-result", { answerType: "skip", scoreResult: 0 });
      for (const answerText of [null, "42"]) {
        act(() =>
          useGameStore.setState({
            session: reduce(s, { type: "answer-submitted", payload: { answerText } }),
          }),
        );
        expect(screen.queryByTestId("judge-correct")).toBeNull();
        expect(screen.queryByTestId("judge-wrong")).toBeNull();
        expect(
          screen.getByText("The answer was sent. Wait for the result or skip without points."),
        ).toBeVisible();
      }
    },
  );

  it.each(["text", "point"] as const)(
    "waits for question-data before deciding how to judge %s",
    (answerType) => {
      const state = showing({
        currentQuestion: null,
        questionState: "answering",
        answeringPlayer: BOB,
      });
      renderDock(state, SHOWMAN);
      expect(screen.getAllByText("Waiting for question details.").length).toBeGreaterThan(0);
      expect(screen.queryByTestId("judge-correct")).toBeNull();
      expect(screen.getByTestId("judge-skip")).toBeVisible();
      const received = reduce(state, {
        type: "question-data",
        payload: { data: question(100, { answerType }), timer: timer() },
      });
      act(() => useGameStore.setState({ session: received }));
      if (answerType === "text") expect(screen.getByTestId("judge-correct")).toBeVisible();
      else {
        expect(screen.queryByTestId("judge-correct")).toBeNull();
        expect(screen.getByText("The player must select, enter, or mark an answer.")).toBeVisible();
      }
    },
  );

  it.each([
    { label: "text", data: { answerType: "text" as const }, expected: "input" },
    { label: "number", data: { answerType: "number" as const }, expected: "input" },
    { label: "choice", data: { type: "choice" as const }, expected: "choice" },
    {
      label: "point",
      data: {
        answerType: "point" as const,
        questionFiles: [
          {
            order: 0,
            displayTime: null,
            file: { md5: "x", type: "image" as const, link: "https://x/map.png" },
          },
        ],
      },
      expected: "point",
    },
  ])(
    "waits for $label question data before offering the answerer an input",
    ({ data, expected }) => {
      const state = showing({
        currentQuestion: null,
        questionState: "answering",
        answeringPlayer: ALICE,
      });
      const emit = renderDock(state, ALICE);
      expect(screen.getByTestId("dock-info")).toHaveTextContent("Waiting for question details.");
      expect(screen.queryByRole("textbox")).toBeNull();
      expect(screen.queryByRole("button", { name: /send/i })).toBeNull();
      expect(emit).not.toHaveBeenCalled();
      const received = reduce(state, {
        type: "question-data",
        payload: { data: question(100, data), timer: timer() },
      });
      act(() => useGameStore.setState({ session: received }));
      if (expected === "input") expect(screen.getByRole("textbox")).toBeVisible();
      else expect(screen.queryByRole("textbox")).toBeNull();
      if (expected === "point") expect(screen.getByTestId("dock-info")).toHaveTextContent(/click/i);
      if (expected === "choice")
        expect(screen.getByTestId("dock-info")).toHaveTextContent(/option/i);
    },
  );

  it.each([BOB, SAM])("shows waiting details to other player and spectator %s", (id) => {
    renderDock(
      showing({ currentQuestion: null, questionState: "answering", answeringPlayer: ALICE }),
      id,
    );
    expect(screen.getByTestId("dock-info")).toHaveTextContent("Waiting for question details.");
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("does not claim a pending press has entered the draw", () => {
    const s = showing();
    s.settings = { falseStart: true, buttonPressMode: "random_within_window" };
    renderDock(s, ALICE);
    act(() => useGameStore.getState().setPending("question-answer", ALICE));
    expect(screen.getByTestId("buzz")).toBeDisabled();
    expect(screen.getByTestId("buzz")).toHaveTextContent("Waiting for the result");
  });

  it("only shows the Space hint after the buzzer opens", () => {
    const s = showing({ buzzerOpensAtMs: 10_000 });
    renderDock(s, ALICE);
    const button = screen.getByTestId("buzz");
    expect(button).toBeEnabled();
    expect(button).not.toHaveTextContent("Space");
    act(() =>
      useGameStore.setState({
        session: reduce(s, { type: "buzzer-open", payload: { buzzerOpensAtMs: 0 } }),
      }),
    );
    expect(screen.getByTestId("buzz")).toHaveTextContent("Space");
  });

  it("lets the showman judge with the question value", async () => {
    const emit = renderDock(showing({ questionState: "answering", answeringPlayer: BOB }), SHOWMAN);
    expect(screen.getByTestId("dock-status")).toHaveTextContent("user3 is answering — judge it");
    await userEvent.click(screen.getByTestId("judge-wrong"));
    expect(emit).toHaveBeenCalledWith("answer-result", { scoreResult: -100, answerType: "wrong" });
  });

  it("describes continuation while another player answers a direct script step", () => {
    const s = showing({ questionState: "answering", answeringPlayer: BOB });
    s.state.scriptView = {
      questionId: s.state.currentQuestion!.id!,
      programCounter: 3,
      waitingFor: "answer",
      actorId: BOB,
      answererIds: [BOB],
      answerMode: "direct",
    };
    renderDock(s, ALICE);
    expect(
      screen.queryAllByText("The question continues when this answer is resolved.").length,
    ).toBeGreaterThan(0);
    expect(screen.queryByText(/buzzer reopens/)).not.toBeInTheDocument();
  });

  it("uses the scripted score estimate and omits it when the recipient cannot see the amount", () => {
    const s = showing({ questionState: "answering", answeringPlayer: BOB });
    const view = {
      questionId: s.state.currentQuestion!.id!,
      programCounter: 3,
      waitingFor: "answer" as const,
      actorId: BOB,
      answererIds: [BOB],
      answerMode: "direct" as const,
    };
    s.state.scriptView = { ...view, scoreEstimate: { win: 200, lose: 0 } };
    const emit = renderDock(s, SHOWMAN);
    expect(screen.getByTestId("judge-correct")).toHaveTextContent("+200");
    expect(screen.getByTestId("judge-wrong")).toHaveTextContent("±0");
    expect(screen.queryByTestId("judge-correct-double")).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId("judge-wrong"));
    expect(emit).toHaveBeenCalledWith("answer-result", { scoreResult: 0, answerType: "wrong" });
    act(() =>
      useGameStore.setState({ session: { ...s, state: { ...s.state, scriptView: view } } }),
    );
    expect(screen.getByTestId("judge-correct")).toHaveAccessibleName("Correct C");
    expect(screen.getByTestId("judge-wrong")).toHaveAccessibleName("Wrong W");
  });

  it("offers a single neutral zero-point ruling and disables it while pending", async () => {
    const emit = renderDock(showing({ questionState: "answering", answeringPlayer: BOB }), SHOWMAN);
    const skip = screen.getByRole("button", { name: "Skip, 0" });
    expect(screen.queryByTestId("judge-correct-zero")).toBeNull();
    expect(screen.queryByTestId("judge-wrong-zero")).toBeNull();
    await userEvent.click(skip);
    expect(emit).toHaveBeenCalledExactlyOnceWith("answer-result", {
      answerType: "skip",
      scoreResult: 0,
    });
    act(() => useGameStore.setState({ pending: { action: "answer-result", at: Date.now() } }));
    expect(skip).toBeDisabled();
  });

  it("freezes actions while paused", () => {
    renderDock(showing({ isPaused: true }), ALICE);
    expect(screen.getByTestId("dock-phase")).toHaveTextContent("Paused");
    expect(screen.queryByTestId("buzz")).toBeNull();
  });

  it("sends the chosen auction amount or the distinct all-in/pass actions and guards pending", async () => {
    const s = session({
      currentRound: round(),
      currentQuestion: question(100, { type: "stake", price: 100 }),
      currentTurnPlayerId: ALICE,
      questionState: "bidding",
      scriptView: {
        questionId: 99,
        programCounter: 2,
        waitingFor: null,
        actorId: null,
        answererIds: [],
        answerMode: "direct",
      },
      stakeQuestionData: {
        pickerPlayerId: ALICE,
        questionId: 100,
        questionPrice: 300,
        maxPrice: null,
        bids: { [BOB]: 100 },
        passedPlayers: [],
        biddingOrder: [ALICE, BOB],
        currentBidderIndex: 1, // Native snapshots prefer currentTurnPlayerId.
        highestBid: 100,
        winnerPlayerId: null,
        biddingPhase: true,
      },
    });
    s.players = s.players.map((p) => ({ ...p, score: p.meta.id === ALICE ? 600 : 500 }));
    const emit = renderDock(s, ALICE);
    const slider = screen.getByRole("slider", { name: "Bid amount slider" });
    expect(slider).toHaveAttribute("min", "101");
    fireEvent.change(slider, { target: { value: "250" } });
    expect(screen.getByRole("textbox", { name: "Your bid" })).toHaveValue("250");
    await userEvent.click(screen.getByTestId("bid-submit"));
    expect(emit).toHaveBeenLastCalledWith("stake-bid-submit", {
      bidType: "normal",
      bidAmount: 250,
    });
    act(() => useGameStore.setState({ pending: { action: "stake-bid-submit", at: Date.now() } }));
    expect(screen.getByTestId("bid-submit")).toBeDisabled();
    expect(screen.getByTestId("bid-pass")).toBeDisabled();
    expect(screen.getByRole("button", { name: /All-in/ })).toBeDisabled();
    act(() => useGameStore.setState({ pending: null }));
    expect(screen.getByRole("textbox", { name: "Your bid" })).toHaveValue("250");
    await userEvent.click(screen.getByRole("button", { name: /All-in/ }));
    expect(emit).toHaveBeenLastCalledWith("stake-bid-submit", {
      bidType: "all-in",
      bidAmount: null,
    });
    await userEvent.click(screen.getByTestId("bid-pass"));
    expect(emit).toHaveBeenLastCalledWith("stake-bid-submit", { bidType: "pass", bidAmount: null });
  });

  const thirdBidder = 5;
  const finalAuction = { roundType: "final", nominal: null, minimum: 100 } as const;
  it.each([
    { myId: ALICE, ...finalAuction },
    { myId: BOB, ...finalAuction },
    { myId: thirdBidder, ...finalAuction },
    { myId: ALICE, roundType: "simple", nominal: 100, minimum: 500 },
  ] as const)(
    "updates scripted $roundType auction controls from server snapshots for player $myId",
    async ({ myId, roundType, nominal, minimum }) => {
      const currentRound = round(roundType);
      if (roundType === "final") {
        currentRound.themes = currentRound.themes.map((theme) => ({ ...theme, questions: [] }));
      }
      let s = session(
        {
          currentRound,
          currentQuestion: question(100, { type: "stake", price: nominal }),
          currentTurnPlayerId: ALICE,
          questionState: "bidding",
          scriptView: {
            questionId: 100,
            programCounter: 1,
            waitingFor: "answerer",
            actorId: ALICE,
            answererIds: [ALICE, BOB, thirdBidder],
            answerMode: "button",
          },
          stakeQuestionData: {
            pickerPlayerId: ALICE,
            questionId: 100,
            questionPrice: minimum,
            maxPrice: null,
            bids: {},
            passedPlayers: [],
            biddingOrder: [ALICE, BOB, thirdBidder],
            currentBidderIndex: 0,
            highestBid: null,
            winnerPlayerId: null,
            biddingPhase: true,
          },
        },
        [ALICE, BOB, thirdBidder].map((id) => player(id, "player", { score: 600 })),
      );
      const emit = renderDock(s, myId);
      const expectControls = async (bidderId: number, amount: number, canPass: boolean) => {
        if (myId !== bidderId) {
          expect(screen.queryByTestId("bid-submit")).not.toBeInTheDocument();
          expect(screen.queryByTestId("bid-pass")).not.toBeInTheDocument();
          return;
        }
        expect(screen.getByRole("textbox", { name: "Your bid" })).toHaveValue(String(amount));
        expect(screen.getByRole("button", { name: /All-in/ })).toBeEnabled();
        if (canPass) expect(screen.getByTestId("bid-pass")).toBeEnabled();
        else expect(screen.queryByTestId("bid-pass")).not.toBeInTheDocument();
        const submit = screen.getByTestId("bid-submit");
        expect(submit).toBeEnabled();
        await userEvent.click(submit);
        expect(emit).toHaveBeenCalledExactlyOnceWith("stake-bid-submit", {
          bidType: "normal",
          bidAmount: amount,
        });
      };
      const update = (currentBidderIndex: number, passedPlayers: number[]) => {
        const gameState: GameSession["state"] = {
          ...s.state,
          scriptView: {
            ...s.state.scriptView!,
            actorId: s.state.stakeQuestionData!.biddingOrder[currentBidderIndex] ?? null,
          },
          stakeQuestionData: {
            ...s.state.stakeQuestionData!,
            currentBidderIndex,
            highestBid: minimum,
            bids: passedPlayers.length ? { [ALICE]: minimum, [BOB]: null } : { [ALICE]: minimum },
            passedPlayers,
          },
        };
        s = reduce(s, { type: "question-script-state", payload: { gameState, scores: [] } });
        act(() => useGameStore.setState({ session: s }));
      };

      await expectControls(ALICE, minimum, false);
      update(1, []);
      await expectControls(BOB, minimum + 1, true);
      update(2, [BOB]);
      await expectControls(thirdBidder, minimum + 1, true);
    },
  );

  it.each(["all-play", "final"] as const)(
    "submits the slider value in %s bidding",
    async (mode) => {
      const common = {
        currentRound: round(mode === "final" ? "final" : "simple"),
        questionState: "bidding" as const,
      };
      const s =
        mode === "final"
          ? session({
              ...common,
              finalRoundData: {
                phase: "bidding",
                submittedBidPlayerIds: [],
                bids: {},
                answers: [],
                turnOrder: [ALICE],
                eliminatedThemes: [],
              },
            })
          : session({
              ...common,
              allPlay: {
                mode: "stake",
                questionId: 100,
                price: 100,
                maxStake: null,
                priceMultiplier: null,
                entries: [
                  {
                    playerId: ALICE,
                    stake: null,
                    answer: null,
                    submitted: false,
                    isCorrect: null,
                    scoreChange: null,
                  },
                ],
              },
            });
      s.players = s.players.map((p) => ({ ...p, score: mode === "final" ? 200 : 0 }));
      const emit = renderDock(s, ALICE);
      const slider = screen.getByRole("slider", { name: "Bid amount slider" });
      expect(slider).toHaveAttribute("max", mode === "final" ? "200" : "100");
      fireEvent.change(slider, { target: { value: "25" } });
      await userEvent.click(screen.getByTestId("bid-submit"));
      expect(emit).toHaveBeenCalledWith(
        mode === "final" ? "final-bid-submit" : "all-play-stake",
        mode === "final" ? { bid: 25 } : { amount: 25 },
      );
    },
  );
});
