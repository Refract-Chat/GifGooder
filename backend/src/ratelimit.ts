import type { RequestHandler } from "express";
import type { Options } from "express-rate-limit";
import { TooManyRequestsError } from "./errors.js";
import { KEYS, type RedisClient } from "./redis.js";

/**
 * Per-token budgets for the admin operations that do heavy work: decoding and transcoding an image,
 * or reading and writing a whole library zip. They bound what one token (a leaked one, or a runaway
 * script) can make the server do; bulk loading belongs in a library import, not thousands of uploads.
 */
export const ADMIN_LIMITS = {
  /** POST /media and PUT /media/:guid/file. */
  uploadsPerMinute: 60,
  /** POST /library/import and GET /library/export, together. */
  libraryZipsPerMinute: 10,
} as const;

/**
 * Options for express-rate-limit: at most `limit` requests a minute per token, counted in memory
 * (one instance, like the search index). For routes behind `authenticate`, after the role check.
 * Over the limit is a 429 in the API's usual error shape, with Retry-After and RateLimit headers.
 */
export function perTokenPerMinute(limit: number, what: string): Partial<Options> {
  return {
    windowMs: 60_000,
    limit,
    keyGenerator: (req) => req.auth?.jti ?? "",
    standardHeaders: "draft-8",
    legacyHeaders: false,
    // Keyed by token, not by address, so the checks on how the client IP is derived don't apply.
    validate: { ip: false, trustProxy: false, xForwardedForHeader: false, forwardedHeader: false },
    handler: (_req, _res, next) => next(new TooManyRequestsError(`Too many ${what} with this token. Try again in a minute.`)),
  };
}

export interface RateLimitOptions {
  /** Namespaces the counters, e.g. "submit". */
  name: string;
  limit: number;
  windowSeconds: number;
}

/**
 * Fixed-window limiter per client IP, counted in Redis so it survives restarts and is shared
 * between instances. Every request counts, including ones that later fail validation.
 * Behind a reverse proxy configure TRUST_PROXY / TRUST_PROXY_IPS, or all clients share the proxy's IP (and one budget).
 */
export function rateLimit(redis: RedisClient, opts: RateLimitOptions): RequestHandler {
  return async (req, res, next) => {
    const key = KEYS.rateLimit(opts.name, req.clientIp);
    const results = await redis.multi().incr(key).ttl(key).exec();
    const count = Number(results?.[0]?.[1] ?? 0);
    let ttl = Number(results?.[1]?.[1] ?? -1);
    if (ttl < 0) {
      // First hit in the window (or a key that lost its expiry): start the clock.
      await redis.expire(key, opts.windowSeconds);
      ttl = opts.windowSeconds;
    }
    res.setHeader("RateLimit-Limit", String(opts.limit));
    res.setHeader("RateLimit-Remaining", String(Math.max(0, opts.limit - count)));
    if (count > opts.limit) {
      res.setHeader("Retry-After", String(ttl));
      throw new TooManyRequestsError(`Too many submissions from your network. Try again in ${Math.ceil(ttl / 60)} minute(s).`);
    }
    next();
  };
}
