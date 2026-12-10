import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import { Router } from "express";
import rateLimit from "express-rate-limit";
import multer from "multer";
import { z } from "zod";
import type { Catalog } from "../catalog/catalog.js";
import { createMediaInput, parseTermsInput, toMediaItem, updateMediaInput } from "../catalog/schema.js";
import { ValidationError } from "../errors.js";
import { requireRole } from "../auth/middleware.js";
import { parse } from "../http.js";
import { ADMIN_LIMITS, perTokenPerMinute } from "../ratelimit.js";

const guidParam = z.string().uuid();
/** Applied per route (before any body parsing) so unknown paths still 404 for non-admins. */
const admin = requireRole("admin");

export interface MediaRouteDeps {
  catalog: Catalog;
  baseUrl: string;
  uploadsDir: string;
  maxUploadBytes: number;
}

export function mediaRoutes(deps: MediaRouteDeps): { read: Router; write: Router } {
  const { catalog, baseUrl } = deps;
  const upload = multer({
    storage: multer.diskStorage({
      destination: deps.uploadsDir,
      filename: (_req, _file, cb) => cb(null, randomUUID()),
    }),
    limits: { fileSize: deps.maxUploadBytes, files: 1, fields: 20, fieldSize: 64 * 1024 },
  });
  // Before multer, so a request over the limit is refused before its body is read.
  const uploadLimit = rateLimit(perTokenPerMinute(ADMIN_LIMITS.uploadsPerMinute, "uploads"));

  const read = Router();
  read.get("/media/:guid", async (req, res) => {
    const guid = parse(guidParam, req.params.guid);
    res.json(toMediaItem(await catalog.getMedia(guid), baseUrl));
  });

  const write = Router();

  write.post("/media", admin, uploadLimit, upload.single("file"), async (req, res) => {
    const file = req.file;
    if (!file) throw new ValidationError('Multipart field "file" is required');
    let record;
    try {
      const input = parse(createMediaInput, { ...req.body, terms: parseTermsInput(req.body?.terms) });
      record = await catalog.addMedia(input, file.path);
    } finally {
      await rm(file.path, { force: true }); // clean up before responding, not after
    }
    res.status(201).json(toMediaItem(record, baseUrl));
  });

  write.patch("/media/:guid", admin, async (req, res) => {
    const guid = parse(guidParam, req.params.guid);
    const patch = parse(updateMediaInput, req.body);
    res.json(toMediaItem(await catalog.updateMedia(guid, patch), baseUrl));
  });

  write.put("/media/:guid/file", admin, uploadLimit, upload.single("file"), async (req, res) => {
    const file = req.file;
    if (!file) throw new ValidationError('Multipart field "file" is required');
    let record;
    try {
      const guid = parse(guidParam, req.params.guid);
      record = await catalog.replaceMediaFile(guid, file.path);
    } finally {
      await rm(file.path, { force: true });
    }
    res.json(toMediaItem(record, baseUrl));
  });

  write.delete("/media/:guid", admin, async (req, res) => {
    await catalog.deleteMedia(parse(guidParam, req.params.guid));
    res.status(204).end();
  });

  return { read, write };
}
