export enum SocketIOEvents {
  ERROR = "error",
  DISCONNECT = "disconnect",
  CONNECTION = "connection",
  AUTH_CHALLENGE = "auth-challenge",
  GAMES = "games",
  CHAT_MESSAGE = "chat-message",
  NOTIFICATIONS = "notifications"
}

export enum SocketIOUserEvents {
  USER_CHANGE = "user-change"
}

export enum SocketIOGameEvents {
  JOIN = "join",
  START = "start",
  LEAVE = "user-leave",
  GAME_DATA = "game-data",
  QUESTION_PICK = "question-pick",
  QUESTION_ANSWER = "question-answer",
  BUZZER_FALSE_START = "buzzer-false-start",
  BUZZER_OPEN = "buzzer-open",
  QUESTION_DATA = "question-data",
  QUESTION_SCRIPT_STATE = "question-script-state",
  QUESTION_FINISH = "question-finish",
  ANSWER_SUBMITTED = "answer-submitted",
  ANSWER_RESULT = "answer-result",
  ANSWER_SHOW_START = "answer-show-start",
  ANSWER_SHOW_END = "answer-show-end",
  SKIP_SHOW_ANSWER = "skip-show-answer",
  NEXT_ROUND = "next-round",
  GAME_FINISHED = "game-finished",
  GAME_CLOSED = "game-closed",
  SKIP_QUESTION_FORCE = "skip-question-force",
  QUESTION_SKIP = "question-skip",
  QUESTION_UNSKIP = "question-unskip",
  GAME_PAUSE = "game-pause",
  GAME_UNPAUSE = "game-unpause",
  PLAYER_READY = "player-ready",
  PLAYER_UNREADY = "player-unready",

  // Player Management Events
  PLAYER_ROLE_CHANGE = "player-role-change",
  PLAYER_RESTRICTED = "player-restricted",
  PLAYER_BANNED = "player-banned",
  PLAYER_KICKED = "player-kicked",
  SCORE_CHANGED = "score-changed",
  TURN_PLAYER_CHANGED = "turn-player-changed",
  PLAYER_SLOT_CHANGE = "player-slot-change",

  // Final Round Events
  THEME_ELIMINATE = "theme-eliminate",
  FINAL_BID_SUBMIT = "final-bid-submit",
  FINAL_ANSWER_SUBMIT = "final-answer-submit",
  FINAL_ANSWER_REVIEW = "final-answer-review",
  FINAL_PHASE_COMPLETE = "final-phase-complete",
  FINAL_QUESTION_DATA = "final-question-data",
  FINAL_SUBMIT_END = "final-submit-end",
  FINAL_AUTO_LOSS = "final-auto-loss",

  // Secret Question Events
  SECRET_QUESTION_PICKED = "secret-question-picked",
  SECRET_QUESTION_TRANSFER = "secret-question-transfer",
  SECRET_QUESTION_PRICE = "secret-question-price",
  SECRET_QUESTION_AWARDED = "secret-question-awarded",

  // "Everyone answers" questions
  ALL_PLAY_START = "all-play-start",

  // Showman tools
  QUESTION_REMOVE_RESTORE = "question-remove-restore",
  ANSWER_RESULT_UNDO = "answer-result-undo",
  GAME_JOIN_MODE_CHANGE = "game-join-mode-change",
  GAME_SETTINGS_CHANGE = "game-settings-change",
  ALL_PLAY_STAKE = "all-play-stake",
  ALL_PLAY_ANSWER = "all-play-answer",
  ALL_PLAY_REVIEWING = "all-play-reviewing",
  ALL_PLAY_REVIEW = "all-play-review",

  // Stake Question Events
  STAKE_QUESTION_PICKED = "stake-question-picked",
  STAKE_BID_SUBMIT = "stake-bid-submit",
  STAKE_QUESTION_WINNER = "stake-question-winner",

  // Media Download Events
  MEDIA_DOWNLOADED = "media-downloaded",
  MEDIA_DOWNLOAD_STATUS = "media-download-status"
}
