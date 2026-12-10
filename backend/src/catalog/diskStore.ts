import { randomUUID } from "node:crypto";
import { copyFile, mkdir, readdir, readFile, rename, rm } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { NotFoundError } from "../errors.js";
import { pathExists, writeFileAtomic } from "../util/fs.js";
import {
  diskMediaMetaSchema,
  newPackInfo,
  packInfoSchema,
  SLUG_RE,
  submissionMetaSchema,
  type DiskMediaMeta,
  type MediaMeta,
  type PackInfo,
  type SubmissionMeta,
} from "./schema.js";

const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** The files an item has in its pack directory: `<name>.webp`, `<name>.thumb.webp` and `<name>.json`. */
const MEDIA_FILE_RE = /^[a-z0-9][a-z0-9_-]{0,63}\.(webp|thumb\.webp|json)$/;

/**
 * `name` as a path inside `dir`, refusing anything that would resolve elsewhere. Every path built from
 * a pack id, item name or submission id goes through here, after the id itself has been checked
 * against its pattern: the patterns define what a valid id is, and this makes sure no id, valid or
 * not, can reach outside DATA_DIR.
 */
export function inside(dir: string, name: string): string {
  const base = resolve(dir);
  const path = resolve(base, name);
  if (!path.startsWith(base + sep)) throw new Error(`refusing a path outside ${base}: "${name}"`);
  return path;
}

export interface MediaFiles {
  media: Buffer;
  thumb: Buffer;
}

export interface ScanProblem {
  path: string;
  reason: string;
}

/** A sidecar as read from disk, with the pack it lives in (the directory name). */
export type ScannedMedia = DiskMediaMeta & { pack: string };

export interface PackScan {
  packs: PackInfo[];
  items: ScannedMedia[];
  /** Packs whose pack.json is unreadable. They are left alone and their items are not loaded. */
  brokenPacks: string[];
  problems: ScanProblem[];
}

/**
 * Plain filesystem access to `DATA_DIR`. This is the source of truth; everything
 * else (Redis cache, search index) is derived from what is read here.
 *
 *   <dataDir>/media/<pack>/pack.json                                        pack metadata
 *   <dataDir>/media/<pack>/<name>.{webp,thumb.webp,json}                    the library
 *   <dataDir>/submissions/<guid>/{media.webp,thumb.webp,submission.json}    awaiting review
 *   <dataDir>/.tmp/                                                         staging (same filesystem => atomic renames)
 *
 * The pack a media item belongs to is its directory, not a field in its sidecar, so moving an item
 * between packs is a move of files and can't leave the two disagreeing.
 * `media/<pack>/` is laid out exactly like the pack folders of an export zip.
 */
export class DiskStore {
  readonly mediaDir: string;
  readonly submissionsDir: string;
  readonly tmpDir: string;

  constructor(readonly dataDir: string) {
    this.mediaDir = join(dataDir, "media");
    this.submissionsDir = join(dataDir, "submissions");
    this.tmpDir = join(dataDir, ".tmp");
  }

  /** Create directories and clear leftovers from any interrupted operation. */
  async init(): Promise<void> {
    await mkdir(this.mediaDir, { recursive: true });
    await mkdir(this.submissionsDir, { recursive: true });
    await rm(this.tmpDir, { recursive: true, force: true });
    await mkdir(join(this.tmpDir, "uploads"), { recursive: true });
  }

  get uploadsDir(): string {
    return join(this.tmpDir, "uploads");
  }

  /** A fresh directory under `.tmp` shaped like an export zip, for staging an import. */
  async newStagingDir(): Promise<string> {
    const dir = join(this.tmpDir, `stage-${randomUUID()}`);
    await mkdir(join(dir, "media"), { recursive: true });
    return dir;
  }

  // ---- packs ----

  packDir(pack: string): string {
    if (!SLUG_RE.test(pack)) throw new Error(`invalid pack id "${pack}"`);
    return inside(this.mediaDir, pack);
  }

  /**
   * Read every pack directory and its sidecars. A directory with no `pack.json` gets one written.
   * Anything unreadable is reported in `problems` and skipped.
   */
  async scanPacks(): Promise<PackScan> {
    const packs: PackInfo[] = [];
    const items: ScannedMedia[] = [];
    const problems: ScanProblem[] = [];
    const brokenPacks: string[] = [];

    const entries = await readdir(this.mediaDir, { withFileTypes: true });
    const loose = entries.filter((e) => !e.isDirectory()).length;
    if (loose) {
      problems.push({
        path: this.mediaDir,
        reason: `${loose} file(s) directly in media/ are not in a pack and were skipped; move them into media/<pack>/`,
      });
    }

    for (const dir of entries
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .sort()) {
      const path = join(this.mediaDir, dir);
      if (!SLUG_RE.test(dir)) {
        problems.push({ path, reason: "directory name is not a valid pack id" });
        continue;
      }

      const infoPath = join(path, "pack.json");
      let info: PackInfo;
      if (await pathExists(infoPath)) {
        try {
          info = packInfoSchema.parse(JSON.parse(await readFile(infoPath, "utf8")));
        } catch (err) {
          problems.push({ path: infoPath, reason: `pack.json is unreadable (${(err as Error).message}); its items were not loaded` });
          brokenPacks.push(dir);
          continue;
        }
        if (info.id !== dir) {
          problems.push({ path: infoPath, reason: `id "${info.id}" does not match its directory; using "${dir}"` });
          info = { ...info, id: dir };
        }
      } else {
        info = newPackInfo(dir);
        await this.writePackInfo(info);
      }
      packs.push(info);

      for (const file of (await readdir(path)).filter((f) => f.endsWith(".json") && f !== "pack.json").sort()) {
        const sidecar = join(path, file);
        try {
          const meta = diskMediaMetaSchema.parse(JSON.parse(await readFile(sidecar, "utf8")));
          if (`${meta.name}.json` !== file) throw new Error(`name "${meta.name}" does not match file name`);
          for (const f of [`${meta.name}.webp`, `${meta.name}.thumb.webp`]) {
            if (!(await pathExists(join(path, f)))) throw new Error(`missing ${f}`);
          }
          items.push({ ...meta, pack: dir });
        } catch (err) {
          problems.push({ path: sidecar, reason: (err as Error).message });
        }
      }
    }
    return { packs, items, brokenPacks, problems };
  }

  async writePackInfo(info: PackInfo): Promise<void> {
    await mkdir(this.packDir(info.id), { recursive: true });
    await writeFileAtomic(join(this.packDir(info.id), "pack.json"), JSON.stringify(info, null, 2) + "\n");
  }

  /** Remove a pack's directory. The caller has checked that it holds no items. */
  async deletePackDir(pack: string): Promise<void> {
    await rm(this.packDir(pack), { recursive: true, force: true });
  }

  // ---- library media ----

  /** One of an item's files (`<name>.webp`, `<name>.thumb.webp` or `<name>.json`) in its pack. */
  mediaPath(pack: string, file: string): string {
    if (!MEDIA_FILE_RE.test(file)) throw new Error(`invalid media file name "${file}"`);
    return inside(this.packDir(pack), file);
  }

  async mediaExists(pack: string, name: string): Promise<boolean> {
    return pathExists(this.mediaPath(pack, `${name}.json`));
  }

  async readMeta(pack: string, name: string): Promise<DiskMediaMeta> {
    try {
      return diskMediaMetaSchema.parse(JSON.parse(await readFile(this.mediaPath(pack, `${name}.json`), "utf8")));
    } catch {
      throw new NotFoundError(`Media "${name}" not found`);
    }
  }

  /** Sidecars hold the portable metadata and the guid. The pack is the directory, so it is never written here. */
  async writeMeta(pack: string, meta: MediaMeta | DiskMediaMeta): Promise<void> {
    await mkdir(this.packDir(pack), { recursive: true });
    const sidecar = diskMediaMetaSchema.parse(meta);
    await writeFileAtomic(this.mediaPath(pack, `${sidecar.name}.json`), JSON.stringify(sidecar, null, 2) + "\n");
  }

  /** Write images first, sidecar last: a sidecar on disk implies a complete item. */
  async writeMedia(pack: string, meta: MediaMeta, files: MediaFiles): Promise<void> {
    await mkdir(this.packDir(pack), { recursive: true });
    await writeFileAtomic(this.mediaPath(pack, `${meta.name}.webp`), files.media);
    await writeFileAtomic(this.mediaPath(pack, `${meta.name}.thumb.webp`), files.thumb);
    await this.writeMeta(pack, meta);
  }

  async deleteMedia(pack: string, name: string): Promise<void> {
    // Sidecar first so a crash leaves orphan images (ignored) rather than a broken item.
    await rm(this.mediaPath(pack, `${name}.json`), { force: true });
    await rm(this.mediaPath(pack, `${name}.webp`), { force: true });
    await rm(this.mediaPath(pack, `${name}.thumb.webp`), { force: true });
  }

  /**
   * Copy an item into another pack, then remove it from the old one. Copying keeps the item whole if
   * the process dies part-way: the worst case is the same guid in two packs, which the next load repairs.
   */
  async moveMedia(from: string, to: string, meta: MediaMeta): Promise<void> {
    await mkdir(this.packDir(to), { recursive: true });
    for (const file of [`${meta.name}.webp`, `${meta.name}.thumb.webp`]) {
      await copyFile(this.mediaPath(from, file), this.mediaPath(to, file));
    }
    await this.writeMeta(to, meta);
    await this.deleteMedia(from, meta.name);
  }

  /** Move one staged item (staged under `media/<pack>/`) into the library. Rename replaces atomically. Sidecar last. */
  async installFromStage(stageDir: string, pack: string, name: string): Promise<void> {
    await mkdir(this.packDir(pack), { recursive: true });
    for (const ext of ["webp", "thumb.webp", "json"]) {
      await rename(join(stageDir, "media", pack, `${name}.${ext}`), this.mediaPath(pack, `${name}.${ext}`));
    }
  }

  // ---- submissions (awaiting review; not part of the library) ----

  submissionDir(guid: string): string {
    if (!GUID_RE.test(guid)) throw new Error(`invalid submission id "${guid}"`);
    return inside(this.submissionsDir, guid);
  }

  submissionPath(guid: string, file: "media.webp" | "thumb.webp" | "submission.json"): string {
    return join(this.submissionDir(guid), file);
  }

  async scanSubmissions(): Promise<{ items: SubmissionMeta[]; problems: ScanProblem[] }> {
    const items: SubmissionMeta[] = [];
    const problems: ScanProblem[] = [];
    for (const entry of await readdir(this.submissionsDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || !GUID_RE.test(entry.name)) continue;
      const dir = join(this.submissionsDir, entry.name);
      try {
        const meta = submissionMetaSchema.parse(JSON.parse(await readFile(join(dir, "submission.json"), "utf8")));
        if (meta.guid !== entry.name) throw new Error("guid does not match directory");
        for (const f of ["media.webp", "thumb.webp"]) {
          if (!(await pathExists(join(dir, f)))) throw new Error(`missing ${f}`);
        }
        items.push(meta);
      } catch (err) {
        problems.push({ path: dir, reason: (err as Error).message });
        // No sidecar means the write never finished and was never acknowledged, so drop it.
        if (!(await pathExists(join(dir, "submission.json")))) await rm(dir, { recursive: true, force: true });
      }
    }
    return { items, problems };
  }

  /** Images first, sidecar last: a sidecar on disk implies a complete submission. */
  async writeSubmission(meta: SubmissionMeta, files: MediaFiles): Promise<void> {
    await mkdir(this.submissionDir(meta.guid), { recursive: true });
    try {
      await writeFileAtomic(this.submissionPath(meta.guid, "media.webp"), files.media);
      await writeFileAtomic(this.submissionPath(meta.guid, "thumb.webp"), files.thumb);
      await writeFileAtomic(this.submissionPath(meta.guid, "submission.json"), JSON.stringify(meta, null, 2) + "\n");
    } catch (err) {
      await rm(this.submissionDir(meta.guid), { recursive: true, force: true });
      throw err;
    }
  }

  async deleteSubmission(guid: string): Promise<void> {
    await rm(this.submissionDir(guid), { recursive: true, force: true });
  }

  /**
   * Copy a submission's images into a pack under their final name, write the sidecar, then remove the
   * submission. Copying (not moving) means a crash part-way leaves the submission intact to be reviewed
   * again; stray images without a sidecar are ignored and overwritten.
   */
  async promoteSubmission(guid: string, pack: string, meta: MediaMeta): Promise<void> {
    await mkdir(this.packDir(pack), { recursive: true });
    await copyFile(this.submissionPath(guid, "media.webp"), this.mediaPath(pack, `${meta.name}.webp`));
    await copyFile(this.submissionPath(guid, "thumb.webp"), this.mediaPath(pack, `${meta.name}.thumb.webp`));
    await this.writeMeta(pack, meta);
    await this.deleteSubmission(guid);
  }
}
