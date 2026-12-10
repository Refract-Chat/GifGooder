import { Redis } from "ioredis";

/** The subset of ioredis we use; lets tests pass ioredis-mock. */
export type RedisClient = Redis;

export function createRedis(url: string): RedisClient {
  return new Redis(url, { maxRetriesPerRequest: 3, enableReadyCheck: true });
}

export const KEYS = {
  token: (jti: string) => `gg:token:${jti}`,
  tokens: "gg:tokens",
  /** hash: guid -> MediaRecord JSON */
  media: "gg:media",
  /** hash: media name -> guid */
  ref: "gg:ref",
  rateLimit: (name: string, key: string) => `gg:rl:${name}:${key}`,
} as const;
