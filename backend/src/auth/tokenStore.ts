import { randomUUID } from "node:crypto";
import { KEYS, type RedisClient } from "../redis.js";
import type { JwtService, Role, TokenClaims } from "./jwt.js";

export interface TokenRecord {
  jti: string;
  sub: string;
  role: Role;
  label?: string;
  iat: number;
  exp?: number;
}

export interface IssueOptions {
  sub: string;
  role: Role;
  label?: string;
  /** Lifetime in seconds; omit for a token that never expires (until revoked). */
  ttlSeconds?: number;
}

/**
 * Tokens are JWTs, but a token is only honoured while its record exists in Redis,
 * which is what makes them revocable and listable.
 */
export class TokenStore {
  constructor(
    private readonly redis: RedisClient,
    private readonly jwt: JwtService,
  ) {}

  async issue(opts: IssueOptions): Promise<{ token: string; record: TokenRecord }> {
    const iat = Math.floor(Date.now() / 1000);
    const exp = opts.ttlSeconds ? iat + opts.ttlSeconds : undefined;
    const record: TokenRecord = { jti: randomUUID(), sub: opts.sub, role: opts.role, label: opts.label, iat, exp };
    const claims: TokenClaims = { jti: record.jti, sub: record.sub, role: record.role, iat, exp };
    const token = await this.jwt.sign(claims);

    const pipeline = this.redis.pipeline();
    if (opts.ttlSeconds) pipeline.set(KEYS.token(record.jti), JSON.stringify(record), "EX", opts.ttlSeconds);
    else pipeline.set(KEYS.token(record.jti), JSON.stringify(record));
    pipeline.sadd(KEYS.tokens, record.jti);
    await pipeline.exec();
    return { token, record };
  }

  async get(jti: string): Promise<TokenRecord | null> {
    const raw = await this.redis.get(KEYS.token(jti));
    return raw ? (JSON.parse(raw) as TokenRecord) : null;
  }

  /** Returns false when the token was unknown (or already expired). */
  async revoke(jti: string): Promise<boolean> {
    const results = await this.redis.pipeline().del(KEYS.token(jti)).srem(KEYS.tokens, jti).exec();
    return Number(results?.[0]?.[1] ?? 0) > 0;
  }

  /** Live tokens, oldest first. Expired entries are pruned from the index as a side effect. */
  async list(): Promise<TokenRecord[]> {
    const jtis = await this.redis.smembers(KEYS.tokens);
    if (jtis.length === 0) return [];
    const raws = await this.redis.mget(...jtis.map(KEYS.token));
    const live: TokenRecord[] = [];
    const stale: string[] = [];
    raws.forEach((raw, i) => (raw ? live.push(JSON.parse(raw) as TokenRecord) : stale.push(jtis[i]!)));
    if (stale.length) await this.redis.srem(KEYS.tokens, ...stale);
    return live.sort((a, b) => a.iat - b.iat);
  }
}
