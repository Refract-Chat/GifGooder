import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32, deflateRawSync } from "node:zlib";
import RedisMock from "ioredis-mock";
import sharp from "sharp";
import { createApp } from "../src/app.js";
import { JwtService, type Role } from "../src/auth/jwt.js";
import { TokenStore } from "../src/auth/tokenStore.js";
import { Catalog } from "../src/catalog/catalog.js";
import { DiskStore } from "../src/catalog/diskStore.js";
import { MetaCache } from "../src/catalog/metaCache.js";
import { MiniSearchIndex } from "../src/catalog/searchIndex.js";
import { SharpTranscoder } from "../src/catalog/transcode.js";
import { loadConfig, type Config } from "../src/config.js";
import { createLogger } from "../src/logger.js";
import type { RedisClient } from "../src/redis.js";

const logger = createLogger("silent");

export const SECRET = "test-secret-test-secret-test-secret-1234";

export interface TestEnv {
  dir: string;
  config: Config;
  redis: RedisClient;
  store: DiskStore;
  catalog: Catalog;
  jwt: JwtService;
  tokens: TokenStore;
  app: ReturnType<typeof createApp>;
  token(role: Role): Promise<string>;
  /** Write bytes to a scratch file and return its path. */
  scratch(name: string, data: Buffer | string): Promise<string>;
  cleanup(): Promise<void>;
}

/**
 * A full stack on a temp DATA_DIR and an in-memory Redis. Pass `dir` to boot a second
 * "process" over the same data (e.g. to prove everything reloads from disk).
 */
export async function createEnv(opts: { dir?: string; env?: Record<string, string> } = {}): Promise<TestEnv> {
  const dir = opts.dir ?? (await mkdtemp(join(tmpdir(), "gifgooder-test-")));
  const config = loadConfig({
    JWT_SECRET: SECRET,
    DATA_DIR: join(dir, "data"),
    PUBLIC_BASE_URL: "http://test.local",
    LOG_LEVEL: "silent",
    FRONTEND_DIR: join(dir, "no-frontend"),
    ...opts.env,
  });
  const redis = new RedisMock() as unknown as RedisClient;
  await redis.flushall();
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
  await catalog.load();
  const jwt = new JwtService(config.jwtSecret);
  const tokens = new TokenStore(redis, jwt);
  const app = createApp({ config, logger, redis, store, catalog, jwt, tokens });
  return {
    dir,
    config,
    redis,
    store,
    catalog,
    jwt,
    tokens,
    app,
    token: async (role) => (await tokens.issue({ sub: `test-${role}`, role })).token,
    scratch: async (name, data) => {
      const path = join(dir, name);
      await writeFile(path, data);
      return path;
    },
    cleanup: async () => {
      redis.disconnect();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

/** Animated GIF of solid-colour frames. */
export async function makeGif(o: { width?: number; height?: number; frames?: number; delay?: number } = {}): Promise<Buffer> {
  const { width = 64, height = 48, frames = 3, delay = 100 } = o;
  const raw = Buffer.alloc(width * height * 4 * frames);
  for (let f = 0; f < frames; f++) {
    for (let i = 0; i < width * height; i++) {
      const p = (f * width * height + i) * 4;
      raw[p] = (f * 90) % 256;
      raw[p + 1] = (f * 40 + 60) % 256;
      raw[p + 2] = 200 - ((f * 50) % 200);
      raw[p + 3] = 255;
    }
  }
  return sharp(raw, { raw: { width, height: height * frames, channels: 4, pageHeight: height } })
    .gif({ delay: Array(frames).fill(delay), loop: 0 })
    .toBuffer();
}

export async function makePng(width = 40, height = 30): Promise<Buffer> {
  return sharp({ create: { width, height, channels: 3, background: "#3a7" } })
    .png()
    .toBuffer();
}

export interface ZipEntry {
  name: string;
  data: Buffer | string;
  deflate?: boolean;
}

/** Minimal zip writer so tests can produce archives archiver would refuse to (e.g. "../" names). */
export function buildZip(entries: ZipEntry[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name);
    const raw = Buffer.from(e.data);
    const body = e.deflate ? deflateRawSync(raw) : raw;
    const crc = crc32(raw);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(e.deflate ? 8 : 0, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(e.deflate ? 8 : 0, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, name, body);
    centrals.push(central, name);
    offset += local.length + name.length + body.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, eocd]);
}
