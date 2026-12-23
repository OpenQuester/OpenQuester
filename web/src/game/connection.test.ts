import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "@/api/client";
import { recordServerDate } from "@/lib/clock";
import { buzzerOpensIn, canBuzz } from "./selectors";
import { BUZZ_PENDING_TIMEOUT_MS, GameConnection } from "./connection";
import { ALICE, BOB, player, question, round, snapshot, timer } from "./fixtures";
import type { FileType, QuestionFile } from "./protocol";
import { useGameStore } from "./store";

const { socket, listeners } = vi.hoisted(() => {
  const listeners = new Map<string, (payload: unknown) => void>();
  return {
    listeners,
    socket: {
      id: "first-connection",
      timeout: vi.fn().mockReturnThis(),
      emitWithAck: vi.fn(),
      connected: true,
      on: vi.fn((name: string, listener: (payload: unknown) => void) =>
        listeners.set(name, listener),
      ),
      emit: vi.fn(),
      removeAllListeners: vi.fn(() => listeners.clear()),
      disconnect: vi.fn(),
    },
  };
});

vi.mock("socket.io-client", () => ({ io: () => socket }));
vi.mock("@/api/client", () => ({ api: { POST: vi.fn() } }));

let connection: GameConnection;
let images: HTMLImageElement[];
let media: HTMLMediaElement[];

beforeEach(() => {
  vi.useFakeTimers();
  socket.connected = true;
  socket.id = "first-connection";
  socket.emitWithAck.mockReset();
  vi.mocked(api.POST).mockReset();
  socket.disconnect.mockClear();
  images = [];
  media = [];
  socket.emit.mockClear();
  vi.stubGlobal(
    "Image",
    vi.fn(function () {
      const image = document.createElement("img");
      image.decode = vi.fn().mockResolvedValue(undefined);
      images.push(image);
      return image;
    }),
  );
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(function (
    this: HTMLMediaElement,
  ) {
    if (this.hasAttribute("src")) media.push(this);
  });
  connection = new GameConnection("ABCD", ALICE, { role: "player" });
  connection.connect();
});

afterEach(() => {
  connection.close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllTimers();
  vi.useRealTimers();
});

function file(type: FileType, md5: string = type): QuestionFile {
  return { order: 0, displayTime: null, file: { type, md5, link: `https://media.example/${md5}` } };
}

function receiveQuestion(files: QuestionFile[]) {
  listeners.get("game-data")?.(
    snapshot({
      questionState: "media_downloading",
      currentQuestion: question(100, { questionFiles: files }),
    }),
  );
}

describe("connection authentication", () => {
  it("binds the acknowledged challenge to the current connection before joining", async () => {
    const challenge = "a".repeat(64);
    socket.emitWithAck.mockResolvedValueOnce(challenge);
    vi.mocked(api.POST).mockResolvedValueOnce({
      response: new Response(),
      data: { serverTimeMs: Date.now() },
    });
    listeners.get("connect")?.(undefined);
    expect(socket.emit).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(0);
    expect(socket.emitWithAck).toHaveBeenCalledWith("auth-challenge");
    expect(api.POST).toHaveBeenCalledWith("/v1/auth/socket", {
      body: { socketId: socket.id, challenge },
    });
    expect(socket.emit).toHaveBeenCalledWith("join", expect.objectContaining({ gameId: "ABCD" }));
  });

  it("discards an acknowledgement from a previous connection on the same client", async () => {
    socket.emitWithAck.mockResolvedValueOnce("a".repeat(64));
    listeners.get("connect")?.(undefined);
    socket.id = "second-connection";
    await vi.advanceTimersByTimeAsync(0);
    expect(api.POST).not.toHaveBeenCalled();
    expect(socket.emit).not.toHaveBeenCalled();
  });

  it("reports a failed challenge without joining", async () => {
    socket.emitWithAck.mockRejectedValueOnce(new Error("timeout"));
    listeners.get("connect")?.(undefined);
    await vi.advanceTimersByTimeAsync(0);
    expect(api.POST).not.toHaveBeenCalled();
    expect(socket.emit).not.toHaveBeenCalled();
    expect(useGameStore.getState().connection).toBe("failed");
  });
});

describe("confirmed game exit", () => {
  it("waits for this player's leave and ignores other leaves, phase changes and repeat clicks", () => {
    listeners.get("game-data")?.(snapshot());
    connection.leave();
    connection.leave();
    expect(socket.emit).toHaveBeenCalledExactlyOnceWith("user-leave");
    expect(useGameStore.getState().left).toBeNull();
    expect(socket.disconnect).not.toHaveBeenCalled();
    listeners.get("user-leave")?.({ user: BOB });
    listeners.get("game-pause")?.({ timer: null });
    expect(useGameStore.getState().pending?.action).toBe("user-leave");
    expect(useGameStore.getState().left).toBeNull();
    listeners.get("user-leave")?.({ user: ALICE });
    expect(useGameStore.getState().left).toEqual({ gameId: "ABCD", why: "left" });
    expect(socket.disconnect).toHaveBeenCalledOnce();
  });

  it.each(["error", "timeout"])(
    "keeps the game open after %s and allows retry",
    async (failure) => {
      listeners.get("game-data")?.(snapshot());
      connection.leave();
      if (failure === "error") listeners.get("error")?.({ message: "Leave failed" });
      else await vi.advanceTimersByTimeAsync(5000);
      expect(useGameStore.getState().left).toBeNull();
      expect(useGameStore.getState().pending).toBeNull();
      expect(useGameStore.getState().toasts.at(-1)?.kind).toBe("error");
      expect(socket.disconnect).not.toHaveBeenCalled();
      connection.leave();
      expect(socket.emit).toHaveBeenCalledTimes(2);
    },
  );

  it("treats deletion of the last lobby as a voluntary exit and records removal", () => {
    listeners.get("game-data")?.(snapshot());
    connection.leave();
    listeners.get("games")?.({ event: "deleted", data: { id: "abcd" } });
    expect(useGameStore.getState().left).toEqual({ gameId: "ABCD", why: "left", removed: true });
    expect(socket.disconnect).toHaveBeenCalledOnce();
  });

  it.each(["offline", "disconnect"])("completes local exit without rejoining after %s", (mode) => {
    listeners.get("game-data")?.(snapshot());
    if (mode === "offline") socket.connected = false;
    connection.leave();
    if (mode === "disconnect") listeners.get("disconnect")?.("transport close");
    expect(useGameStore.getState().left?.why).toBe("left");
    expect(useGameStore.getState().pending).toBeNull();
    expect(socket.disconnect).toHaveBeenCalledOnce();
  });
});

describe("answer submission retries", () => {
  it.each(["error", "timeout"])(
    "clears a pending answer after %s and permits retry",
    async (failure) => {
      listeners.get("game-data")?.(
        snapshot({
          questionState: "answering",
          answeringPlayer: ALICE,
          currentQuestion: question(),
        }),
      );
      connection.emit("answer-submitted", { answerText: "2" });
      expect(useGameStore.getState().pending?.action).toBe("answer-submitted");
      if (failure === "error") listeners.get("error")?.({ message: "Submission failed" });
      else await vi.advanceTimersByTimeAsync(10_000);
      expect(useGameStore.getState().pending).toBeNull();
      expect(useGameStore.getState().session?.submittedAnswer).toBeNull();
      connection.emit("answer-submitted", { answerText: "2" });
      expect(socket.emit).toHaveBeenCalledTimes(2);
      expect(socket.emit).toHaveBeenLastCalledWith("answer-submitted", { answerText: "2" });
      listeners.get("answer-submitted")?.({ answerText: "2" });
      expect(useGameStore.getState().pending).toBeNull();
      expect(useGameStore.getState().session?.submittedAnswer).toBe("2");
    },
  );
});

describe("question media readiness", () => {
  it("lets a solo showman finish real media preparation through the server", async () => {
    listeners.get("game-data")?.(
      snapshot(
        {
          currentRound: round(),
          questionState: "choosing",
        },
        [player(ALICE, "showman")],
      ),
    );
    listeners.get("question-data")?.({
      data: question(100, { questionFiles: [file("image")] }),
      timer: timer(30000),
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(socket.emit).not.toHaveBeenCalled();
    // Unrelated readiness updates must not abort the showman's pending preload.
    listeners.get("media-download-status")?.({
      playerId: ALICE,
      mediaDownloaded: false,
      allPlayersReady: false,
      timer: null,
    });
    images[0]!.dispatchEvent(new Event("load"));
    await vi.advanceTimersByTimeAsync(0);
    expect(socket.emit).toHaveBeenCalledExactlyOnceWith("media-downloaded");
    expect(useGameStore.getState().session?.state.questionState).toBe("media_downloading");
    listeners.get("media-download-status")?.({
      playerId: ALICE,
      mediaDownloaded: true,
      allPlayersReady: true,
      timer: timer(),
    });
    expect(useGameStore.getState().session?.state.questionState).toBe("showing");
  });
  it.each([false, true])(
    "keeps the solo loader after a late join (snapshot: %s)",
    async (rejoin) => {
      const state = {
        currentRound: round(),
        questionState: "media_downloading" as const,
        currentQuestion: question(100, { questionFiles: [file("image")] }),
        questionTransition: { timer: timer(1550), mediaReady: false, mediaEligiblePlayerIds: [] },
      };
      listeners.get("game-data")?.(snapshot(state, [player(ALICE, "showman")]));
      await vi.advanceTimersByTimeAsync(0);
      if (rejoin) {
        listeners.get("game-data")?.(
          snapshot(state, [player(ALICE, "showman"), player(BOB, "player")]),
        );
      } else listeners.get("join")?.(player(BOB, "player"));
      images.at(-1)!.dispatchEvent(new Event("load"));
      await vi.advanceTimersByTimeAsync(0);
      expect(socket.emit).toHaveBeenCalledExactlyOnceWith("media-downloaded");
    },
  );

  it("does not preload or ACK for a player outside the captured media roster", async () => {
    listeners.get("game-data")?.(
      snapshot({
        currentRound: round(),
        questionState: "media_downloading",
        currentQuestion: question(100, { questionFiles: [file("image")] }),
        questionTransition: { timer: timer(1550), mediaReady: false, mediaEligiblePlayerIds: [] },
      }),
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(images).toHaveLength(0);
    expect(socket.emit).not.toHaveBeenCalled();
  });

  it.each(["other player", "spectator", "final"])(
    "does not send a solo ACK for %s",
    async (scenario) => {
      listeners.get("game-data")?.(
        snapshot(
          {
            currentRound: round(scenario === "final" ? "final" : "simple"),
            questionState: "media_downloading",
            currentQuestion: question(),
          },
          [
            player(ALICE, scenario === "spectator" ? "spectator" : "showman"),
            ...(scenario === "other player" ? [player(BOB, "player")] : []),
          ],
        ),
      );
      await vi.advanceTimersByTimeAsync(0);
      expect(socket.emit).not.toHaveBeenCalled();
    },
  );
  it.each(["regular", "final"])(
    "does not acknowledge %s media with a missing URL",
    async (kind) => {
      const missing = { ...file("image"), file: { ...file("image").file, link: null } };
      if (kind === "regular") receiveQuestion([missing]);
      else {
        const q = question(100, { questionFiles: [missing] });
        listeners.get("game-data")?.(
          snapshot({
            currentRound: round("final"),
            questionState: "media_downloading",
            finalRoundData: {
              phase: "answering",
              submittedBidPlayerIds: [],
              bids: {},
              answers: [],
              turnOrder: [ALICE],
              eliminatedThemes: [],
              questionData: {
                themeId: 10,
                themeName: "Final",
                question: q,
                mediaPreparationId: "missing",
              },
            },
          }),
        );
      }
      await vi.advanceTimersByTimeAsync(0);
      expect(socket.emit).not.toHaveBeenCalled();
    },
  );
  it("preloads a final question and acknowledges only its current preparation", async () => {
    listeners.get("game-data")?.(
      snapshot({
        currentRound: round("final"),
        questionState: "bidding",
        finalRoundData: {
          phase: "bidding",
          submittedBidPlayerIds: [],
          bids: {},
          answers: [],
          turnOrder: [ALICE],
          eliminatedThemes: [],
        },
      }),
    );
    const data = (id: string) => ({
      questionData: {
        themeId: 10,
        themeName: "Final",
        question: question(100, { questionFiles: [file("image", id)] }),
        mediaPreparationId: id,
      },
      timer: timer(30_000),
    });
    listeners.get("final-question-data")?.(data("old"));
    const old = images[0]!;
    listeners.get("final-question-data")?.(data("new"));
    old.dispatchEvent(new Event("load"));
    images[1]!.dispatchEvent(new Event("load"));
    await vi.advanceTimersByTimeAsync(0);
    expect(socket.emit).toHaveBeenCalledExactlyOnceWith("media-downloaded", {
      mediaPreparationId: "new",
    });
  });

  it("preloads a final preparation received in a rejoin snapshot", async () => {
    const q = question(100, { questionFiles: [file("image")] });
    listeners.get("game-data")?.(
      snapshot({
        currentRound: round("final"),
        questionState: "media_downloading",
        currentQuestion: null,
        finalRoundData: {
          phase: "answering",
          submittedBidPlayerIds: [],
          bids: {},
          answers: [],
          turnOrder: [ALICE],
          eliminatedThemes: [],
          questionData: {
            themeId: 10,
            themeName: "Final",
            question: q,
            mediaPreparationId: "rejoin",
          },
        },
      }),
    );
    images[0]!.dispatchEvent(new Event("load"));
    await vi.advanceTimersByTimeAsync(0);
    expect(socket.emit).toHaveBeenCalledExactlyOnceWith("media-downloaded", {
      mediaPreparationId: "rejoin",
    });
  });

  it.each(["close", "timeout", "replace", "disconnect"])(
    "releases stalled media on %s without acknowledging it",
    async (ending) => {
      receiveQuestion([file("image"), file("video")]);
      const image = images[0]!,
        video = media[0]!;
      if (ending === "close") connection.close();
      else if (ending === "disconnect") listeners.get("disconnect")?.("transport close");
      else if (ending === "replace") receiveQuestion([file("image", "next-image")]);
      else await vi.advanceTimersByTimeAsync(45_000);
      await vi.advanceTimersByTimeAsync(0);
      expect(image.hasAttribute("src")).toBe(false);
      expect(video.hasAttribute("src")).toBe(false);
      expect(image.onload).toBeNull();
      expect(video.oncanplaythrough).toBeNull();
      image.dispatchEvent(new Event("load"));
      video.dispatchEvent(new Event("canplaythrough"));
      await vi.advanceTimersByTimeAsync(0);
      expect(socket.emit).not.toHaveBeenCalled();
    },
  );
  it.each(["image load", "image decode", "audio", "video", "stalled"])(
    "does not acknowledge a failed %s before or after the local timeout",
    async (failure) => {
      receiveQuestion([file(failure === "audio" || failure === "video" ? failure : "image")]);
      if (failure === "image decode") {
        vi.mocked(images[0]!.decode).mockRejectedValueOnce(new Error("cannot decode"));
        images[0]!.dispatchEvent(new Event("load"));
      } else if (failure === "image load") {
        images[0]!.dispatchEvent(new Event("error"));
      } else if (failure === "audio" || failure === "video") {
        media[0]!.dispatchEvent(new Event("error"));
      }
      await vi.advanceTimersByTimeAsync(0);
      expect(socket.emit).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(45_000);
      expect(socket.emit).not.toHaveBeenCalled();
    },
  );

  it("waits for every successful load and image decode, then reports real media lengths", async () => {
    receiveQuestion([file("image"), file("audio"), file("video")]);
    let finishDecode!: () => void;
    vi.mocked(images[0]!.decode).mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finishDecode = resolve;
      }),
    );
    images[0]!.dispatchEvent(new Event("load"));
    for (const [index, element] of media.entries()) {
      Object.defineProperty(element, "duration", { value: index + 2.5 });
      element.dispatchEvent(new Event("canplaythrough"));
    }
    await vi.advanceTimersByTimeAsync(0);
    expect(socket.emit).not.toHaveBeenCalled();
    finishDecode();
    await vi.advanceTimersByTimeAsync(0);

    expect(socket.emit).toHaveBeenCalledExactlyOnceWith("media-downloaded", {
      mediaDurations: [
        { md5: "audio", durationMs: 2500 },
        { md5: "video", durationMs: 3500 },
      ],
    });
    await vi.advanceTimersByTimeAsync(45_000);
    expect(socket.emit).toHaveBeenCalledOnce();
  });

  it.each([0, 300])("preloads options and reports only %i authored durations", async (count) => {
    const questionFiles = Array.from({ length: count }, (_, order) => ({
      ...file("audio", `body-${order}`),
      order,
      waitForFinish: (order + 1) % 10 === 0,
    }));
    const optionFiles = [file("audio", "option-audio"), file("video", "option-video")];
    if (questionFiles[0]) optionFiles.unshift(questionFiles[0]);
    listeners.get("game-data")?.(
      snapshot({
        questionState: "media_downloading",
        currentQuestion: question(100, {
          answerType: "select",
          questionFiles,
          answers: optionFiles.map(({ file }, order) => ({ order, file, text: null })),
        }),
      }),
    );
    expect(media).toHaveLength(count + 2);
    const ready = (element: HTMLMediaElement) => {
      Object.defineProperty(element, "duration", { value: 2.5 });
      element.dispatchEvent(new Event("canplaythrough"));
    };
    media.slice(0, -1).forEach(ready);
    await vi.advanceTimersByTimeAsync(0);
    expect(socket.emit).not.toHaveBeenCalled();
    ready(media.at(-1)!);
    await vi.advanceTimersByTimeAsync(0);
    if (count) {
      expect(socket.emit).toHaveBeenCalledExactlyOnceWith("media-downloaded", {
        mediaDurations: questionFiles.map(({ file }) => ({ md5: file.md5, durationMs: 2500 })),
      });
    } else {
      expect(socket.emit).toHaveBeenCalledExactlyOnceWith("media-downloaded");
    }
  });

  it("immediately acknowledges a question with no media", async () => {
    receiveQuestion([]);
    await vi.advanceTimersByTimeAsync(0);
    expect(socket.emit).toHaveBeenCalledExactlyOnceWith("media-downloaded");
  });
  it("does not delay readiness for a fresh live pick while its opening is pending", async () => {
    listeners.get("game-data")?.(
      snapshot({ currentRound: round(), questionState: "choosing", currentTurnPlayerId: ALICE }),
    );
    listeners.get("question-data")?.({
      data: question(100, { textOrder: 0, questionFiles: [] }),
      timer: timer(30_000),
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(useGameStore.getState().questionPresentation?.complete).toBe(false);
    expect(socket.emit).toHaveBeenCalledExactlyOnceWith("media-downloaded");
  });
});

describe("spectator seat selection", () => {
  it("moves to the clicked seat only after this spectator becomes a player", () => {
    const spectator = player(ALICE, "spectator");
    const otherPlayer = player(BOB, "player");
    listeners.get("game-data")?.(snapshot({}, [spectator, otherPlayer]));

    connection.takeSeat(3);
    expect(socket.emit).toHaveBeenCalledExactlyOnceWith("player-role-change", {
      playerId: ALICE,
      newRole: "player",
    });
    listeners.get("player-role-change")?.({
      playerId: BOB,
      newRole: "player",
      players: [spectator, otherPlayer],
    });
    expect(socket.emit).toHaveBeenCalledOnce();

    const roleChanged = {
      playerId: ALICE,
      newRole: "player",
      players: [player(ALICE, "player", { slot: 0 }), otherPlayer],
    };
    listeners.get("player-role-change")?.(roleChanged);
    expect(socket.emit).toHaveBeenLastCalledWith("player-slot-change", { targetSlot: 3 });
    expect(socket.emit).toHaveBeenCalledTimes(2);
    listeners.get("player-role-change")?.(roleChanged);
    expect(socket.emit).toHaveBeenCalledTimes(2);
  });

  it("keeps the server-assigned seat when it is already the requested one", () => {
    listeners.get("game-data")?.(snapshot({}, [player(ALICE, "spectator")]));
    connection.takeSeat(0);
    listeners.get("player-role-change")?.({
      playerId: ALICE,
      newRole: "player",
      players: [player(ALICE, "player", { slot: 0 })],
    });
    expect(socket.emit).toHaveBeenCalledExactlyOnceWith("player-role-change", {
      playerId: ALICE,
      newRole: "player",
    });
  });
});

describe("buzz lock during the random draw", () => {
  beforeEach(() => {
    listeners.get("game-data")?.(
      snapshot({ currentRound: round(), questionState: "showing", currentQuestion: question(100) }),
    );
  });

  it("ends pending only for my false start and lets me retry after the lock", () => {
    connection.emit("question-answer");
    listeners.get("buzzer-false-start")?.({ playerId: BOB, lockMs: 3000 });
    expect(useGameStore.getState().pending?.action).toBe("question-answer");
    listeners.get("buzzer-false-start")?.({ playerId: ALICE, lockMs: 3000 });
    expect(useGameStore.getState().pending).toBeNull();
    const session = useGameStore.getState().session!;
    expect(canBuzz(session, ALICE).ok).toBe(false);
    vi.advanceTimersByTime(3000);
    expect(canBuzz(session, ALICE).ok).toBe(true);
    connection.emit("question-answer");
    expect(useGameStore.getState().pending?.action).toBe("question-answer");
  });

  it("stays locked past the normal wait until the draw names who answers", async () => {
    connection.emit("question-answer");

    // The server sends nothing for a press that joined the draw
    await vi.advanceTimersByTimeAsync(5_000);
    expect(useGameStore.getState().pending?.action).toBe("question-answer");

    listeners.get("question-answer")?.({
      userId: BOB,
      timer: { durationMs: 20_500, elapsedMs: 0 },
    });
    expect(useGameStore.getState().pending).toBeNull();
  });

  it("unlocks after the safety timeout when no result ever comes", async () => {
    connection.emit("question-answer");

    await vi.advanceTimersByTimeAsync(BUZZ_PENDING_TIMEOUT_MS);

    expect(useGameStore.getState().pending).toBeNull();
  });

  it("opens at the server boundary even when the device is 800 ms ahead", async () => {
    const serverTimeMs = Date.now() - 800;
    socket.emitWithAck.mockResolvedValueOnce("a".repeat(64));
    vi.mocked(api.POST).mockResolvedValueOnce({ response: new Response(), data: { serverTimeMs } });
    listeners.get("connect")?.(undefined);
    await vi.advanceTimersByTimeAsync(0);
    expect(socket.emit).toHaveBeenCalledWith("join", expect.objectContaining({ gameId: "ABCD" }));
    listeners.get("game-data")?.(
      snapshot({
        questionState: "showing",
        currentQuestion: question(100),
        currentRound: round(),
        timer: { ...timer(), startedAt: new Date(serverTimeMs).toISOString() },
        buzzerOpensAtMs: 3000,
      }),
    );
    const session = useGameStore.getState().session!;
    recordServerDate(new Date(serverTimeMs).toUTCString(), Date.now(), Date.now());
    vi.advanceTimersByTime(2999);
    expect(buzzerOpensIn(session)).toBe(1);
    vi.advanceTimersByTime(1);
    expect(buzzerOpensIn(session)).toBe(0);
  });
});
