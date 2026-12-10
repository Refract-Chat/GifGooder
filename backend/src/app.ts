import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import cors from "cors";
import express, { type Express } from "express";
import helmet from "helmet";
import { pinoHttp } from "pino-http";
import type { Logger } from "pino";
import { authenticate, requireRole } from "./auth/middleware.js";
import { clientIpMiddleware, createClientIpResolver } from "./clientIp.js";
import type { JwtService } from "./auth/jwt.js";
import type { TokenStore } from "./auth/tokenStore.js";
import type { Catalog } from "./catalog/catalog.js";
import type { DiskStore } from "./catalog/diskStore.js";
import type { Config } from "./config.js";
import { errorHandler, notFoundHandler } from "./http.js";
import type { ImportLimits } from "./library/importLibrary.js";
import type { RedisClient } from "./redis.js";
import { authRoutes } from "./routes/auth.js";
import { fileRoutes } from "./routes/files.js";
import { healthRoutes } from "./routes/health.js";
import { mediaRoutes } from "./routes/media.js";
import { packRoutes } from "./routes/packs.js";
import { libraryRoutes } from "./routes/library.js";
import { searchRoutes } from "./routes/search.js";
import { adminSubmissionRoutes, publicSubmissionRoutes } from "./routes/submissions.js";

export interface AppDeps {
  config: Config;
  logger: Logger;
  redis: RedisClient;
  store: DiskStore;
  catalog: Catalog;
  jwt: JwtService;
  tokens: TokenStore;
}

export function importLimitsFor(config: Config): ImportLimits {
  return {
    maxEntries: 30_001,
    maxTotalBytes: config.maxImportBytes,
    maxEntryBytes: config.maxUploadBytes,
    maxRatio: 200,
    thumbWidth: config.thumbWidth,
    quality: config.webpQuality,
  };
}

export function createApp(deps: AppDeps): Express {
  const { config, logger, redis, store, catalog, jwt, tokens } = deps;
  const app = express();
  app.disable("x-powered-by");
  // First, so everything after (logging, the submission rate limit) sees the real client address.
  app.use(clientIpMiddleware(createClientIpResolver(config.trustProxy)));

  app.use(
    pinoHttp({
      logger,
      autoLogging: { ignore: (req) => req.url?.endsWith("/healthz") ?? false },
    }),
  );
  app.use(
    helmet({
      // Media must be embeddable from whatever site is showing the GIFs.
      crossOriginResourcePolicy: { policy: "cross-origin" },
      contentSecurityPolicy: {
        // blob: for upload previews; the public origin in case the UI is served from another host.
        directives: { "img-src": ["'self'", "data:", "blob:", new URL(config.publicBaseUrl).origin] },
      },
    }),
  );

  // ---- public ----
  app.use(fileRoutes(store, config.defaultPack));

  // ---- API ----
  const api = express.Router();
  if (config.corsOrigins.length) {
    api.use(
      cors({
        origin: config.corsOrigins,
        allowedHeaders: ["Authorization", "Content-Type"],
        exposedHeaders: ["Content-Disposition"],
        maxAge: 600,
      }),
    );
  }
  api.use(express.json({ limit: "100kb" }));
  api.use(healthRoutes(redis));

  // The one unauthenticated write: anyone may submit an image for review.
  api.use(
    publicSubmissionRoutes({
      catalog,
      redis,
      store,
      enabled: config.publicSubmissions,
      maxSubmissionBytes: config.maxSubmissionBytes,
      perHour: config.submissionsPerHour,
    }),
  );

  // Everything below needs a valid token. Admin-only routes add requireRole('admin') themselves.
  const user = [authenticate(jwt, tokens), requireRole("user")];

  const media = mediaRoutes({
    catalog,
    baseUrl: config.publicBaseUrl,
    uploadsDir: store.uploadsDir,
    maxUploadBytes: config.maxUploadBytes,
  });
  const packs = packRoutes(catalog);
  const library = libraryRoutes({
    catalog,
    store,
    maxImportBytes: config.maxImportBytes,
    importLimits: importLimitsFor(config),
    defaultPack: config.defaultPack,
  });
  const submissions = adminSubmissionRoutes({ catalog, store, baseUrl: config.publicBaseUrl });

  api.use(
    user,
    authRoutes(),
    searchRoutes(catalog, config.publicBaseUrl),
    packs.read,
    media.read,
    media.write,
    packs.write,
    library,
    submissions,
  );
  api.use(notFoundHandler);
  app.use("/api/v1", api);

  // ---- bundled admin UI (production image) ----
  const indexHtml = join(config.frontendDir, "index.html");
  if (existsSync(indexHtml)) {
    // Read once, so this public fallback never touches the disk however often it is hit. The image's
    // frontend can't change while the server runs; locally, restart after rebuilding the frontend.
    const indexPage = readFileSync(indexHtml);
    app.use(express.static(config.frontendDir, { index: false, maxAge: "1h" }));
    app.get("/{*splat}", (req, res, next) => {
      if (req.path.startsWith("/api/") || req.path.startsWith("/media-files/")) return next();
      // Revalidated every time (the ETag makes that cheap), so a new release's page is picked up at once.
      res.setHeader("Cache-Control", "no-cache");
      res.type("html").send(indexPage);
    });
  }

  app.use(notFoundHandler);
  app.use(errorHandler(logger));
  return app;
}
