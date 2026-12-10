import { createApp } from './app.js';
import { JwtService } from './auth/jwt.js';
import { TokenStore } from './auth/tokenStore.js';
import { Catalog } from './catalog/catalog.js';
import { DiskStore } from './catalog/diskStore.js';
import { MetaCache } from './catalog/metaCache.js';
import { MiniSearchIndex } from './catalog/searchIndex.js';
import { SharpTranscoder } from './catalog/transcode.js';
import { loadConfigFromEnvFile } from './config.js';
import { createLogger } from './logger.js';
import { createRedis } from './redis.js';

const config = loadConfigFromEnvFile();
const logger = createLogger(config.logLevel);

const redis = createRedis(config.redisUrl);
redis.on('error', (err) => logger.error({ err: err.message }, 'redis error'));

const store = new DiskStore(config.dataDir);
const catalog = new Catalog({
  store,
  cache: new MetaCache(redis),
  index: new MiniSearchIndex(),
  transcoder: new SharpTranscoder({
    maxWidth: config.mediaMaxWidth,
    thumbWidth: config.thumbWidth,
    quality: config.webpQuality,
  }),
  logger,
  maxPendingSubmissions: config.maxPendingSubmissions,
  defaultPack: config.defaultPack,
});

const report = await catalog.load();
logger.info(report, 'catalog loaded from %s', config.dataDir);

const jwt = new JwtService(config.jwtSecret);
const app = createApp({ config, logger, redis, store, catalog, jwt, tokens: new TokenStore(redis, jwt) });

// Express 5 hands listen errors (e.g. EADDRINUSE) to this callback instead of throwing.
const server = app.listen(config.port, (err?: Error) => {
  if (err) {
    logger.fatal({ err: err.message }, 'could not start the server');
    process.exit(1);
  }
  logger.info('listening on :%d (%s)', config.port, config.publicBaseUrl);
});

const shutdown = (signal: string) => {
  logger.info({ signal }, 'shutting down');
  server.close(() => void redis.quit().finally(() => process.exit(0)));
  setTimeout(() => process.exit(1), 10_000).unref();
};
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
