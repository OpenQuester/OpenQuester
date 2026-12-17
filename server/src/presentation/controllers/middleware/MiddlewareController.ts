import { RedisStore } from "connect-redis";
import cors from "cors";
import express, { type NextFunction, type Request, type Response } from "express";
import session from "express-session";
import helmet from "helmet";
import Redis from "ioredis";

import { ApiContext } from "shared/context/ApiContext";
import { HttpStatus } from "domain/enums/HttpStatus";
import { DISCORD_ACTIVITY_FRAME_ANCESTORS } from "domain/constants/discord";
import { EnvType } from "shared/config/Environment";
import { LogPrefix } from "shared/logging/LogPrefix";
import { verifySession } from "presentation/middleware/authMiddleware";
import { asyncHandler } from "presentation/middleware/asyncHandlerMiddleware";
import { correlationMiddleware } from "presentation/middleware/correlationMiddleware";
import { performanceLogMiddleware } from "presentation/middleware/log/performanceLogMiddleware";
import { metricsMiddleware } from "presentation/middleware/metricsMiddleware";
import { MetricsService } from "application/services/metrics/MetricsService";

export class MiddlewareController {
  constructor(
    private readonly ctx: ApiContext,
    private readonly redisClient: Redis,
    private readonly metricsService: MetricsService
  ) {
    ctx.logger.info(`Allowed CORS origins for current instance: [${ctx.env.CORS_ORIGINS}]`, {
      prefix: LogPrefix.CORS
    });
  }

  public async initialize() {
    const origins = this.ctx.env.CORS_ORIGINS;
    const allowAll = origins.includes("*");
    // CORS headers alone cannot stop a cookie-authenticated mutation.
    // Pages validates Origin before stripping it. Native clients also omit it.
    this.ctx.app.use((req: Request, res: Response, next: NextFunction) => {
      const origin = req.get("Origin");
      const foreignOrigin = origin !== undefined && !allowAll && !origins.includes(origin);
      const site = req.get("Sec-Fetch-Site");
      const foreignNavigation =
        origin === undefined && (site === "cross-site" || site === "same-site");
      // The logout route also changes state on GET and Express's implicit HEAD.
      const changesState =
        !["GET", "HEAD", "OPTIONS"].includes(req.method) ||
        /^\/v1\/auth\/logout\/?$/i.test(req.path);
      if (foreignOrigin || (foreignNavigation && changesState)) {
        res.sendStatus(HttpStatus.FORBIDDEN);
        return;
      }
      next();
    });
    this.ctx.app.use(express.json({ limit: "800kb" }));
    this.ctx.app.use(express.urlencoded({ limit: "800kb", extended: true }));

    // CSP for the API pages and the browser app served from this origin
    // (WebAppController): media and presigned uploads go to S3, Discord sign-in
    // exchanges its code with discord.com, avatars may come from Discord's CDN.
    // Uploads go to S3_ENDPOINT; public file links may use S3_URL_PREFIX instead.
    const s3 = [
      ...new Set(
        ["S3_ENDPOINT", "S3_URL_PREFIX"]
          .map((name) => this._origin(this.ctx.env.getEnvVar(name, "string", "", true)))
          .filter((origin): origin is string => origin != null)
      )
    ];
    const activityEnabled = this.ctx.env.DISCORD_ACTIVITY_ENABLED;

    this.ctx.app.use(
      helmet({
        contentSecurityPolicy: {
          directives: {
            // The web app compiles its AVIF encoder (WebAssembly) before upload.
            // Cloudflare injects its Web Analytics beacon on proxied hosts.
            scriptSrc: ["'self'", "'wasm-unsafe-eval'", "https://static.cloudflareinsights.com"],
            imgSrc: ["'self'", "data:", "blob:", "https://cdn.discordapp.com", ...s3],
            mediaSrc: ["'self'", "blob:", ...s3],
            connectSrc: ["'self'", "https://discord.com", "https://cloudflareinsights.com", ...s3],
            fontSrc: ["'self'", "https:", "data:"],
            // Discord embeds the app when it runs as an Activity
            frameAncestors: activityEnabled
              ? ["'self'", ...DISCORD_ACTIVITY_FRAME_ANCESTORS]
              : ["'self'"],
            styleSrc: ["'self'", "https:", "'unsafe-inline'"],
            // Local stacks serve S3 over plain http.
            upgradeInsecureRequests: this.ctx.env.ENV === EnvType.PROD ? [] : null
          }
        },
        // X-Frame-Options can't name Discord; frame-ancestors above does the job
        xFrameOptions: activityEnabled ? false : { action: "sameorigin" }
      })
    );
    this.ctx.app.use(
      cors({
        credentials: true,
        origin: allowAll ? true : origins,
        methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        allowedHeaders: ["Content-Type", "Authorization"]
      })
    );
    this.ctx.app.disable("x-powered-by");

    // Correlation ID middleware - must be before performance logging
    this.ctx.app.use(correlationMiddleware());

    // Metrics middleware
    this.ctx.app.use(metricsMiddleware(this.metricsService));

    this.ctx.app.use(performanceLogMiddleware(this.ctx.logger));

    // Trust first proxy to enable secure cookies
    this.ctx.app.set("trust proxy", 1);

    const isProd = this.ctx.env.ENV === EnvType.PROD;
    // Session
    this.ctx.app.use(
      session({
        store: new RedisStore({ client: this.redisClient, prefix: "session:" }),
        secret: this.ctx.env.SESSION_SECRET!,
        resave: false,
        saveUninitialized: false,
        cookie: {
          secure: isProd,
          maxAge: this.ctx.env.SESSION_MAX_AGE,
          sameSite: this.ctx.env.SESSION_SAME_SITE,
          domain: this.ctx.env.API_DOMAIN
        }
      })
    );
    // The web app can be served under another host than API_DOMAIN (e.g.
    // dev.openquester.app beside dev-api.openquester.app). Browsers drop a cookie
    // scoped to a foreign domain, so use a host-only cookie on those hosts.
    this.ctx.app.use((req: Request, _res: Response, next: NextFunction) => {
      // A Discord Activity session keeps the host-only cookie it was issued
      if (req.session?.cookie && !req.session.discordActivity) {
        req.session.cookie.domain = this._cookieDomainFor(req.hostname);
      }

      next();
    });
    // Express 4 does not forward rejected middleware promises to the error handler.
    this.ctx.app.use(asyncHandler(verifySession(this.ctx.env, this.ctx.logger)));
  }

  private _cookieDomainFor(hostname: string): string | undefined {
    const domain = this.ctx.env.API_DOMAIN?.replace(/^\./, "");
    if (!domain) {
      return undefined;
    }

    const matches = hostname === domain || hostname.endsWith(`.${domain}`);

    return matches ? this.ctx.env.API_DOMAIN : undefined;
  }

  private _origin(url: string): string | null {
    try {
      return url ? new URL(url).origin : null;
    } catch {
      return null;
    }
  }
}
