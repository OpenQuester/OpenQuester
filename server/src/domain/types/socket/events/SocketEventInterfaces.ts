import { QuestionTransitionDTO } from "domain/types/dto/game/state/QuestionTransitionDTO";
/**
 * Dedicated interfaces for socket event input/output data
 * Provides strict typing without indexed access patterns
 */

import { NotificationType } from "domain/enums/NotificationType";
import { ChatSystemEntry } from "domain/types/dto/game/chat/ChatSystemEntry";
import { ChatMessageGamePayloadDTO } from "domain/types/dto/game/chat/ChatMessageEventPayloadDTO";
import { PlayerDTO } from "domain/types/dto/game/player/PlayerDTO";
import { GameStateDTO } from "domain/types/dto/game/state/GameStateDTO";
import { GameStateRoundDTO } from "domain/types/dto/game/state/GameStateRoundDTO";
import { GameStateTimerDTO } from "domain/types/dto/game/state/GameStateTimerDTO";
import { PlayerRole } from "domain/types/game/PlayerRole";
import { GameJoinMeta } from "domain/types/socket/events/game/GameJoinMeta";

/**
 * Input data interfaces for socket events
 */
export interface GameJoinInputData {
  gameId: string;
  role: PlayerRole;
  /**
   * Target slot for player role.
   * If null, first available slot will be assigned.
   * Only applicable when role is PLAYER.
   */
  targetSlot: number | null;
  password?: string | null;
}

export interface QuestionPickInputData {
  questionId: number;
}

export interface AnswerSubmittedInputData {
  answerText: string | null;
  choiceOrder?: number;
}

/**
 * Player management input data interfaces
 */
export interface PlayerRoleChangeInputData {
  playerId: number | null;
  newRole: PlayerRole;
}

export interface PlayerRestrictionInputData {
  playerId: number;
  muted: boolean;
  restricted: boolean;
  banned: boolean;
}

export interface PlayerKickInputData {
  playerId: number;
}

export interface PlayerScoreChangeInputData {
  playerId: number;
  newScore: number;
}

export interface TurnPlayerChangeInputData {
  newTurnPlayerId: number | null;
}

export interface PlayerSlotChangeInputData {
  targetSlot: number;
  playerId?: number;
}

// Empty interfaces for events without input data

// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export interface EmptyInputData {
  //
}

// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export interface EmptyOutputData {
  //
}

/**
 * Output/broadcast data interfaces for socket events
 */
export interface GameJoinOutputData {
  meta: GameJoinMeta;
  players: PlayerDTO[];
  gameState: GameStateDTO;
  chatMessages: ChatMessageGamePayloadDTO[];
}

export interface GameLeaveBroadcastData {
  user: number;
}

export interface GameStartBroadcastData {
  currentRound: GameStateRoundDTO;
  /** Player who picks the first question */
  currentTurnPlayerId: number | null;
  /** When the first round started (epoch ms), for the round time limit */
  roundStartedAt?: number | null;
}

export interface GamePauseBroadcastData {
  questionTransition?: QuestionTransitionDTO | null;
  timer: GameStateTimerDTO | null;
}

export interface GameUnpauseBroadcastData {
  questionTransition?: QuestionTransitionDTO | null;
  timer: GameStateTimerDTO | null;
}

export interface AnswerSubmittedBroadcastData {
  answerText: string | null;
  choiceOrder?: number | null;
}

export interface QuestionSkipBroadcastData {
  playerId: number;
}

export interface QuestionUnskipBroadcastData {
  playerId: number;
}

export interface PlayerReadinessBroadcastData {
  playerId: number;
  isReady: boolean;
  readyPlayers: number[];
  autoStartTriggered?: boolean;
}

export interface ChatMessageBroadcastData {
  uuid: string;
  timestamp: Date;
  user: number;
  message: string;
  /** Set on lines the server wrote itself (showman action log) */
  system?: ChatSystemEntry;
}

/** Display fields shared with other game participants, including guests. */
export interface PublicProfileDTO {
  id: number;
  username: string;
  name: string | null;
  avatar: string | null;
}

export interface UserChangeBroadcastData {
  userData: PublicProfileDTO;
}

export interface GameExpirationWarningNotificationData {
  gameId: string;
  expiresAt: Date;
}

export interface NotificationBroadcastData<TData = GameExpirationWarningNotificationData> {
  type: NotificationType;
  data: TData;
}

/**
 * Player management broadcast data interfaces
 */
export interface PlayerRoleChangeBroadcastData {
  playerId: number;
  newRole: PlayerRole;
  /**
   * Include all players for cases if player role changed to player
   * so we can see slot and other info
   */
  players: PlayerDTO[];
}

export interface PlayerRestrictionBroadcastData {
  playerId: number;
  muted: boolean;
  restricted: boolean;
  banned: boolean;
}

export interface PlayerKickBroadcastData {
  playerId: number;
}

/** Sent to everyone in a game an admin or moderator closed. */
export interface GameClosedBroadcastData {
  gameId: string;
  reason: "moderator";
}

export interface PlayerScoreChangeBroadcastData {
  playerId: number;
  newScore: number;
}

export interface TurnPlayerChangeBroadcastData {
  newTurnPlayerId: number | null;
}

export interface PlayerSlotChangeBroadcastData {
  playerId: number;
  newSlot: number;
  /** Include all players to synchronize data */
  players: PlayerDTO[];
}
