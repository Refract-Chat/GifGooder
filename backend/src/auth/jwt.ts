import { jwtVerify, SignJWT } from 'jose';
import { z } from 'zod';
import { UnauthorizedError } from '../errors.js';

export type Role = 'user' | 'admin';

export interface TokenClaims {
  jti: string;
  sub: string;
  role: Role;
  iat: number;
  exp?: number;
}

const claimsSchema = z.object({
  jti: z.string().min(1),
  sub: z.string().min(1),
  role: z.enum(['user', 'admin']),
  iat: z.number().int(),
  exp: z.number().int().optional(),
});

const ALG = 'HS256';

export class JwtService {
  private readonly key: Uint8Array;

  constructor(secret: string) {
    this.key = new TextEncoder().encode(secret);
  }

  async sign(claims: TokenClaims): Promise<string> {
    const jwt = new SignJWT({ role: claims.role })
      .setProtectedHeader({ alg: ALG })
      .setSubject(claims.sub)
      .setJti(claims.jti)
      .setIssuedAt(claims.iat);
    if (claims.exp !== undefined) jwt.setExpirationTime(claims.exp);
    return jwt.sign(this.key);
  }

  /** Verify signature, algorithm and expiry. Does not check revocation: see TokenStore. */
  async verify(token: string): Promise<TokenClaims> {
    try {
      const { payload } = await jwtVerify(token, this.key, { algorithms: [ALG] });
      return claimsSchema.parse(payload);
    } catch {
      throw new UnauthorizedError();
    }
  }
}
