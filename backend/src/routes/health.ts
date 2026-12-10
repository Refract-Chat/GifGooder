import { Router } from "express";
import type { RedisClient } from "../redis.js";

export function healthRoutes(redis: RedisClient): Router {
  const r = Router();
  r.get("/healthz", async (_req, res) => {
    try {
      await redis.ping();
      res.json({ status: "ok" });
    } catch {
      res.status(503).json({ status: "unavailable", redis: "down" });
    }
  });
  return r;
}
