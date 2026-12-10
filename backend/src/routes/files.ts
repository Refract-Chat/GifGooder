import type { NextFunction, Request, Response } from "express";
import { Router } from "express";
import type { DiskStore } from "../catalog/diskStore.js";
import { SLUG_RE } from "../catalog/schema.js";
import { NotFoundError } from "../errors.js";

const FILE_RE = /^[a-z0-9][a-z0-9_-]{0,63}(\.thumb)?\.webp$/;

/**
 * Public media delivery. Only whitelisted `<pack>/<name>[.thumb].webp` files in the library are
 * reachable, never arbitrary paths under DATA_DIR, and never anything awaiting review (those live
 * elsewhere). Media is effectively never replaced, so a day of caching plus ETag revalidation is enough.
 *
 * The flat `/media-files/<name>.webp` form is kept for URLs handed out before packs existed. It serves
 * from the default pack.
 */
export function fileRoutes(store: DiskStore, defaultPack: string): Router {
  const r = Router();
  const send = (pack: string, file: string, _req: Request, res: Response, next: NextFunction) => {
    if (!SLUG_RE.test(pack) || !FILE_RE.test(file)) throw new NotFoundError();
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.sendFile(
      file,
      {
        root: store.packDir(pack),
        dotfiles: "deny",
        maxAge: "1d",
        headers: { "X-Content-Type-Options": "nosniff" },
      },
      (err) => {
        if (!err) return;
        const code = (err as NodeJS.ErrnoException).code;
        next(code === "ENOENT" || code === "ENOTDIR" ? new NotFoundError() : err);
      },
    );
  };
  r.get("/media-files/:pack/:file", (req, res, next) => send(req.params.pack, req.params.file, req, res, next));
  r.get("/media-files/:file", (req, res, next) => send(defaultPack, req.params.file, req, res, next));
  return r;
}
