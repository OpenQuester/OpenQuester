import dotenv from "dotenv";
import fs from "fs";
import type Redis from "ioredis";
import path from "path";
import { type LoggerOptions } from "typeorm";

import { CRON_EXP_2_AM_DAILY, CRON_EXP_3_AM_DAILY } from "domain/constants/cron";
import { getDiscordActivityOrigin } from "domain/constants/discord";
import { DEFAULT_API_PORT } from "domain/constants/server";
import { SESSION_SECRET_REDIS_NSP } from "domain/constants/session";
import { ServerResponse } from "domain/enums/ServerResponse";
import { ServerError } from "domain/errors/ServerError";
import { EnvVar } from "domain/types/env/env";
import { TemplateUtils } from "domain/utils/TemplateUtils";
import { ValueUtils } from "domain/utils/ValueUtils";
import { SessionUtils } from "infrastructure/utils/SessionUtils";
import { type ILogger } from "shared/logging/ILogger";
import { type LogLevel } from "shared/logging/LoggerTypes";
import { LogPrefix } from "shared/logging/LogPrefix";

/** Match browser serialization. Reject paths, credentials, wildcards and opaque origins. */
function isWebOrigin(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      (url.protocol === "http:" || url.protocol === "https:") &&
      url.origin === value &&
      !value.includes("*")
    );
  } catch {
    return false;
  }
}

/** Discord REST API base URL; only overridden to point tests at a local fake */
const DEFAULT_DISCORD_API_URL = "https://discord.com/api";

export enum EnvType {
  DEV = "dev",
  PROD = "prod",
  TEST = "test"
}

export enum RedisPerfLogMode {
  OFF = "off",
  SLOW = "slow",
  ALL = "all"
}

export const DEFAULT_REDIS_SLOW_LOG_MS = 50;

const ENV_PREFIX = LogPrefix.ENV;

/**
 * Project-wide environment configuration loaded once during startup.
 */
export class Environment {
  private _type!: EnvType;
  private static _instance: Environment | undefined = undefined;

  public API_DOMAIN!: string;
  public API_PORT!: number;
  public CORS_ORIGINS!: string[];
  public SOCKET_IO_CORS_ORIGINS!: string[];
  public SESSION_SAME_SITE!: "lax" | "none";
  public DB_TYPE!: string;
  public DB_NAME!: string;
  public DB_USER!: string;
  public DB_PASS!: string;
  public DB_HOST!: string;
  public DB_PORT!: number;
  public DB_LOGGER!: LoggerOptions;
  public DB_POOL_SIZE!: number;
  public REDIS_USERNAME!: string;
  public REDIS_PASSWORD!: string;
  public REDIS_HOST!: string;
  public REDIS_PORT!: number;
  public REDIS_DB_NUMBER!: number;
  public REDIS_PERF_LOG_MODE!: RedisPerfLogMode;
  public REDIS_SLOW_LOG_MS!: number;
  public SESSION_SECRET!: string;
  public SESSION_MAX_AGE!: number;
  public SOCKET_IO_ADMIN_UI_ENABLE!: boolean;
  public SOCKET_IO_ADMIN_UI_USERNAME!: string;
  public SOCKET_IO_ADMIN_UI_PASSWORD!: string;
  public ADMIN_EMAILS!: string[];
  /** Public Discord application id; empty turns Discord sign-in off */
  public DISCORD_CLIENT_ID!: string;
  /** Server-only Discord secret; with the client id it turns the Discord Activity on */
  public DISCORD_CLIENT_SECRET!: string;
  /** Discord REST API base URL; tests point it at a local fake */
  public DISCORD_API_URL!: string;
  /**
   * Bot token of the same application. When set, a call's lobby (and its
   * password) is only given to people Discord lists in that Activity instance.
   */
  public DISCORD_BOT_TOKEN!: string;
  public INFLUX_URL!: string;
  public LOG_LEVEL!: LogLevel;
  public CRON_S3_CLEANUP_EXPRESSION!: string;
  public LOG_ARCHIVE_CRON_EXPRESSION!: string;
  public LOG_ARCHIVE_ENABLED!: boolean;
  /** Whole-bucket ceiling in bytes; 0 means none. Uploads stop at 95 %. */
  public S3_BUCKET_QUOTA_BYTES!: number;
  /** Guests not seen for this many days are removed with their files. */
  public GUEST_INACTIVE_DAYS!: number;
  public CRON_GUEST_CLEANUP_EXPRESSION!: string;
  public LOG_ARCHIVE_INTERVAL_DAYS!: number;
  public LOG_ARCHIVE_RETENTION_DAYS!: number;
  public STARTUP_RECOVERY_ENABLED!: boolean;

  private constructor(private readonly logger: ILogger) {
    //
  }

  public static getInstance(logger: ILogger, opts?: { overwrite: boolean }): Environment {
    if (!this._instance || opts?.overwrite) {
      this._instance = new Environment(logger);
    }

    return this._instance;
  }

  public get ENV(): string {
    return this._type;
  }

  /** The Discord Activity needs the client id and the secret for its code exchange */
  public get DISCORD_ACTIVITY_ENABLED(): boolean {
    return this.DISCORD_CLIENT_ID.length > 0 && this.DISCORD_CLIENT_SECRET.length > 0;
  }

  public load(force: boolean = false): void {
    if (this._type && !force) {
      return;
    }

    // Startup-only synchronous file existence check keeps env bootstrap simple.
    // eslint-disable-next-line node/no-sync
    if (fs.existsSync(path.resolve(process.cwd(), ".env"))) {
      dotenv.config();
    }

    this.loadEnv();
  }

  public getEnvVar(
    variable: string,
    type: EnvVar | EnvVar[],
    defaultValue: unknown = undefined,
    optional: boolean = false
  ): any {
    let value = process.env[variable] ?? defaultValue;
    value = value === "undefined" ? undefined : value;

    const { success, resolvedType } = this._checkType(value, type);

    if (success) {
      switch (resolvedType) {
        case "boolean":
          return ValueUtils.parseBoolean(value);
        case "number":
          return Number(value);
        case "string":
          return String(value);
      }
    } else if (!optional) {
      throw new ServerError(
        TemplateUtils.text(ServerResponse.ENV_VAR_WRONG_TYPE, {
          var: variable,
          expectedType: String(type),
          value: String(value),
          type: typeof variable
        })
      );
    }
  }

  public async loadSessionConfig(length: number, redisClient: Redis): Promise<void> {
    const secret = await redisClient.get(SESSION_SECRET_REDIS_NSP);
    if (secret) {
      this.SESSION_SECRET = secret;
    } else {
      this.logger.audit(`New session secret generated`, { prefix: ENV_PREFIX });
      this.SESSION_SECRET = await SessionUtils.generateSecret(length);
      await redisClient.set(SESSION_SECRET_REDIS_NSP, this.SESSION_SECRET);
    }

    this.SESSION_MAX_AGE = this.getEnvVar(
      "SESSION_MAX_AGE",
      "number",
      24 * 30 * 24 * 60 * 60 * 1000
    );
  }

  private loadEnv(): void {
    if (!process?.env) {
      throw new ServerError(ServerResponse.NO_ENV);
    }

    this._type = this.getEnvVar("ENV", "string", "prod");

    const envTypes = [...Object.values(EnvType)];
    if (!envTypes.includes(this._type)) {
      throw new ServerError(
        TemplateUtils.text(ServerResponse.INVALID_ENV_TYPE, {
          types: envTypes.join(", "),
          type: this._type
        })
      );
    }

    switch (this._type) {
      case EnvType.PROD:
        this.logger.info("Running in production environment", { prefix: ENV_PREFIX });
        break;
      case EnvType.DEV:
        this.logger.info("Running in development environment", { prefix: ENV_PREFIX });
        break;
    }

    this.loadDB();
    this.LOG_LEVEL = this.getEnvVar("LOG_LEVEL", "string", "info");
    this.loadServer();

    this.CRON_S3_CLEANUP_EXPRESSION = this.getEnvVar(
      "CRON_S3_CLEANUP_EXPRESSION",
      "string",
      CRON_EXP_2_AM_DAILY,
      true
    );
    this.LOG_ARCHIVE_CRON_EXPRESSION = this.getEnvVar(
      "LOG_ARCHIVE_CRON_EXPRESSION",
      "string",
      CRON_EXP_3_AM_DAILY,
      true
    );
    this.LOG_ARCHIVE_ENABLED = this.getEnvVar("LOG_ARCHIVE_ENABLED", "boolean", true, true);
    this.S3_BUCKET_QUOTA_BYTES = this.getEnvVar("S3_BUCKET_QUOTA_BYTES", "number", 0, true);
    this.GUEST_INACTIVE_DAYS = this.getEnvVar("GUEST_INACTIVE_DAYS", "number", 30, true);
    this.CRON_GUEST_CLEANUP_EXPRESSION = this.getEnvVar(
      "CRON_GUEST_CLEANUP_EXPRESSION",
      "string",
      "0 4 * * *",
      true
    );
    this.LOG_ARCHIVE_INTERVAL_DAYS = this.getEnvVar("LOG_ARCHIVE_INTERVAL_DAYS", "number", 7, true);
    this.LOG_ARCHIVE_RETENTION_DAYS = this.getEnvVar(
      "LOG_ARCHIVE_RETENTION_DAYS",
      "number",
      90,
      true
    );

    this.loadRedis();
    this.API_DOMAIN = this.getEnvVar("API_DOMAIN", "string", "localhost");
    const crossSite = this.getEnvVar("SESSION_CROSS_SITE", "boolean", false);
    this.SESSION_SAME_SITE = this._type === EnvType.PROD && crossSite ? "none" : "lax";
    this.SOCKET_IO_ADMIN_UI_ENABLE = this.getEnvVar("SOCKET_IO_ADMIN_UI_ENABLE", "boolean", false);
    this.SOCKET_IO_ADMIN_UI_USERNAME = process.env.SOCKET_IO_ADMIN_UI_USERNAME?.trim() ?? "";
    this.SOCKET_IO_ADMIN_UI_PASSWORD = process.env.SOCKET_IO_ADMIN_UI_PASSWORD ?? "";
    if (
      this.SOCKET_IO_ADMIN_UI_ENABLE &&
      (!this.SOCKET_IO_ADMIN_UI_USERNAME || !this.SOCKET_IO_ADMIN_UI_PASSWORD.trim())
    ) {
      throw new ServerError("SOCKET_IO_ADMIN_UI requires an explicit username and password");
    }
    this.DISCORD_CLIENT_ID = (
      (this.getEnvVar("DISCORD_CLIENT_ID", "string", "", true) as string | undefined) ?? ""
    ).trim();
    this.DISCORD_CLIENT_SECRET = (
      (this.getEnvVar("DISCORD_CLIENT_SECRET", "string", "", true) as string | undefined) ?? ""
    ).trim();
    this.DISCORD_BOT_TOKEN = (
      (this.getEnvVar("DISCORD_BOT_TOKEN", "string", "", true) as string | undefined) ?? ""
    ).trim();
    this.DISCORD_API_URL = (
      (this.getEnvVar("DISCORD_API_URL", "string", DEFAULT_DISCORD_API_URL, true) as
        | string
        | undefined) ?? DEFAULT_DISCORD_API_URL
    ).replace(/\/+$/, "");
    this.CORS_ORIGINS = this.browserOrigins("CORS_ORIGINS");
    this.SOCKET_IO_CORS_ORIGINS = process.env.SOCKET_IO_CORS_ORIGINS?.trim()
      ? this.browserOrigins("SOCKET_IO_CORS_ORIGINS")
      : this.CORS_ORIGINS;
    const adminEmails = this.getEnvVar("ADMIN_EMAILS", "string", "", true) as string | undefined;
    this.ADMIN_EMAILS = [
      ...new Set(
        (adminEmails ?? "")
          .split(",")
          .map((email: string) => email.trim().toLowerCase())
          .filter((email: string) => email.length > 0)
      )
    ];
  }

  private browserOrigins(key: "CORS_ORIGINS" | "SOCKET_IO_CORS_ORIGINS"): string[] {
    const configured = process.env[key]?.trim();
    const production = this._type === EnvType.PROD;
    if (!production && (!configured || configured === "*")) {
      return ["*"];
    }

    const origins = (configured ?? "").split(",").map((entry) => entry.trim());
    for (const value of origins) {
      if (!isWebOrigin(value)) {
        throw new ServerError(`${key} must list exact HTTP(S) origins including scheme and port`);
      }
    }

    if (this.DISCORD_ACTIVITY_ENABLED) {
      origins.push(getDiscordActivityOrigin(this.DISCORD_CLIENT_ID));
    }
    return [...new Set(origins)];
  }

  private loadRedis(): void {
    this.REDIS_USERNAME = this.getEnvVar("REDIS_USERNAME", "string", "", true);
    this.REDIS_PASSWORD = this.getEnvVar("REDIS_PASSWORD", "string", "", true);
    this.REDIS_HOST = this.getEnvVar("REDIS_HOST", "string", "localhost");
    this.REDIS_PORT = this.getEnvVar("REDIS_PORT", "number", 6379);
    this.REDIS_DB_NUMBER = this.getEnvVar("REDIS_DB_NUMBER", "number", 0);
    this.REDIS_PERF_LOG_MODE = this.getRedisPerfLogMode();
    this.REDIS_SLOW_LOG_MS = this.getRedisSlowLogMs();
  }

  private getRedisPerfLogMode(): RedisPerfLogMode {
    const mode = this.getEnvVar(
      "REDIS_PERF_LOG_MODE",
      "string",
      RedisPerfLogMode.SLOW,
      true
    ) as string;

    if (this.isRedisPerfLogMode(mode)) {
      return mode;
    }

    throw new ServerError(
      TemplateUtils.text(ServerResponse.ENV_VAR_WRONG_TYPE, {
        var: "REDIS_PERF_LOG_MODE",
        expectedType: Object.values(RedisPerfLogMode).join(", "),
        value: mode,
        type: typeof mode
      })
    );
  }

  private isRedisPerfLogMode(mode: string): mode is RedisPerfLogMode {
    return Object.values(RedisPerfLogMode).includes(mode as RedisPerfLogMode);
  }

  private getRedisSlowLogMs(): number {
    const slowLogMs = this.getEnvVar(
      "REDIS_SLOW_LOG_MS",
      "number",
      DEFAULT_REDIS_SLOW_LOG_MS,
      true
    ) as number;

    return slowLogMs >= 0 ? slowLogMs : DEFAULT_REDIS_SLOW_LOG_MS;
  }

  private loadServer(): void {
    this.API_PORT = this.getEnvVar("API_PORT", "number", DEFAULT_API_PORT);
    this.INFLUX_URL = this.getEnvVar("INFLUX_URL", "string", "", true);
    this.STARTUP_RECOVERY_ENABLED = this.getEnvVar(
      "STARTUP_RECOVERY_ENABLED",
      "boolean",
      true,
      true
    );
  }

  private loadDB(): void {
    const prod = this._type === "prod";

    this.DB_TYPE = this.getEnvVar("DB_TYPE", "string", "pg");
    this.DB_NAME = this.getEnvVar("DB_NAME", "string", prod ? undefined : "openQuester");
    this.DB_USER = this.getEnvVar("DB_USER", "string", prod ? undefined : "root");
    this.DB_PASS = this.getEnvVar("DB_PASS", "string");
    this.DB_HOST = this.getEnvVar("DB_HOST", "string", prod ? undefined : "127.0.0.1");
    this.DB_PORT = this.getEnvVar("DB_PORT", "number", 5432);
    this.DB_LOGGER = this.getEnvVar("DB_LOGGER", ["boolean", "string"], false);
    this.DB_POOL_SIZE = this.getEnvVar("DB_POOL_SIZE", "number", 25);
  }

  private _checkType(
    value: unknown,
    type: EnvVar | EnvVar[]
  ): { success: boolean; resolvedType: EnvVar } {
    let success = false;
    let resolvedType: EnvVar = "string";

    if (ValueUtils.isArray(type)) {
      type.forEach((t) => {
        if (ValueUtils.checkPrimitiveType(value, t)) {
          success = true;
          resolvedType = t;
        }
      });
    } else if (ValueUtils.checkPrimitiveType(value, type)) {
      success = true;
      resolvedType = type;
    }

    return { success, resolvedType };
  }
}
