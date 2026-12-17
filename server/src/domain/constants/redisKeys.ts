import { GAME_EXPIRATION_WARNING_NAMESPACE, GAME_NAMESPACE } from "domain/constants/game";
import { TIMER_NSP } from "domain/constants/timer";
import { SOCKET_SESSION_PREFIX } from "domain/constants/socket";

const LOCK_KEY_PREFIX = "game:action:lock";
const QUEUE_KEY_PREFIX = "game:action:queue";
const PACKAGE_KEY_PREFIX = `${GAME_NAMESPACE}:package`;

export function questionTransitionTimerKey(gameId: string): string {
  return timerKey(gameId, "question-transition");
}

export function gameKey(gameId: string): string {
  return `${GAME_NAMESPACE}:${gameId}`;
}

export function packageKey(gameId: string): string {
  return `${PACKAGE_KEY_PREFIX}:${gameId}`;
}

export function lockKey(gameId: string): string {
  return `${LOCK_KEY_PREFIX}:${gameId}`;
}

export function queueKey(gameId: string): string {
  return `${QUEUE_KEY_PREFIX}:${gameId}`;
}

export function queueBytesKey(queue: string): string {
  return `${queue}:bytes`;
}

export function actionRateKey(userId: number): string {
  return `game:action:rate:${userId}`;
}

export function expirationWarningKey(gameId: string): string {
  return `${GAME_EXPIRATION_WARNING_NAMESPACE}:${gameId}`;
}

export function timerKey(gameId: string, timerAdditional?: string): string {
  return timerAdditional ? `${TIMER_NSP}:${timerAdditional}:${gameId}` : `${TIMER_NSP}:${gameId}`;
}

export function sessionKey(socketId: string): string {
  return `${SOCKET_SESSION_PREFIX}:${socketId}`;
}
