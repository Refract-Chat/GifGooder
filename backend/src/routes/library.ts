import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import { Router } from "express";
import rateLimit from "express-rate-limit";
import multer from "multer";
import { requireRole } from "../auth/middleware.js";
import type { Catalog } from "../catalog/catalog.js";
import type { DiskStore } from "../catalog/diskStore.js";
import { exportQuery } from "../catalog/schema.js";
import { ValidationError } from "../errors.js";
import { parse } from "../http.js";
import { stageLibraryFromZip, type ImportLimits } from "../library/importLibrary.js";
import { ADMIN_LIMITS, perTokenPerMinute } from "../ratelimit.js";

/** Applied per route (before any body parsing) so unknown paths still 404 for non-admins. */
const admin = requireRole("admin");

export interface LibraryRouteDeps {
  catalog: Catalog;
  store: DiskStore;
  maxImportBytes: number;
  importLimits: ImportLimits;
  /** Where items from a schema 1 zip (no packs) are imported to. */
  defaultPack: string;
}

/** Whole-library zip export and import (admin). */
export function libraryRoutes(deps: LibraryRouteDeps): Router {
  const { catalog, store } = deps;
  const upload = multer({
    storage: multer.diskStorage({
      destination: store.uploadsDir,
      filename: (_req, _file, cb) => cb(null, randomUUID()),
    }),
    limits: { fileSize: deps.maxImportBytes, files: 1, fields: 5 },
  });
  // One budget for imports and exports; before multer, so a request over it is refused unread.
  const zipLimit = rateLimit(perTokenPerMinute(ADMIN_LIMITS.libraryZipsPerMinute, "library imports and exports"));

  const r = Router();

  r.post("/library/import", admin, zipLimit, upload.single("file"), async (req, res) => {
    const file = req.file;
    if (!file) throw new ValidationError('Multipart field "file" is required');
    const overwrite = req.query.overwrite === "true";
    let stageDir: string | undefined;
    let result;
    try {
      const staged = await stageLibraryFromZip(file.path, store, deps.importLimits, deps.defaultPack);
      stageDir = staged.dir;
      result = await catalog.installStaged(staged, { overwrite });
    } finally {
      await rm(file.path, { force: true });
      if (stageDir) await rm(stageDir, { recursive: true, force: true }); // leftovers after skips/failures
    }
    res.status(201).json(result);
  });

  r.get("/library/export", admin, zipLimit, async (req, res) => {
    const { pack } = parse(exportQuery, req.query);
    const zip = await catalog.exportLibrary(pack);
    const stamp = new Date().toISOString().slice(0, 10);
    res.setHeader("Content-Type", "application/zip");
    res.setHeader("Content-Disposition", `attachment; filename="gifgooder-library-${stamp}.zip"`);
    try {
      await pipeline(zip, res);
    } catch {
      res.destroy(); // client went away or a file vanished mid-stream; the zip would be truncated
    }
  });

  return r;
}
