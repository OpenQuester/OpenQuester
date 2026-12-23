/**
 * Represents API responses to the client (Responses with 4xx code)
 */
export enum ClientResponse {
  // User
  SOCKET_USER_NOT_AUTHENTICATED = "socket_user_not_authenticated",
  USER_NOT_FOUND = "user_not_found",
  USER_ALREADY_EXISTS = "user_already_exists",
  NO_USER_DATA = "no_user_data",
  BAD_DATE_FORMAT = "bad_date_format",

  // Auth
  INVALID_SESSION = "invalid_session",
  ACCESS_DENIED = "access_denied",
  NO_PERMISSION = "no_permission",
  INSUFFICIENT_PERMISSIONS = "insufficient_permissions",
  LOGOUT_SUCCESS = "logout_success",
  OAUTH_PROVIDER_NOT_SUPPORTED = "oauth_provider_not_supported",
  SESSION_SAVING_ERROR = "session_saving_error",
  SOCKET_LOGGED_IN = "socket_logged_in",
  DISCORD_ACTIVITY_DISABLED = "discord_activity_disabled",
  DISCORD_CODE_EXCHANGE_FAILED = "discord_code_exchange_failed",
  DISCORD_ACTIVITY_GAME_BUSY = "discord_activity_game_busy",
  DISCORD_ACTIVITY_SESSION_REQUIRED = "discord_activity_session_required",
  DISCORD_ACTIVITY_NOT_IN_CALL = "discord_activity_not_in_call",
  DISCORD_TOKEN_REJECTED = "discord_token_rejected",

  // Validation
  VALIDATION_ERROR = "validation_error",
  TOO_MANY_REQUESTS = "too_many_requests",
  BAD_USER_ID = "bad_user_id",
  BAD_ID_PROVIDED = "bad_id_provided",
  NO_AVATAR = "no_avatar",
  CANNOT_PARSE_USER_DATA = "cannot_parse_user_data",
  INVALID_INPUT = "invalid_input",

  // Package
  PACKAGE_AUTHOR_NOT_FOUND = "package_author_not_found",
  PACKAGE_CONTENT_STEP_LIMIT = "package_content_step_limit",
  PACKAGE_CONTENT_FILE_LIMIT = "package_content_file_limit",
  PACKAGE_MEDIA_FILE_LIMIT = "package_media_file_limit",
  PACKAGE_STRUCTURE_LIMIT = "package_structure_limit",
  PACKAGE_NOT_FOUND = "package_not_found",
  PACKAGE_CORRUPTED = "package_corrupted",
  ORDER_DUPLICATED = "order_duplicated",
  CANNOT_UPLOAD_PACKAGE_AS_GUEST = "cannot_upload_package_as_guest",
  PACKAGE_SEARCH_ROUNDS_MIN_MORE_MAX = "package_search_rounds_min_more_max",
  PACKAGE_SEARCH_QUESTIONS_MIN_MORE_MAX = "package_search_questions_min_more_max",

  // File
  DELETE_FROM_PACKAGE = "delete_from_package",

  // Game
  NO_GAME_DATA = "no_game_data",
  BAD_GAME_CREATION = "bad_game_creation",
  GAME_NOT_FOUND = "game_not_found",
  GAME_DATA_IS_CORRUPTED = "game_data_corrupted",
  GAME_JOIN_PASSWORD_INVALID = "game_join_password_invalid",
  ALREADY_IN_GAME = "already_in_game",
  NOT_IN_GAME = "not_in_game",
  GAME_IS_FULL = "game_is_full",
  GAME_FINISHED = "game_finished",
  SHOWMAN_IS_TAKEN = "showman_is_taken",
  YOU_ARE_BANNED = "you_are_banned",
  YOU_ARE_RESTRICTED = "you_are_restricted",
  YOU_ARE_MUTED = "you_are_muted",
  ONLY_SHOWMAN_CAN_START = "only_showman_can_start",
  GAME_ALREADY_STARTED = "game_already_started",
  GAME_STARTED_CANNOT_CHANGE_PACKAGE = "game_started_cannot_change_package",
  GAME_PASSWORD_NOT_ALLOWED_FOR_PUBLIC_GAME = "game_password_not_allowed_for_public_game",
  GAME_PASSWORD_CANNOT_BE_REMOVED_FOR_PRIVATE_GAME = "game_password_cannot_be_removed_for_private_game",
  CANNOT_SET_MAX_PLAYERS_BELOW_CURRENT = "cannot_set_max_players_below_current",
  GAME_NOT_STARTED = "game_not_started",
  ROUND_GAME_REQUIRED = "round_game_required",
  ROUND_GAME_STATE_REQUIRED = "round_game_state_required",
  ROUND_CURRENT_ROUND_REQUIRED = "round_current_round_required",
  ROUND_NOT_STARTED = "round_not_started",
  ONLY_HOST_CAN_DELETE = "only_host_can_delete",
  YOU_CANNOT_PICK_QUESTION = "you_cannot_pick_question",
  YOU_CANNOT_ANSWER_QUESTION = "you_cannot_answer_question",
  /** Player joined mid-question and is not eligible to answer */
  YOU_CANNOT_ANSWER_RIGHT_AFTER_BECOMING_PLAYER = "you_cannot_answer_right_after_becoming_player",
  /** Player joined mid-question and is not eligible to participate */
  YOU_CANNOT_PARTICIPATE_IN_CURRENT_QUESTION = "you_cannot_participate_in_current_question",
  TARGET_PLAYER_CANNOT_PARTICIPATE_IN_CURRENT_QUESTION = "target_player_cannot_participate_in_current_question",
  QUESTION_NOT_FOUND = "question_not_found",
  QUESTION_ALREADY_PICKED = "question_already_picked",
  QUESTION_ALREADY_PLAYED = "question_already_played",
  QUESTION_NOT_PICKED = "question_not_picked",
  SOMEONE_ALREADY_ANSWERING = "someone_already_answering",
  /** Player pressed too early and is still locked out */
  BUZZER_LOCKED = "buzzer_locked",
  GAME_JOIN_CLOSED = "game_join_closed",
  GAME_JOIN_SPECTATORS_ONLY = "game_join_spectators_only",
  NOTHING_TO_UNDO = "nothing_to_undo",
  QUESTION_REMOVE_ONLY_WHILE_CHOOSING = "question_remove_only_while_choosing",
  ALL_PLAY_ALREADY_SUBMITTED = "all_play_already_submitted",
  ALL_PLAY_ALREADY_REVIEWED = "all_play_already_reviewed",
  ALL_PLAY_INVALID_STAKE = "all_play_invalid_stake",
  ALL_PLAY_NOT_PARTICIPANT = "all_play_not_participant",
  ALL_PLAY_NO_BUZZER = "all_play_no_buzzer",
  CANNOT_PICK_SECRET_QUESTION_PRICE = "cannot_pick_secret_question_price",
  INVALID_SECRET_QUESTION_PRICE = "invalid_secret_question_price",
  ALREADY_ANSWERED = "already_answered",
  GAME_IS_PAUSED = "game_is_paused",
  PLAYER_NOT_FOUND = "player_not_found",
  CANNOT_SUBMIT_ANSWER = "cannot_submit_answer",
  ONLY_SHOWMAN_SEND_ANSWER_RESULT = "only_showman_send_answer_result",
  ONLY_SHOWMAN_NEXT_ROUND = "only_showman_next_round",
  ONLY_SHOWMAN_SKIP_QUESTION_FORCE = "only_showman_skip_question_force",
  ONLY_SHOWMAN_SKIP_SHOW_ANSWER = "only_showman_skip_show_answer",
  ONLY_SHOWMAN_CAN_PAUSE = "only_showman_can_pause",
  ONLY_SHOWMAN_CAN_UNPAUSE = "only_showman_can_unpause",
  ONLY_PLAYERS_CAN_SKIP = "only_players_can_skip",
  CANNOT_SKIP_WHILE_ANSWERING = "cannot_skip_while_answering",
  CANNOT_SKIP_WHILE_NOT_ANSWERING = "cannot_skip_while_not_answering",
  CANNOT_CHANGE_ROLE_WHILE_ANSWERING = "cannot_change_role_while_answering",
  CANNOT_CHANGE_ROLE_DURING_FINAL = "cannot_change_role_during_final",
  ALREADY_ANSWERED_QUESTION = "already_answered_question",
  PLAYER_NOT_SKIPPED = "player_not_skipped",
  ONLY_PLAYERS_CAN_SET_READY = "only_players_can_set_ready",
  SPECTATORS_CANNOT_CHAT_WHILE_ANSWERING = "spectators_cannot_chat_while_answering",
  FAILED_TO_TRANSITION = "failed_to_transition",

  // Player Management
  ONLY_SHOWMAN_CAN_MANAGE_PLAYERS = "only_showman_can_manage_players",
  INVALID_ROLE_CHANGE = "invalid_role_change",
  SHOWMAN_SLOT_TAKEN = "showman_slot_taken",
  INVALID_SLOT_NUMBER = "invalid_slot_number",
  SLOT_ALREADY_OCCUPIED = "slot_already_occupied",
  CANNOT_CHANGE_TO_SAME_SLOT = "cannot_change_to_same_slot",
  ONLY_PLAYERS_CAN_CHANGE_SLOTS = "only_players_can_change_slots",

  // Final Round
  INVALID_ROUND_TYPE = "invalid_round_type",
  INVALID_QUESTION_STATE = "invalid_question_state",
  THEME_NOT_FOUND = "theme_not_found",
  THEME_ALREADY_ELIMINATED = "theme_already_eliminated",
  CANNOT_ELIMINATE_LAST_THEME = "cannot_eliminate_last_theme",
  NOT_YOUR_TURN = "not_your_turn",
  PLAYER_ALREADY_PASSED = "player_already_passed",
  ANSWER_NOT_FOUND = "answer_not_found",
  FINAL_BID_ALREADY_SUBMITTED = "final_bid_already_submitted",
  FINAL_ROUND_NOT_INITIALIZED = "final_round_not_initialized",
  CANNOT_JOIN_FINAL_ROUND_AS_PLAYER = "cannot_join_final_round_as_player",

  // Secret Question
  GAME_NOT_IN_SECRET_TRANSFER_PHASE = "game_not_in_secret_transfer_phase",
  SECRET_QUESTION_DATA_NOT_FOUND = "secret_question_data_not_found",
  CANNOT_TRANSFER_SECRET_QUESTION = "cannot_transfer_secret_question",
  INVALID_TRANSFER_TARGET = "invalid_transfer_target",
  CANNOT_TRANSFER_TO_SELF = "cannot_transfer_to_self",

  // Moderation
  CANNOT_MODERATE_STAFF = "cannot_moderate_staff",
  CANNOT_MODERATE_SELF = "cannot_moderate_self",

  // Storage limits
  STORAGE_FILE_TOO_LARGE = "storage_file_too_large",
  STORAGE_PACKAGE_TOO_LARGE = "storage_package_too_large",
  STORAGE_QUOTA_EXCEEDED = "storage_quota_exceeded",
  STORAGE_FULL = "storage_full",
  STORAGE_SIGN_IN_TO_UPLOAD = "storage_sign_in_to_upload",
  STORAGE_SIGN_IN_TO_READ = "storage_sign_in_to_read",
  STORAGE_FILE_NOT_FOUND = "storage_file_not_found",

  // Package upload state
  PACKAGE_UPLOAD_UNFINISHED = "package_upload_unfinished",
  PACKAGE_UPLOAD_CHECK_BUSY = "package_upload_check_busy",
  PACKAGE_UPLOAD_CHECK_UNAVAILABLE = "package_upload_check_unavailable",

  // Question reports
  QUESTION_REPORT_ALREADY_SENT = "question_report_already_sent",
  QUESTION_REPORT_NOT_FOUND = "question_report_not_found",

  // Other
  DELETE_REQUEST_SENT = "delete_request_sent"
}
