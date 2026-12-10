import { Router } from 'express';

export function authRoutes(): Router {
  const r = Router();
  r.get('/auth/me', (req, res) => {
    const { sub, role, jti, exp } = req.auth!;
    res.json({ sub, role, jti, expiresAt: exp ? new Date(exp * 1000).toISOString() : null });
  });
  return r;
}
