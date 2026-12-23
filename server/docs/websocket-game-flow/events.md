# Game Socket.IO events reference

Legend:

- **C→S**: client emits to server (request)
- **S→C**: server emits to client(s) (broadcast)
- Some events reuse the same name for request + broadcast; others are only one direction.

Common payload shapes (backend types):

- `timer`: `GameStateTimerDTO` = `{ startedAt: Date, durationMs: number, elapsedMs: number }`
- `error`: `{ message: string }` (sent to the origin socket)
- `games`: `GameEventDTO` = `{ event: "created" | "changed" | "deleted", data }`

Namespace:

- Game-flow events are emitted on `/games`.
- On each `/games` connection, emit `auth-challenge` with no payload and an acknowledgement callback. The callback receives a single-use, 64-character lowercase hex string valid for 30 seconds. A new request replaces the previous challenge.
- Send `{socketId, challenge}` with the session cookie to `POST /v1/auth/socket`, then wait for HTTP 200 before joining. Reconnects require a fresh challenge. Deploy the updated server and clients together.
- Only the connection owner consumes the challenge. An HTTP handler on another replica requests confirmation via the Socket.IO adapter. Replacement revokes the previous binding and disconnects only the local socket whose ID and account match on its owning server.

---

## Quick lookup (jump table)

Click an event name to jump to its section.

| Area        | Event                                                   | Direction |
| ----------- | ------------------------------------------------------- | --------- |
| Lobby       | [`games`](#games)                                       | S→C       |
| Lobby       | [`join`](#join)                                         | C→S + S→C |
| Lobby       | [`game-data`](#game-data)                               | S→C       |
| Lobby       | [`user-change`](#user-change)                           | S→C       |
| Lobby       | [`user-leave`](#user-leave)                             | C→S + S→C |
| Lobby       | [`disconnect`](#disconnect)                             | internal  |
| Game        | [`start`](#start)                                       | C→S + S→C |
| Game        | [`game-pause`](#game-pause)                             | C→S + S→C |
| Game        | [`game-unpause`](#game-unpause)                         | C→S + S→C |
| Readiness   | [`player-ready`](#player-ready)                         | C→S + S→C |
| Readiness   | [`player-unready`](#player-unready)                     | C→S + S→C |
| Readiness   | [`media-downloaded`](#media-downloaded)                 | C→S       |
| Readiness   | [`media-download-status`](#media-download-status)       | S→C       |
| Question    | [`question-pick`](#question-pick)                       | C→S       |
| Question    | [`question-data`](#question-data)                       | S→C       |
| Question    | [`question-answer`](#question-answer)                   | C→S + S→C |
| Question    | [`answer-submitted`](#answer-submitted)                 | C→S + S→C |
| Question    | [`answer-result`](#answer-result)                       | C→S + S→C |
| Question    | [`question-finish`](#question-finish)                   | S→C       |
| Question    | [`answer-show-start`](#answer-show-start)               | S→C       |
| Question    | [`answer-show-end`](#answer-show-end)                   | S→C       |
| Question    | [`skip-show-answer`](#skip-show-answer)                 | C→S       |
| Question    | [`question-skip`](#question-skip)                       | C→S + S→C |
| Question    | [`question-unskip`](#question-unskip)                   | C→S + S→C |
| Question    | [`skip-question-force`](#skip-question-force)           | C→S       |
| Secret      | [`secret-question-picked`](#secret-question-picked)     | S→C       |
| Secret      | [`secret-question-transfer`](#secret-question-transfer) | C→S + S→C |
| Stake       | [`stake-question-picked`](#stake-question-picked)       | S→C       |
| Stake       | [`stake-bid-submit`](#stake-bid-submit)                 | C→S + S→C |
| Stake       | [`stake-question-winner`](#stake-question-winner)       | S→C       |
| Final       | [`theme-eliminate`](#theme-eliminate)                   | C→S + S→C |
| Final       | [`final-bid-submit`](#final-bid-submit)                 | C→S + S→C |
| Final       | [`final-phase-complete`](#final-phase-complete)         | S→C       |
| Final       | [`final-question-data`](#final-question-data)           | S→C       |
| Final       | [`final-answer-submit`](#final-answer-submit)           | C→S + S→C |
| Final       | [`final-auto-loss`](#final-auto-loss)                   | S→C       |
| Final       | [`final-submit-end`](#final-submit-end)                 | S→C       |
| Final       | [`final-answer-review`](#final-answer-review)           | C→S + S→C |
| Progression | [`next-round`](#next-round)                             | C→S + S→C |
| Progression | [`game-finished`](#game-finished)                       | S→C       |
| Players     | [`player-role-change`](#player-role-change)             | C→S + S→C |
| Players     | [`player-slot-change`](#player-slot-change)             | C→S + S→C |
| Players     | [`score-changed`](#score-changed)                       | C→S + S→C |
| Players     | [`turn-player-changed`](#turn-player-changed)           | C→S + S→C |
| Players     | [`player-kicked`](#player-kicked)                       | C→S + S→C |
| Players     | [`player-restricted`](#player-restricted)               | C→S + S→C |
| Players     | [`player-banned`](#player-banned)                       | reserved  |
| System      | [`notifications`](#notifications)                       | S→C       |
| System      | [`error`](#error)                                       | S→C       |
| System      | [`chat-message`](#chat-message)                         | C→S + S→C |

---

## Lobby / joining / leaving

### `games`

- Direction: **S→C** lobby broadcast
- Payload: `GameEventDTO`
  - `created` / `changed`: `data` is `GameListItemDTO`
  - `deleted`: `data` is `{ id: string }`

When emitted:

- REST `POST /v1/games`
- REST `PATCH /v1/games/{gameId}`
- REST `DELETE /v1/games/{gameId}`

Notes:

- Empty-game cleanup from `user-leave` / `disconnect` removes Redis game state and lobby indexes. That cleanup currently relies on in-game leave/disconnect events rather than a separate lobby `games:deleted` broadcast.

### `join`

- Direction: **C→S** request, **S→C** broadcast
- C→S payload: `GameJoinInputData` = `{ gameId: string, role: PlayerRole }`
- S→C broadcasts:
  - To the whole game room: `join` with `PlayerDTO`
  - To the joining socket only: `game-data` with `GameJoinOutputData` (full lobby + state snapshot)

Edge cases (server-handled):

- See scenarios: [Join rejected (restrictions / game full / showman slot / final round)](scenarios.md#join-rejected)

### `game-data`

- Direction: **S→C** (to the joining socket)
- Payload: `GameJoinOutputData` = `{ meta, players, gameState, chatMessages }`

Notes:

- Treat this as the authoritative initial snapshot for UI.
- If a socket joins during an active regular question, it also receives the current role-filtered `question-data` event when question text is still active.
- If a socket joins during `SHOWING_ANSWER`, `gameState.answerShowData` contains the answer reveal payload current sockets already received through `question-finish`.

### `user-change`

A profile change publishes `{ userData: { id, username, name, avatar } }` to subscribed game participants, including guest spectators. A missing display name or avatar is `null`. The authenticated profile response retains private account fields. This server notification does not change game state.

### `user-leave`

- Direction: **C→S** request, **S→C** broadcast
- C→S payload: `EmptyInputData` (`{}`)
- S→C payload: `GameLeaveEventPayload` = `{ user: number }`

Edge cases (server-handled):

- See scenarios:
  - [Leave when not in a game](scenarios.md#leave-not-in-game)
  - [Last active player leaves (game cleanup)](scenarios.md#last-player-leaves)
  - [Player leaves while they are the current `answeringPlayer`](scenarios.md#leave-answering-player)
  - [Player leaves while question is in `MEDIA_DOWNLOADING`](scenarios.md#leave-media-downloading)
  - [Bidder leaves during stake bidding](scenarios.md#stake-bidder-leaves)
  - [Player leaves during final bidding without bidding](scenarios.md#final-bidder-leaves)
  - [Player leaves during final answering](scenarios.md#final-leave-answering)

### `disconnect`

- Direction: Socket.IO internal
- Server behavior:
  - Attempts `user-leave` flow first (same cleanup broadcasts as above)
  - Always clears auth/session for that socket

See scenarios: [Player disconnects (no explicit leave)](scenarios.md#disconnect)

---

## Game start / pause

### `start`

- Direction: **C→S** request, **S→C** broadcast
- C→S payload: `EmptyInputData` (`{}`)
- S→C payload: `GameStartEventPayload` = `{ currentRound: GameStateRoundDTO, currentTurnPlayerId: number | null }` (`currentTurnPlayerId` is who picks the first question)

Edge cases (server-handled):

- See scenarios: [Start rejected (not showman / already started)](scenarios.md#start-rejected)

### `game-pause`

- Direction: **C→S** request, **S→C** broadcast
- Payload: `GamePauseBroadcastData` = `{ timer: GameStateTimerDTO | null }`

### `game-unpause`

- Direction: **C→S** request, **S→C** broadcast
- Payload: `GameUnpauseBroadcastData` = `{ timer: GameStateTimerDTO | null }`

---

## Player readiness / media download

### `player-ready`

- Direction: **C→S** request, **S→C** broadcast
- C→S payload: `EmptyInputData` (`{}`)
- S→C payload: `PlayerReadinessBroadcastData` = `{ playerId, isReady, readyPlayers, autoStartTriggered? }`

Edge cases (server-handled):

- See scenarios: [Everyone ready before start (auto-start)](scenarios.md#auto-start)

### `player-unready`

- Direction: **C→S** request, **S→C** broadcast
- C→S payload: `EmptyInputData` (`{}`)
- S→C payload: `PlayerReadinessBroadcastData` = `{ playerId, isReady, readyPlayers, autoStartTriggered? }`

### `media-downloaded`

- Direction: **C→S** request
- Payload: `EmptyInputData`; no application payload is required.
- After authentication/player validation, ACKs outside `MEDIA_DOWNLOADING` are
  successful no-ops without readiness changes or broadcasts, including late ACKs
  after `SHOWING`. During the media phase, repeated ACKs may repeat statuses.
- This reports readiness, not verified file transfer. See the
  [media coordination reference](../media-download-sync.md) for the full contract
  and verification boundaries.

### `media-download-status`

- Direction: **S→C** broadcast
- Payload: `MediaDownloadStatusBroadcastData` = `{ playerId, mediaDownloaded, allPlayersReady, timer: GameStateTimerDTO | null }`
- Only active `PLAYER` / `IN_GAME` participants block completion. Partial status
  has `timer: null` without deleting the active media timer; completion supplies
  the question timer. Media timeout uses `playerId: -1` and forces readiness.

Edge cases (server-handled):

- See scenarios:
  - [All players downloaded media (transition to showing)](scenarios.md#media-all-downloaded)
  - [Media download timeout expires](scenarios.md#media-download-timeout)
  - [Player leaves while question is in `MEDIA_DOWNLOADING`](scenarios.md#leave-media-downloading)

---

## Normal question flow

### `question-pick`

The server accepts only an unplayed question under its matching theme on the current board. An unknown or off-board ID gets `question_not_found` before any transition, including a scripted question or an expired round. A played cell gets `question_already_played`.

- Direction: **C→S** request
- Payload: `{ questionId: number }`

Server broadcasts (depends on question type):

- Normal question:
  - emits `question-data` to each socket (role-based question payload)
  - starts `MEDIA_DOWNLOADING` timer (clients must send `media-downloaded`)
  - no-file questions use immediate client ACKs, not backend auto-skip
  - readiness completes through `media-download-status`, not a second `question-data`
- Secret question:
  - emits `secret-question-picked`
  - later, after `secret-question-transfer`, emits `question-data` to each socket
- Stake question:
  - emits `stake-question-picked`
  - may emit an automatic `stake-bid-submit`
  - if bidding completes automatically, emits `stake-question-winner` and `question-data` (note: in some cases the server **auto-advances** the flow and immediately transitions to the answering phase; clients should be prepared to receive combined broadcasts (e.g. `stake-question-winner` + `question-data` + a `timer`))

Edge cases (server-handled):

- See scenarios:
  - [Question already played (rejected)](scenarios.md#question-already-played)
  - [Secret/stake question with no eligible players (fallback)](scenarios.md#no-eligible-secret-stake-fallback)

### `question-data`

- Direction: **S→C** broadcast (often per-socket)
- Payload: `GameQuestionDataEventPayload` = `{ data: PackageQuestionDTO | SimplePackageQuestionDTO, timer: GameStateTimerDTO }`

Notes:

- Showman receives full question; others receive a simplified question.

### `question-answer`

- Direction: **C→S** request, **S→C** broadcast
- C→S payload: `EmptyInputData` (`{}`)
- S→C payload: `QuestionAnswerEventPayload` = `{ userId: number, timer: GameStateTimerDTO }`

Notes:

- This transitions into `ANSWERING` and sets `answeringPlayer` server-side.

Edge cases (server-handled):

- Server saves the prior `SHOWING` timer as a restore point.

### `answer-submitted`

- Direction: **C→S** request, **S→C** broadcast
- C→S payload: `AnswerSubmittedInputData` = `{ answerText: string | null }`
- S→C payload: `AnswerSubmittedBroadcastData` = `{ answerText: string | null }`

Important:

- Backend currently validates “is answering player” but **does not persist** the submitted text (marked `TODO` server-side). Treat as UI-only / showman-assist.

### `answer-result`

- Direction: **C→S** request, **S→C** broadcast
- C→S payload: `AnswerResultData` = `{ answerType: "correct" | "wrong" | "skip", scoreResult: number }`
- S→C payload: `QuestionAnswerResultEventPayload` = `{ answerResult: GameStateAnsweredPlayerData, timer: GameStateTimerDTO | null }`

Notes:

- The server uses the central phase transition router to map answer results into state transitions (e.g., move to `SHOWING_ANSWER`), and it may return the show timer in the result. Player statistics are updated asynchronously by the server and should not be assumed to be immediately persisted at the time of the broadcast.

Edge cases (server-handled):

- See scenarios:
  - [Wrong answer but others can still answer](scenarios.md#wrong-answer-others-can-answer)
  - [Wrong answer and everyone is exhausted](scenarios.md#wrong-answer-exhausted)
  - [Correct answer (turn advances, question cleared)](scenarios.md#correct-answer)

### `question-finish`

- Direction: **S→C** broadcast
- Payload:
  - `QuestionFinishEventPayload` = `{ answerFiles, answerText, nextTurnPlayerId }`
  - When finishing due to a decisive answer, server may use `QuestionFinishWithAnswerEventPayload` (same fields + `answerResult`).

Notes:

- The show / reveal flow is now explicit: the server may enter a **show-answer** phase (`SHOWING_ANSWER`) and emit `answer-show-start` before `question-finish`/`answer-show-end` depending on the transition. Clients should handle `answer-show-start`/`answer-show-end` consistently and not assume immediate return to `CHOOSING` on a `question-finish`.
- During `SHOWING_ANSWER`, the same reveal payload is stored in `gameState.answerShowData` so late joiners can render the current answer display.

Edge cases (server-handled):

- See scenarios:
  - [Showing timer expires (question was not answered)](scenarios.md#showing-timeout)
  - [All players skipped (question auto-finishes)](scenarios.md#all-skipped)

### `answer-show-start`

- Direction: **S→C** broadcast
- Payload: `EmptyOutputData` (`{}`)
- Description: Signal event sent to all players when the show-answer phase starts. This phase displays the correct answer after a response. No payload - just a transition signal.

### `answer-show-end`

- Direction: **S→C** broadcast
- Payload: `EmptyOutputData` (`{}`)
- Description: Signal event sent to all players when the show-answer phase ends. Game returns to question choosing state. No payload - just a transition signal.

### `skip-show-answer`

- Direction: **C→S** request
- C→S payload: `EmptyInputData` (`{}`)
- Description: Allows the showman to skip the show-answer phase and immediately advance the game. Only the showman may emit this event, and it is only valid when the game is currently in the `SHOWING_ANSWER` state. The server responds with the normal progression broadcasts from the phase transition, such as `answer-show-end`, `next-round`, or `game-finished`.

### `question-skip`

- Direction: **C→S** request, **S→C** broadcast
- C→S payload: `EmptyInputData` (`{}`)
- S→C payload: `QuestionSkipBroadcastData` = `{ playerId: number }`

Notes:

- Concurrent skip/answer actions are serialized by the per-game queue. Each queued action is evaluated against the latest game state and emits its own valid broadcast or transition result.

Edge cases (server-handled):

- See scenarios:
  - [“Give up” skip is treated as wrong answer](scenarios.md#give-up-skip)
  - [All players skipped (question auto-finishes)](scenarios.md#all-skipped)

### `question-unskip`

- Direction: **C→S** request, **S→C** broadcast
- C→S payload: `EmptyInputData` (`{}`)
- S→C payload: `QuestionUnskipBroadcastData` = `{ playerId: number }`

### `skip-question-force`

- Direction: **C→S** request (showman)
- Payload: `EmptyInputData` (`{}`)

Notes:

- Works for normal, stake, and secret questions by finding the active question from the correct state field.
- Marks the question as played and resets to choosing, then emits progression (`question-finish`, `next-round`, `game-finished`) as needed.

---

## Secret question

### `secret-question-picked`

- Direction: **S→C** broadcast
- Payload: `SecretQuestionPickedBroadcastData` = `{ pickerPlayerId, transferType, questionId }`

### `secret-question-transfer`

- Direction: **C→S** request, **S→C** broadcast
- C→S payload: `SecretQuestionTransferInputData` = `{ targetPlayerId: number }`
- S→C payload: `SecretQuestionTransferBroadcastData` = `{ fromPlayerId, toPlayerId, questionId }`

Server behavior:

- The server validates the transfer and, on success, broadcasts the transfer. After broadcasting, it emits `question-data` to each socket (role-based question payload) and provides a timer where applicable. The transfer may also trigger an immediate phase transition (e.g., into `ANSWERING`) via the central transition router; clients should be prepared to receive `question-data` and timing information as part of the same update.

---

## Stake question

### `stake-question-picked`

- Direction: **S→C** broadcast
- Payload: `StakeQuestionPickedBroadcastData` = `{ pickerPlayerId, questionId, maxPrice, biddingOrder, timer }`

### `stake-bid-submit`

- Direction: **C→S** request, **S→C** broadcast
- C→S payload: `StakeBidSubmitInputData` = `{ bidType, bidAmount }`
- S→C payload: `StakeBidSubmitOutputData` = `{ playerId, bidAmount, bidType, isPhaseComplete?, nextBidderId?, timer? }`

Edge cases (server-handled):

- See scenarios: [Bidder leaves during stake bidding](scenarios.md#stake-bidder-leaves)

### `stake-question-winner`

- Direction: **S→C** broadcast
- Payload: `StakeQuestionWinnerEventData` = `{ winnerPlayerId, finalBid }`

When emitted:

- Immediately after bidding completes.
- If bidding completes, server also emits `question-data` with the question and timer.

---

## Final round

### `theme-eliminate`

- Direction: **C→S** request, **S→C** broadcast
- C→S payload: `ThemeEliminateInputData` = `{ themeId: number }`
- S→C payload: `ThemeEliminateOutputData` = `{ themeId, eliminatedBy, nextPlayerId }`

Edge cases (server-handled):

- See scenarios:
  - [Turn player leaves during theme elimination](scenarios.md#final-turn-leaves-elimination)
  - [Theme elimination completes (auto bids / proceed)](scenarios.md#final-elimination-complete)

### `final-bid-submit`

- Direction: **C→S** request, **S→C** broadcast
- C→S payload: `FinalBidSubmitInputData` = `{ bid: number }`
- S→C payload: `FinalBidSubmitOutputData` = `{ playerId, bidAmount, isAutomatic? }`

Edge cases (server-handled):

- See scenarios: [Player leaves during final bidding without bidding](scenarios.md#final-bidder-leaves)

### `final-phase-complete`

- Direction: **S→C** broadcast
- Payload: `FinalPhaseCompleteEventData` = `{ phase: FinalRoundPhase, nextPhase?: FinalRoundPhase, timer?: GameStateTimerDTO }`

### `final-question-data`

- Direction: **S→C** broadcast
- Payload: `FinalQuestionEventData` = `{ questionData }`
- Role-filtered: the showman's `questionData.question` includes `answerText`/`answerHint`; players and spectators receive the question without them.

### `final-answer-submit`

- Direction: **C→S** request, **S→C** broadcast
- C→S payload: `FinalAnswerSubmitInputData` = `{ answerText: string }`
- S→C payload: `FinalAnswerSubmitOutputData` = `{ playerId: number }`

Edge cases (server-handled):

- See scenarios: [Player submits empty final answer](scenarios.md#final-empty-answer)

### `final-auto-loss`

- Direction: **S→C** broadcast
- Payload: `FinalAutoLossEventData` = `{ playerId: number, reason: "empty_answer" | "timeout" }`

See scenarios:

- [Player submits empty final answer](scenarios.md#final-empty-answer)
- [Final round answering timer expires](scenarios.md#final-answering-timeout)
- [Player leaves during final answering](scenarios.md#final-leave-answering)

### `final-submit-end`

- Direction: **S→C** broadcast
- Payload: `FinalSubmitEndEventData` = `{ phase: FinalRoundPhase, nextPhase?: FinalRoundPhase, allReviews?: AnswerReviewData[] }`

Emitted when:

- All players have submitted or have been auto-lost.

### `final-answer-review`

- Direction: **C→S** request (showman), **S→C** broadcast
- C→S payload: `FinalAnswerReviewInputData` = `{ answerId: string, isCorrect: boolean }`
- S→C payload: `FinalAnswerReviewOutputData` = `{ answerId, playerId, isCorrect, scoreChange }`

When all reviews are done and the game ends:

- server emits `question-finish` (final answer text) and then `game-finished`.

---

## Round / game progression

### `next-round`

- Direction: **C→S** request (showman), **S→C** broadcast
- Payload: `GameNextRoundEventPayload` = `{ gameState: GameStateDTO }`

Notes:

- In final round, this is role-filtered: showman sees full themes/questions; others see themes with empty question arrays.

### `game-finished`

- Direction: **S→C** broadcast
- Payload: `true`

---

## Player management

### `player-role-change`

- Direction: **C→S** request, **S→C** broadcast
- C→S payload: `PlayerRoleChangeInputData` = `{ playerId: number | null, newRole: PlayerRole }`
- S→C payload: `PlayerRoleChangeBroadcastData` = `{ playerId, newRole, players }`

### `player-slot-change`

- Direction: **C→S** request, **S→C** broadcast
- C→S payload: `PlayerSlotChangeInputData` = `{ targetSlot: number, playerId?: number }`
- S→C payload: `PlayerSlotChangeBroadcastData` = `{ playerId, newSlot, players }`

### `score-changed`

- Direction: **C→S** request, **S→C** broadcast
- C→S payload: `PlayerScoreChangeInputData` = `{ playerId: number, newScore: number }`
- S→C payload: `PlayerScoreChangeBroadcastData` = `{ playerId, newScore }`

### `turn-player-changed`

- Direction: **C→S** request, **S→C** broadcast
- C→S payload: `TurnPlayerChangeInputData` = `{ newTurnPlayerId: number | null }`
- S→C payload: `TurnPlayerChangeBroadcastData` = `{ newTurnPlayerId: number | null }`

### `player-kicked`

- Direction: **C→S** request, **S→C** broadcast
- Payload: `{ playerId: number }`

Notes:

- See scenarios: [Player is kicked](scenarios.md#player-kicked)

### `player-restricted`

- Direction: **C→S** request, **S→C** broadcast
- C→S payload: `PlayerRestrictionInputData` = `{ playerId, muted, restricted, banned }`
- S→C payload: `PlayerRestrictionBroadcastData` = `{ playerId, muted, restricted, banned }`

Edge cases (server-handled):

- See scenarios: [Player is restricted / banned](scenarios.md#player-restricted-banned)

### `player-banned`

- Direction: **(reserved)**

Notes:

- This event exists in `SocketIOGameEvents`, but it is not emitted by the current backend flow.
- Bans are communicated via `player-restricted` (`banned: true`) + `user-leave`.

---

## System

### `notifications`

- Direction: **S→C** broadcast
- Payload: `NotificationBroadcastData` = `{ type: "game-expiration-warning", data: { gameId, expiresAt } }`

### `error`

- Direction: **S→C** (to the origin socket)
- Payload: `{ message: string }`

### `chat-message`

- Direction: **C→S**, **S→C**
- Client payload: `{ message }`; server payload: `{ uuid, timestamp, user, message }`.
- Leading/trailing whitespace is trimmed before validating the 1–255 character limit. Empty or whitespace-only input produces `error` for the sender and is neither stored nor broadcast. Internal whitespace is preserved.
- Direct-execution event: it bypasses the game mutation queue, but the server still loads game/session context before broadcasting.
