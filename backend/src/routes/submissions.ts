import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { requireRole } from '../auth/middleware.js';
import type { Catalog } from '../catalog/catalog.js';
import type { DiskStore } from '../catalog/diskStore.js';
import { approveInput, parseTermsInput, submitInput, toMediaItem, toSubmissionItem } from '../catalog/schema.js';
import { AppError, ValidationError } from '../errors.js';
import { parse } from '../http.js';
import { rateLimit } from '../ratelimit.js';
import type { RedisClient } from '../redis.js';

const guidParam = z.string().uuid();
/** Applied per route (before any body parsing) so unknown paths still 404 for non-admins. */
const admin = requireRole('admin');

export interface PublicSubmissionDeps {
  catalog: Catalog;
  redis: RedisClient;
  store: DiskStore;
  enabled: boolean;
  maxSubmissionBytes: number;
  perHour: number;
}

/**
 * The only unauthenticated write in the API. Anyone may upload an image for review; they get
 * nothing back but an acknowledgement, and can't see, edit or remove it afterwards.
 */
export function publicSubmissionRoutes(deps: PublicSubmissionDeps): Router {
  const upload = multer({
    storage: multer.diskStorage({
      destination: deps.store.uploadsDir,
      filename: (_req, _file, cb) => cb(null, randomUUID()),
    }),
    limits: { fileSize: deps.maxSubmissionBytes, files: 1, fields: 10, fieldSize: 16 * 1024 },
  });

  const r = Router();

  r.get('/submissions/info', (_req, res) => {
    res.json({ enabled: deps.enabled, maxBytes: deps.maxSubmissionBytes, packs: deps.catalog.publicPacks() });
  });

  r.post(
    '/submissions',
    (_req, _res, next) => {
      if (!deps.enabled) throw new AppError(403, 'submissions_disabled', 'Public submissions are turned off');
      next();
    },
    // Before multer, so a throttled client doesn't get to stream its upload to us first.
    rateLimit(deps.redis, { name: 'submit', limit: deps.perHour, windowSeconds: 3600 }),
    upload.single('file'),
    async (req, res) => {
      const file = req.file;
      if (!file) throw new ValidationError('Multipart field "file" is required');
      try {
        const input = parse(submitInput, { ...req.body, terms: parseTermsInput(req.body?.terms) });
        await deps.catalog.addSubmission(input, file.path, file.originalname);
      } finally {
        await rm(file.path, { force: true }); // clean up before responding, not after
      }
      res.status(201).json({ status: 'pending' });
    },
  );

  return r;
}

export interface AdminSubmissionDeps {
  catalog: Catalog;
  store: DiskStore;
  baseUrl: string;
}

/** The review queue (admin only). */
export function adminSubmissionRoutes(deps: AdminSubmissionDeps): Router {
  const { catalog, store } = deps;
  const r = Router();

  r.get('/submissions', admin, (_req, res) => {
    const submissions = catalog.listSubmissions().map(toSubmissionItem);
    res.json({ submissions, total: submissions.length });
  });

  // Previews need the bearer token, so the admin UI fetches them as blobs rather than via <img src>.
  for (const [kind, file] of [
    ['media', 'media.webp'],
    ['thumb', 'thumb.webp'],
  ] as const) {
    r.get(`/submissions/:guid/${kind}`, admin, (req, res, next) => {
      const guid = parse(guidParam, req.params.guid);
      catalog.getSubmission(guid);
      res.sendFile(
        `${guid}/${file}`,
        {
          root: store.submissionsDir,
          headers: { 'Content-Type': 'image/webp', 'Cache-Control': 'private, max-age=3600', 'X-Content-Type-Options': 'nosniff' },
        },
        (err) => err && next(err),
      );
    });
  }

  r.post('/submissions/:guid/approve', admin, async (req, res) => {
    const guid = parse(guidParam, req.params.guid);
    const input = parse(approveInput, { ...req.body, terms: parseTermsInput(req.body?.terms) });
    res.json(toMediaItem(await catalog.approveSubmission(guid, input), deps.baseUrl));
  });

  r.delete('/submissions/:guid', admin, async (req, res) => {
    await catalog.rejectSubmission(parse(guidParam, req.params.guid));
    res.status(204).end();
  });

  return r;
}
