import { singleton } from "tsyringe";

import {
  SOCKET_GAME_AUTH_TTL,
  SOCKET_SESSION_PREFIX,
  SOCKET_USER_MUTE_PREFIX,
  SOCKET_USER_PREFIX
} from "domain/constants/socket";
import { SocketRedisUserUpdateDTO } from "domain/types/dto/user/SocketRedisUserUpdateDTO";
import { asUserId } from "domain/types/ids";
import { SocketRedisUserData } from "domain/types/user/SocketRedisUserData";
import { ValueUtils } from "domain/utils/ValueUtils";
import { RedisRepository } from "infrastructure/database/repositories/RedisRepository";
import { type SingleInstanceSocketSessionCleanupResult } from "domain/types/recovery/SingleInstanceRestartRecoveryResult";

/**
 * Repository for socket user session data (stored in Redis).
 *
 * Key structure:
 * - socket:session:{socketId} -> HASH { id: userId, gameId: string | null, mutedUntil: string | null }
 * - socket:user:{userId} -> STRING socketId
 * - socket:user:mute:{userId} -> STRING 1, expires when a global mute expires
 *
 * All lookups are O(1) without SCAN in business logic.
 */
@singleton()
export class SocketUserDataRepository {
  constructor(private readonly redisRepository: RedisRepository) {
    //
  }

  private getSessionKey(socketId: string): string {
    return `${SOCKET_SESSION_PREFIX}:${socketId}`;
  }

  private getUserKey(userId: number): string {
    return `${SOCKET_USER_PREFIX}:${userId}`;
  }

  private getUserMuteKey(userId: number): string {
    return `${SOCKET_USER_MUTE_PREFIX}:${userId}`;
  }

  private serializeMutedUntil(mutedUntil: string | Date | null | undefined): string {
    if (!mutedUntil) {
      return "null";
    }

    return mutedUntil instanceof Date ? mutedUntil.toISOString() : mutedUntil;
  }

  private parseMutedUntil(value: string | null | undefined): string | null {
    return !value || value === "null" ? null : value;
  }

  /**
   * Get socket session data by socketId (O(1)).
   */
  public async getSocketData(socketId: string): Promise<SocketRedisUserData | null> {
    try {
      const data = await this.redisRepository.hgetall(this.getSessionKey(socketId));

      if (!data || ValueUtils.isEmpty(data)) {
        return null;
      }

      return {
        id: asUserId(parseInt(data.id, 10)),
        sessionVersion: Number(data.sessionVersion ?? 0),
        gameId: data.gameId === "null" || !data.gameId ? null : data.gameId,
        mutedUntil: this.parseMutedUntil(data.mutedUntil)
      };
    } catch {
      return null;
    }
  }

  /**
   * Batch get socket session data by socketIds using a pipeline.
   */
  public async getSocketDataBatch(
    socketIds: string[]
  ): Promise<Map<string, SocketRedisUserData | null>> {
    if (socketIds.length === 0) {
      return new Map();
    }

    const pipeline = this.redisRepository.pipeline();
    const keys = socketIds.map((socketId) => this.getSessionKey(socketId));

    for (const key of keys) {
      pipeline.hgetall(key);
    }

    const results = await pipeline.exec();
    const resultMap = new Map<string, SocketRedisUserData | null>();

    if (!results) {
      return resultMap;
    }

    for (let i = 0; i < results.length; i += 1) {
      const entry = results[i];
      const socketId = socketIds[i];

      if (!entry || !socketId) {
        continue;
      }

      const [err, data] = entry;

      if (err || !data || typeof data !== "object") {
        resultMap.set(socketId, null);
        continue;
      }

      const record = data as Record<string, string>;

      if (ValueUtils.isEmpty(record)) {
        resultMap.set(socketId, null);
        continue;
      }

      resultMap.set(socketId, {
        id: asUserId(parseInt(record.id, 10)),
        sessionVersion: Number(record.sessionVersion ?? 0),
        gameId: record.gameId === "null" || !record.gameId ? null : record.gameId,
        mutedUntil: this.parseMutedUntil(record.mutedUntil)
      });
    }

    return resultMap;
  }

  /**
   * Only bind when neither key was claimed by a concurrent authentication.
   */
  public async set(
    socketId: string,
    data: {
      userId: number;
      sessionVersion?: number;
      language: string;
      mutedUntil?: string | Date | null;
    }
  ): Promise<boolean> {
    const bound = await this.redisRepository.eval(
      `if redis.call('EXISTS', KEYS[1], KEYS[2]) > 0 then return 0 end
       redis.call('HSET', KEYS[1], 'id', ARGV[1], 'sessionVersion', ARGV[2], 'gameId', 'null', 'mutedUntil', ARGV[3])
       redis.call('EXPIRE', KEYS[1], ARGV[5])
       redis.call('SET', KEYS[2], ARGV[4], 'EX', ARGV[5])
       return 1`,
      2,
      this.getSessionKey(socketId),
      this.getUserKey(data.userId),
      data.userId,
      data.sessionVersion ?? 0,
      this.serializeMutedUntil(data.mutedUntil),
      socketId,
      SOCKET_GAME_AUTH_TTL
    );
    return bound === 1;
  }

  /**
   * Update socket session (gameId/id) with TTL refresh.
   */
  public async update(socketId: string, data: SocketRedisUserUpdateDTO) {
    const updateData: Record<string, string> = {};

    if (data.id !== undefined) {
      updateData.id = data.id;
    }
    if (data.gameId !== undefined) {
      updateData.gameId = data.gameId;
    }
    if (data.mutedUntil !== undefined) {
      updateData.mutedUntil = this.serializeMutedUntil(data.mutedUntil);
    }
    if (Object.keys(updateData).length === 0) {
      return;
    }

    // Room changes and late disconnects can outlive the authenticated binding.
    await this.redisRepository.eval(
      `local id = redis.call('HGET', KEYS[1], 'id')
       if not id or (ARGV[1] ~= '' and id ~= ARGV[1]) then return 0 end
       local reverse = ARGV[2] .. id
       if redis.call('GET', reverse) ~= ARGV[3] then return 0 end
       redis.call('HSET', KEYS[1], unpack(ARGV, 5))
       redis.call('EXPIRE', KEYS[1], ARGV[4])
       return redis.call('EXPIRE', reverse, ARGV[4])`,
      1,
      this.getSessionKey(socketId),
      data.id ?? "",
      `${SOCKET_USER_PREFIX}:`,
      socketId,
      SOCKET_GAME_AUTH_TTL,
      ...Object.entries(updateData).flat()
    );
  }

  /** A delayed kick must not detach the account from a different game. */
  public async clearGameForUser(userId: number, gameId: string): Promise<string | null> {
    const socketId = await this.redisRepository.eval(
      `local socket = redis.call('GET', KEYS[1])
       if not socket then return 0 end
       local session = ARGV[3] .. socket
       if redis.call('HGET', session, 'id') ~= ARGV[1] or
          redis.call('HGET', session, 'gameId') ~= ARGV[2] then return 0 end
       redis.call('HSET', session, 'gameId', 'null')
       return socket`,
      1,
      this.getUserKey(userId),
      userId,
      gameId,
      `${SOCKET_SESSION_PREFIX}:`
    );
    return typeof socketId === "string" ? socketId : null;
  }

  /**
   * Remove socket session and reverse lookup atomically.
   */
  public async revoke(
    userId: number,
    expectedSocketId?: string
  ): Promise<{ socketId: string; gameId: string | null } | null> {
    const result = (await this.redisRepository.eval(
      `local socket = redis.call('GET', KEYS[1])
       if not socket or (ARGV[2] ~= '' and socket ~= ARGV[2]) then return nil end
       local key = ARGV[3] .. socket
       redis.call('DEL', KEYS[1])
       if redis.call('HGET', key, 'id') ~= ARGV[1] then return nil end
       local game = redis.call('HGET', key, 'gameId') or 'null'
       redis.call('DEL', key)
       return {socket, game}`,
      1,
      this.getUserKey(userId),
      userId,
      expectedSocketId ?? "",
      `${SOCKET_SESSION_PREFIX}:`
    )) as [string, string] | null;
    if (!result) {
      return null;
    }
    const [socketId, gameId] = result;
    return { socketId, gameId: gameId === "null" ? null : gameId };
  }

  /**
   * Find socketId by userId (O(1)).
   */
  public async findSocketIdByUserId(userId: number): Promise<string | null> {
    return this.redisRepository.get(this.getUserKey(userId));
  }

  public async setUserMuteExpiration(
    userId: number,
    mutedUntil: string | Date | null
  ): Promise<void> {
    const key = this.getUserMuteKey(userId);

    if (!mutedUntil) {
      await this.redisRepository.del(key);
      return;
    }

    const expiresAt = new Date(mutedUntil).getTime();
    const ttlMs = expiresAt - Date.now();

    if (!Number.isFinite(expiresAt) || ttlMs <= 0) {
      await this.redisRepository.del(key);
      return;
    }

    await this.redisRepository.set(key, "1", ttlMs);
  }

  public async clearUserMuteExpiration(userId: number): Promise<void> {
    await this.redisRepository.del(this.getUserMuteKey(userId));
  }

  /**
   * Clear all socket sessions only for a single-instance restart. This removes
   * stale sockets for the one server instance that was fully offline.
   */
  public async clearAllSocketSessionsAfterSingleInstanceRestart(): Promise<SingleInstanceSocketSessionCleanupResult> {
    const sessionKeys = await this.redisRepository.scan(`${SOCKET_SESSION_PREFIX}:*`);
    let removedSocketSessions = 0;
    if (sessionKeys.length) {
      removedSocketSessions = await this.redisRepository.delMultiple(sessionKeys);
    }

    const userKeys = await this.redisRepository.scan(`${SOCKET_USER_PREFIX}:*`);
    let removedUserSocketLookups = 0;
    if (userKeys.length) {
      removedUserSocketLookups = await this.redisRepository.delMultiple(userKeys);
    }

    return {
      status: "completed",
      removedSocketSessions,
      removedUserSocketLookups
    };
  }
}
