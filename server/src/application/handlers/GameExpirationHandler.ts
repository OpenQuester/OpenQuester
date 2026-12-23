import { inject, singleton } from "tsyringe";

import { DI_TOKENS } from "shared/di/tokens";
import { GAME_NAMESPACE } from "domain/constants/game";
import { REDIS_LOCK_GAME_EXPIRATION } from "domain/constants/redis";
import { RedisExpirationHandler } from "domain/types/redis/RedisExpirationHandler";
import { GameIndexManager } from "infrastructure/database/managers/game/GameIndexManager";
import { RedisService } from "application/services/redis/RedisService";

/**
 * Handles game expiration events from Redis.
 */
@singleton()
export class GameExpirationHandler implements RedisExpirationHandler {
  constructor(
    @inject(DI_TOKENS.GameIndexManager)
    private readonly gameIndexManager: GameIndexManager,
    private readonly redisService: RedisService
  ) {
    //
  }

  public supports(key: string): boolean {
    // Timer, queue and rate keys must never trigger game index cleanup.
    const [namespace, gameId, suffix] = key.split(":", 3);
    return namespace === GAME_NAMESPACE && Boolean(gameId) && suffix === undefined;
  }

  public async handle(key: string): Promise<void> {
    const lockKey = `${REDIS_LOCK_GAME_EXPIRATION}:${key}`;
    const acquired = await this.redisService.setLockKey(lockKey);

    if (!acquired) {
      return; // Another instance acquired the lock
    }

    const [, gameId] = key.split(":");
    await this.gameIndexManager.removeGameFromAllIndexes(gameId);
  }
}
