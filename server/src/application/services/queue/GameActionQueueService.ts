import { singleton } from "tsyringe";

import { QUEUE_ACTION_AND_TRY_LOCK_SCRIPT } from "domain/lua/actionLuaScripts";
import { ACTION_QUEUE_LIMITS, SYSTEM_SOCKET_ID } from "domain/constants/game";
import {
  actionRateKey,
  gameKey,
  lockKey,
  queueBytesKey,
  queueKey
} from "domain/constants/redisKeys";
import { ClientResponse } from "domain/enums/ClientResponse";
import { GameActionType } from "domain/enums/GameActionType";
import { HttpStatus } from "domain/enums/HttpStatus";
import { ClientError } from "domain/errors/ClientError";
import { GameAction, SerializedGameAction } from "domain/types/action/GameAction";
import { RedisService } from "application/services/redis/RedisService";
import { ValueUtils } from "domain/utils/ValueUtils";

// Only reject commands with a fixed role requirement. The executor still
// checks permissions and state after all earlier commands have completed.
const showmanOnly: Partial<Record<GameActionType, ClientResponse>> = {
  [GameActionType.START]: ClientResponse.ONLY_SHOWMAN_CAN_START,
  [GameActionType.PAUSE]: ClientResponse.ONLY_SHOWMAN_CAN_PAUSE,
  [GameActionType.UNPAUSE]: ClientResponse.ONLY_SHOWMAN_CAN_UNPAUSE,
  [GameActionType.NEXT_ROUND]: ClientResponse.ONLY_SHOWMAN_NEXT_ROUND,
  [GameActionType.PLAYER_KICK]: ClientResponse.ONLY_SHOWMAN_CAN_MANAGE_PLAYERS,
  [GameActionType.PLAYER_RESTRICTION]: ClientResponse.ONLY_SHOWMAN_CAN_MANAGE_PLAYERS,
  [GameActionType.PLAYER_SCORE_CHANGE]: ClientResponse.ONLY_SHOWMAN_CAN_MANAGE_PLAYERS,
  [GameActionType.TURN_PLAYER_CHANGE]: ClientResponse.ONLY_SHOWMAN_CAN_MANAGE_PLAYERS,
  [GameActionType.GAME_SETTINGS_CHANGE]: ClientResponse.ONLY_SHOWMAN_CAN_MANAGE_PLAYERS,
  [GameActionType.GAME_JOIN_MODE_CHANGE]: ClientResponse.ONLY_SHOWMAN_CAN_MANAGE_PLAYERS,
  [GameActionType.QUESTION_REMOVE_RESTORE]: ClientResponse.ONLY_SHOWMAN_CAN_MANAGE_PLAYERS,
  [GameActionType.LAST_ANSWER_RULING_REVERT]: ClientResponse.ONLY_SHOWMAN_CAN_MANAGE_PLAYERS,
  [GameActionType.BUZZER_OPEN]: ClientResponse.ONLY_SHOWMAN_CAN_MANAGE_PLAYERS
};

interface QueueActionProcessorStartResult {
  drainOnly?: boolean;
  shouldProcessQueue: boolean;
  lockToken: string;
}

/** Bounded per-game FIFO shared by all server instances. */
@singleton()
export class GameActionQueueService {
  private readonly DEFAULT_LOCK_TTL = 20;

  constructor(private readonly redisService: RedisService) {
    //
  }

  public async queueActionAndTryStartProcessor(
    action: GameAction
  ): Promise<QueueActionProcessorStartResult> {
    const limits = ACTION_QUEUE_LIMITS;
    const serverWork =
      action.socketId === SYSTEM_SOCKET_ID ||
      action.type === GameActionType.DISCONNECT ||
      (action.type === GameActionType.LEAVE && !action.userData);
    const roleError = serverWork ? undefined : showmanOnly[action.type];
    const key = queueKey(action.gameId);
    const token = ValueUtils.generateUUID();
    const [status, owner] = (await this.redisService.eval(
      QUEUE_ACTION_AND_TRY_LOCK_SCRIPT,
      5,
      key,
      lockKey(action.gameId),
      queueBytesKey(key),
      actionRateKey(action.playerId),
      gameKey(action.gameId),
      this.serializeAction(action),
      token,
      this.DEFAULT_LOCK_TTL,
      limits.ttlSeconds,
      serverWork ? limits.count + limits.reservedCount : limits.count,
      serverWork ? limits.bytes + limits.reservedBytes : limits.bytes,
      serverWork ? 0 : limits.perSecond,
      roleError ? String(action.playerId) : ""
    )) as [number, string];

    if (status === -3) {
      throw new ClientError(ClientResponse.GAME_NOT_FOUND, HttpStatus.NOT_FOUND);
    }
    if (status === -2) {
      throw new ClientError(roleError ?? ClientResponse.ACCESS_DENIED);
    }
    if (status === -1) {
      if (owner === token) {
        return { drainOnly: true, shouldProcessQueue: true, lockToken: token };
      }
      throw new ClientError(ClientResponse.TOO_MANY_REQUESTS, HttpStatus.TOO_MANY_REQUESTS);
    }
    return { shouldProcessQueue: status === 1, lockToken: owner };
  }

  public async peekAction(gameId: string): Promise<GameAction | null> {
    const serialized = await this.redisService.lindex(queueKey(gameId), 0);

    if (!serialized) {
      return null;
    }

    return this._deserializeAction(serialized);
  }

  /**
   * Get queue length for a game
   */
  public async getQueueLength(gameId: string): Promise<number> {
    return this.redisService.llen(queueKey(gameId));
  }

  public serializeAction(action: GameAction): string {
    const serialized: SerializedGameAction = {
      ...action,
      timestamp: action.timestamp.toISOString(),
      payload: JSON.stringify(action.payload)
    };

    return JSON.stringify(serialized);
  }

  private _deserializeAction(serialized: string): GameAction {
    const parsed: SerializedGameAction = JSON.parse(serialized);
    return {
      ...parsed,
      timestamp: new Date(parsed.timestamp),
      payload: JSON.parse(parsed.payload)
    };
  }
}
