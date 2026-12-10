import { Router } from 'express';
import { requireRole } from '../auth/middleware.js';
import type { Catalog } from '../catalog/catalog.js';
import { createPackInput, slug, updatePackInput } from '../catalog/schema.js';
import { parse } from '../http.js';

/** Applied per route (before any body parsing) so unknown paths still 404 for non-admins. */
const admin = requireRole('admin');

/** Pack listing is open to any user, NSFW flag included, so callers can see what they are filtering. */
export function packRoutes(catalog: Catalog): { read: Router; write: Router } {
  const read = Router();
  read.get('/packs', (_req, res) => {
    res.json({ packs: catalog.listPacks() });
  });

  const write = Router();
  write.post('/packs', admin, async (req, res) => {
    res.status(201).json(await catalog.createPack(parse(createPackInput, req.body)));
  });
  write.patch('/packs/:pack', admin, async (req, res) => {
    const id = parse(slug, req.params.pack);
    res.json(await catalog.updatePack(id, parse(updatePackInput, req.body)));
  });
  write.delete('/packs/:pack', admin, async (req, res) => {
    await catalog.deletePack(parse(slug, req.params.pack));
    res.status(204).end();
  });

  return { read, write };
}
