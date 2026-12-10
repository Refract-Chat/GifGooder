import type { RequestHandler } from "express";
import { ForbiddenError, UnauthorizedError, UnavailableError } from "../errors.js";
import type { JwtService, Role } from "./jwt.js";
import type { TokenStore } from "./tokenStore.js";

export interface AuthContext {
  jti: string;
  sub: string;
  role: Role;
  exp?: number;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      auth?: AuthContext;
    }
  }
}

const RANK: Record<Role, number> = { user: 1, admin: 2 };

/** Require a valid, unrevoked bearer token. Fails closed with 503 if Redis is unreachable. */
export function authenticate(jwt: JwtService, tokens: TokenStore): RequestHandler {
  return async (req, res, next) => {
    const header = req.headers.authorization ?? "";
    const match = /^Bearer\s+(\S+)$/i.exec(header);
    if (!match) {
      res.setHeader("WWW-Authenticate", "Bearer");
      throw new UnauthorizedError();
    }
    let claims;
    try {
      claims = await jwt.verify(match[1]!);
    } catch (err) {
      res.setHeader("WWW-Authenticate", 'Bearer error="invalid_token"');
      throw err;
    }
    let record;
    try {
      record = await tokens.get(claims.jti);
    } catch {
      throw new UnavailableError("Token store unavailable");
    }
    if (!record) {
      res.setHeader("WWW-Authenticate", 'Bearer error="invalid_token"');
      throw new UnauthorizedError("Token has been revoked or has expired");
    }
    req.auth = { jti: claims.jti, sub: claims.sub, role: claims.role, exp: claims.exp };
    next();
  };
}

/** Allow callers whose role is at least `role` (admin includes user). Must follow `authenticate`. */
export function requireRole(role: Role): RequestHandler {
  return (req, _res, next) => {
    if (!req.auth) throw new UnauthorizedError();
    if (RANK[req.auth.role] < RANK[role]) throw new ForbiddenError();
    next();
  };
}
