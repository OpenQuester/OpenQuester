import { randomUUID } from "node:crypto";
import { inject, singleton } from "tsyringe";

import { RedisService } from "application/services/redis/RedisService";
import { PackageUploadCheckDeferredError } from "domain/errors/PackageUploadCheckDeferredError";
import { DI_TOKENS } from "shared/di/tokens";
import { type ILogger } from "shared/logging/ILogger";
import { LogPrefix } from "shared/logging/LogPrefix";

export const UPLOAD_CHECK_BUDGET_MS = 20_000;
// Allow time for finalization before Redis reclaims a crashed worker's slot.
const LEASE_MS = UPLOAD_CHECK_BUDGET_MS + 10_000;
const REDIS_COMMAND_TIMEOUT_MS = 1000;
// The shared hash tag keeps all script keys in one Redis Cluster slot.
const KEY_PREFIX = "{package-upload-check}";

// Atomically claim the package and one global slot. Return the slot key on success,
// 0 if the package is busy or cooling down, or -1 if both global slots are taken.
const ACQUIRE = `
  if redis.call("EXISTS", KEYS[1], KEYS[2]) > 0 then
    return 0
  end
  for slot = 3, #KEYS do
    if redis.call("SET", KEYS[slot], ARGV[1], "PX", ARGV[2], "NX") then
      redis.call("SET", KEYS[1], ARGV[1], "PX", ARGV[2])
      return KEYS[slot]
    end
  end
  return -1
`;

// Only the token that owns both keys can set the cooldown and free the slot.
// An expired worker can therefore finish safely after a new worker takes over.
const RELEASE = `
  if redis.call("GET", KEYS[1]) == ARGV[1] and redis.call("GET", KEYS[3]) == ARGV[1] then
    if tonumber(ARGV[2]) > 0 then
      redis.call("SET", KEYS[2], "1", "EX", ARGV[2])
    end
    redis.call("DEL", KEYS[1], KEYS[3])
  end
`;

/** Limits storage checks to one per package and two in total across API replicas and cron. */
@singleton()
export class PackageUploadRefreshGate {
  constructor(
    private readonly redis: RedisService,
    @inject(DI_TOKENS.Logger) private readonly logger: ILogger
  ) {}

  /**
   * Reserve a check before contacting storage. Call the returned function in finally,
   * passing true if the upload is still unfinished so the same version waits before retrying.
   */
  public async acquire(
    packageId: number,
    startedAt: number | null
  ): Promise<(cooldown: boolean) => Promise<void>> {
    const packageKey = `${KEY_PREFIX}:package:${packageId}`;
    // Replacing the content starts a new upload version with its own cooldown.
    const cooldownKey = `${KEY_PREFIX}:cooldown:${packageId}:${startedAt}`;
    const slotKeys = [`${KEY_PREFIX}:slot:1`, `${KEY_PREFIX}:slot:2`];
    const token = randomUUID();
    let slot: unknown;
    try {
      slot = await this.evaluate(ACQUIRE, [packageKey, cooldownKey, ...slotKeys], token, LEASE_MS);
    } catch (error) {
      this.logFailure("Could not acquire the package upload check lease", packageId, error);
    }
    if (slot === 0) {
      throw new PackageUploadCheckDeferredError("busy");
    }
    if (typeof slot !== "string" || !slotKeys.includes(slot)) {
      throw new PackageUploadCheckDeferredError("unavailable");
    }

    return async (cooldown: boolean): Promise<void> => {
      try {
        await this.evaluate(
          RELEASE,
          [packageKey, cooldownKey, slot],
          token,
          cooldown ? PackageUploadCheckDeferredError.retryAfterSeconds : 0
        );
      } catch (error) {
        this.logFailure("Could not release the package upload check lease", packageId, error);
      }
    };
  }

  /** Wait up to one second for Redis. A lease granted after that deadline expires on its own. */
  private async evaluate(
    script: string,
    keys: string[],
    ...args: (string | number)[]
  ): Promise<unknown> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error("Redis upload check command timed out")),
        REDIS_COMMAND_TIMEOUT_MS
      );
    });
    try {
      return await Promise.race([this.redis.eval(script, keys.length, ...keys, ...args), deadline]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** Attach the package ID to Redis errors so an operator can trace the affected upload. */
  private logFailure(message: string, packageId: number, error: unknown): void {
    this.logger.warn(message, {
      prefix: LogPrefix.REDIS,
      packageId,
      error: error instanceof Error ? error.message : String(error)
    });
  }
}
