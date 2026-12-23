import { ACTION_QUEUE_LIMITS } from "domain/constants/game";
import { PlayerGameStatus } from "domain/types/game/PlayerGameStatus";
import { PlayerRole } from "domain/types/game/PlayerRole";

/**
 * Compare-and-delete Lua script for safe lock release.
 * Only deletes the lock if the stored value matches the provided token,
 * preventing a caller from releasing a lock it no longer owns.
 */
export const COMPARE_AND_DELETE_SCRIPT = `
  if redis.call('GET', KEYS[1]) == ARGV[1] then
    return redis.call('DEL', KEYS[1])
  else
    return 0
  end
`;

/**
 * Atomic drain-and-reacquire Lua script for queue processing.
 *
 * Ensures no external request can acquire the lock between queue drain
 * iterations. The lock is either released (queue empty) or atomically
 * swapped (queue has items) — it is never "free" in between.
 *
 * When queue has items, also prefetches game state and timer in the same
 * atomic operation. Socket/user context is embedded in the queued action
 * snapshot by the dispatcher, so the drain script does not parse action JSON
 * or read socket sessions.
 *
 * KEYS[1] = lock key
 * KEYS[2] = queue key
 * KEYS[3] = game hash key
 * KEYS[4] = timer key
 * KEYS[5] = queued byte count
 * ARGV[1] = current lock token (ownership proof)
 * ARGV[2] = new lock token (replacement)
 * ARGV[3] = lock TTL in seconds
 * ARGV[4] = game TTL in seconds
 */
export const DRAIN_AND_REACQUIRE_SCRIPT = `
  -- Verify lock ownership
  if redis.call('GET', KEYS[1]) ~= ARGV[1] then
    return {0}
  end

  -- Pop next action from queue
  local action = redis.call('LPOP', KEYS[2])
  if not action then
    -- Queue empty — release lock
    redis.call('DEL', KEYS[1], KEYS[5])
    return {1}
  end

  -- Refund the exact serialized size, including for malformed actions.
  if redis.call('LLEN', KEYS[2]) == 0 then
    redis.call('DEL', KEYS[5])
  else
    redis.call('EXPIRE', KEYS[2], ${ACTION_QUEUE_LIMITS.ttlSeconds})
    if redis.call('EXISTS', KEYS[5]) == 1 then
      redis.call('DECRBY', KEYS[5], string.len(action))
      redis.call('EXPIRE', KEYS[5], ${ACTION_QUEUE_LIMITS.ttlSeconds})
    end
  end

  -- Reacquire lock with new token
  redis.call('SET', KEYS[1], ARGV[2], 'EX', ARGV[3])

  -- Prefetch game state
  local gameData = redis.call('HGETALL', KEYS[3])
  redis.call('EXPIRE', KEYS[3], ARGV[4])

  -- Prefetch timer
  local timer = redis.call('GET', KEYS[4]) or ''

  -- Pack result: [status, newToken, action, timer, ...gameHashFields]
  local result = {2, ARGV[2], action, timer}
  for i = 1, #gameData do
    result[#result + 1] = gameData[i]
  end
  return result
`;

/**
 * Admit, append and elect one processor in a single Redis operation.
 * Keys: queue, lock, byte count, identity rate, game.
 * Arguments: serialized action, token, lock TTL, queue TTL, count limit,
 * byte limit, per-second limit (0 for server work), required showman ID.
 * Results: 1 = process, 0 = queued, -1 = busy, -2 = wrong role,
 * -3 = missing game. A rejected sender may need to recover an orphaned FIFO.
 */
export const QUEUE_ACTION_AND_TRY_LOCK_SCRIPT = `
  local rate = tonumber(ARGV[7])
  if rate > 0 then
    local used = redis.call('INCR', KEYS[4])
    if used == 1 then redis.call('EXPIRE', KEYS[4], 1) end
    if used > rate then return {-1, ''} end
  end

  if ARGV[8] ~= '' then
    local host = redis.call('HGET', KEYS[5], 'activeShowmanId')
    if not host then
      -- Existing games acquire the projection on their next save.
      local players = redis.call('HGET', KEYS[5], 'players')
      if not players then return {-3, ''} end
      for _, p in ipairs(cjson.decode(players)) do
        if p.role == '${PlayerRole.SHOWMAN}' and p.status == '${PlayerGameStatus.IN_GAME}' and
           not p.restrictionData.banned then
          host = tostring(p.meta.id)
          break
        end
      end
    end
    if host ~= ARGV[8] then return {-2, ''} end
  end

  local count = redis.call('LLEN', KEYS[1])
  local bytes = 0
  if count > 0 then
    -- A legacy queue without a byte counter must drain before admitting more.
    bytes = tonumber(redis.call('GET', KEYS[3])) or tonumber(ARGV[6])
  end
  local total = bytes + string.len(ARGV[1])
  if count >= tonumber(ARGV[5]) or total > tonumber(ARGV[6]) then
    if count > 0 and redis.call('SET', KEYS[2], ARGV[2], 'EX', ARGV[3], 'NX') then
      return {-1, ARGV[2]}
    end
    return {-1, ''}
  end

  redis.call('RPUSH', KEYS[1], ARGV[1])
  redis.call('EXPIRE', KEYS[1], ARGV[4])
  redis.call('SET', KEYS[3], total, 'EX', ARGV[4])
  local locked = redis.call('SET', KEYS[2], ARGV[2], 'EX', ARGV[3], 'NX')
  if locked then
    return {1, ARGV[2]}
  end
  return {0, ''}
`;
