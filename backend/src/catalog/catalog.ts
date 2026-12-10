import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import type { Logger } from "pino";
import { AppError, ConflictError, NotFoundError, ValidationError } from "../errors.js";
import { snapshotLibrary, zipSnapshot } from "../library/exportLibrary.js";
import type { StagedLibrary } from "../library/importLibrary.js";
import { writeFileAtomic } from "../util/fs.js";
import { KeyedMutex } from "../util/mutex.js";
import { Gate } from "../util/semaphore.js";
import { slugify } from "../util/slug.js";
import type { DiskStore } from "./diskStore.js";
import type { MetaCache } from "./metaCache.js";
import {
  newPackInfo,
  normalizeTerms,
  type ApproveInput,
  type CreateMediaInput,
  type CreatePackInput,
  type MediaMeta,
  type MediaRecord,
  type PackInfo,
  type PackItem,
  type SearchQuery,
  type SubmissionMeta,
  type SubmitInput,
  type UpdateMediaInput,
  type UpdatePackInput,
} from "./schema.js";
import type { SearchIndex } from "./searchIndex.js";
import type { Transcoder, TranscodeResult } from "./transcode.js";

export interface CatalogDeps {
  store: DiskStore;
  cache: MetaCache;
  index: SearchIndex;
  transcoder: Transcoder;
  logger: Logger;
  /** New submissions are refused once this many are waiting for review. */
  maxPendingSubmissions: number;
  /** The pack used when none is named. It always exists and can't be deleted. */
  defaultPack: string;
}

export interface LoadReport {
  packs: number;
  media: number;
  submissions: number;
  skipped: number;
}

/** A search as the catalog takes it. Callers that don't filter by pack can leave the filters out. */
export type SearchInput = Pick<SearchQuery, "q" | "limit" | "pos"> & Partial<Pick<SearchQuery, "include_nsfw" | "packs" | "exclude_packs">>;

export interface SearchPage {
  results: MediaRecord[];
  total: number;
  next: string | null;
}

export interface ImportResult {
  imported: number;
  replaced: number;
  /** `<pack>/<name>` for items that already existed and were left alone (only when not overwriting). */
  skipped: string[];
  /** Packs that did not exist before this import. */
  packsCreated: number;
}

const sha256 = (buf: Buffer) => createHash("sha256").update(buf).digest("hex");
const now = () => new Date().toISOString();

/** Every change to the library takes this lock. Names are unique within a pack, not across the library. */
const LIBRARY = "library";

/**
 * The one place that changes catalog state. Every mutation goes disk -> Redis cache ->
 * search index, serialised, so the three views can't drift apart.
 */
export class Catalog {
  private readonly store: DiskStore;
  private readonly cache: MetaCache;
  private readonly index: SearchIndex;
  private readonly transcoder: Transcoder;
  private readonly log: Logger;
  private readonly locks = new KeyedMutex();
  private readonly maxPending: number;
  readonly defaultPack: string;
  /** Packs by id. Disk is the source of truth; this is the copy search filters against. */
  private packs = new Map<string, PackInfo>();
  /** Items per pack, kept in step with every change. */
  private counts = new Map<string, number>();
  /** Pending submissions, by guid. Disk is the source of truth; admin-only, so no Redis copy. */
  private submissions = new Map<string, SubmissionMeta>();
  /** Anonymous uploads trigger image decoding, so bound how many run at once and how many queue. */
  private readonly submissionGate = new Gate(2, 8);

  constructor(deps: CatalogDeps) {
    this.store = deps.store;
    this.cache = deps.cache;
    this.index = deps.index;
    this.transcoder = deps.transcoder;
    this.log = deps.logger;
    this.maxPending = deps.maxPendingSubmissions;
    this.defaultPack = deps.defaultPack;
  }

  // ---- startup ----

  /** Scan disk, repair guids, and rebuild the Redis cache and search index from scratch. */
  async load(): Promise<LoadReport> {
    await this.store.init();
    let skipped = 0;

    const scan = await this.store.scanPacks();
    for (const p of scan.problems) {
      this.log.warn({ path: p.path, reason: p.reason }, "skipped on load");
      skipped++;
    }
    this.packs = new Map(scan.packs.map((p) => [p.id, p]));
    // Created only if the directory is absent or was never a pack. A broken pack.json is never overwritten.
    if (!this.packs.has(this.defaultPack) && !scan.brokenPacks.includes(this.defaultPack)) {
      const info = { ...newPackInfo(this.defaultPack), name: "Default" };
      await this.store.writePackInfo(info);
      this.packs.set(info.id, info);
    }

    this.counts = new Map();
    const records: MediaRecord[] = [];
    const seenGuids = new Set<string>();
    for (const meta of scan.items) {
      let guid = meta.guid;
      if (!guid || seenGuids.has(guid)) {
        if (guid) this.log.warn({ pack: meta.pack, name: meta.name, guid }, "duplicate guid on disk; assigning a new one");
        guid = randomUUID();
        await this.store.writeMeta(meta.pack, { ...meta, guid });
      }
      seenGuids.add(guid);
      records.push({ ...meta, guid });
      this.bump(meta.pack, 1);
    }

    const pending = await this.store.scanSubmissions();
    for (const p of pending.problems) {
      this.log.warn({ path: p.path, reason: p.reason }, "skipping submission");
      skipped++;
    }
    this.submissions = new Map(pending.items.map((m) => [m.guid, m]));

    await this.cache.replaceAll(records);
    this.index.rebuild(records);
    return { packs: this.packs.size, media: records.length, submissions: this.submissions.size, skipped };
  }

  // ---- reads ----

  async search(q: SearchInput): Promise<SearchPage> {
    const packs = this.visiblePacks(q);
    const { guids, total } = this.index.search({ q: q.q, limit: q.limit, offset: q.pos, packs });
    const results = await this.cache.getMany(guids);
    const end = q.pos + q.limit;
    return { results, total, next: end < total ? String(end) : null };
  }

  /**
   * Packs a search may draw from. NSFW packs need the caller to ask for them, and are never included
   * just because they are named in `packs`. Unknown ids match nothing.
   */
  private visiblePacks(q: SearchInput): Set<string> {
    const visible = new Set<string>();
    const only = q.packs ?? [];
    const never = q.exclude_packs ?? [];
    for (const p of this.packs.values()) {
      if (p.nsfw && !q.include_nsfw) continue;
      if (only.length && !only.includes(p.id)) continue;
      if (never.includes(p.id)) continue;
      visible.add(p.id);
    }
    return visible;
  }

  async getMedia(guid: string): Promise<MediaRecord> {
    const record = await this.cache.get(guid);
    if (!record) throw new NotFoundError(`Media "${guid}" not found`);
    return record;
  }

  listPacks(): PackItem[] {
    return [...this.packs.values()].sort(byId).map((p) => ({ ...p, count: this.counts.get(p.id) ?? 0 }));
  }

  /** The packs a public submitter may suggest: sfw only. */
  publicPacks(): { id: string; name: string }[] {
    return [...this.packs.values()]
      .filter((p) => !p.nsfw)
      .sort(byId)
      .map((p) => ({ id: p.id, name: p.name }));
  }

  // ---- packs ----

  async createPack(input: CreatePackInput): Promise<PackItem> {
    return this.locks.run(LIBRARY, async () => {
      if (this.packs.has(input.id)) throw new ConflictError(`Pack "${input.id}" already exists`);
      const ts = now();
      const info: PackInfo = { schema: 1, ...input, createdAt: ts, updatedAt: ts };
      await this.store.writePackInfo(info);
      this.packs.set(info.id, info);
      this.counts.set(info.id, 0);
      return { ...info, count: 0 };
    });
  }

  /** The id is the directory and can't change. Toggling `nsfw` takes effect on the next search. */
  async updatePack(id: string, patch: UpdatePackInput): Promise<PackItem> {
    return this.locks.run(LIBRARY, async () => {
      const current = this.requirePack(id);
      const info: PackInfo = { ...current, ...patch, updatedAt: now() };
      await this.store.writePackInfo(info);
      this.packs.set(id, info);
      return { ...info, count: this.counts.get(id) ?? 0 };
    });
  }

  /** Only empty packs can be deleted, so no item is ever orphaned. The default pack is permanent. */
  async deletePack(id: string): Promise<void> {
    await this.locks.run(LIBRARY, async () => {
      this.requirePack(id);
      if (id === this.defaultPack) throw new ConflictError("The default pack cannot be deleted");
      if ((this.counts.get(id) ?? 0) > 0) {
        throw new ConflictError(`Pack "${id}" still holds media; move or delete its items first`);
      }
      await this.store.deletePackDir(id);
      this.packs.delete(id);
      this.counts.delete(id);
    });
  }

  private requirePack(id: string): PackInfo {
    const p = this.packs.get(id);
    if (!p) throw new NotFoundError(`Pack "${id}" not found`);
    return p;
  }

  private bump(pack: string, delta: number): void {
    this.counts.set(pack, (this.counts.get(pack) ?? 0) + delta);
  }

  // ---- library import / export ----

  /**
   * Build a zip of the library, or of the named packs. Metadata is snapshotted under the lock; bytes
   * stream afterwards.
   */
  async exportLibrary(packs: string[] = []) {
    const snapshot = await this.locks.run(LIBRARY, () => snapshotLibrary(this.store, packs));
    return zipSnapshot(snapshot);
  }

  /**
   * Merge a validated staging dir (from importLibrary) into the library. Every new item gets a fresh
   * guid. Items whose pack and name already exist are skipped, or with `overwrite` replaced while
   * keeping the guid they already had, so references held by clients stay valid. Existing packs keep
   * their metadata unless `overwrite` is set.
   */
  async installStaged(staged: StagedLibrary, opts: { overwrite: boolean }): Promise<ImportResult> {
    return this.locks.run(LIBRARY, async () => {
      const result: ImportResult = { imported: 0, replaced: 0, skipped: [], packsCreated: 0 };

      const incoming = new Map<string, PackInfo>();
      for (const p of staged.packs) if (!this.packs.has(p.id) || opts.overwrite) incoming.set(p.id, p);
      for (const item of staged.items) {
        if (!this.packs.has(item.pack) && !incoming.has(item.pack)) incoming.set(item.pack, newPackInfo(item.pack));
      }
      for (const info of incoming.values()) {
        if (!this.packs.has(info.id)) result.packsCreated++;
        await this.store.writePackInfo(info);
        this.packs.set(info.id, info);
        this.counts.set(info.id, this.counts.get(info.id) ?? 0);
      }

      const records: MediaRecord[] = [];
      for (const item of staged.items) {
        const { pack, ...portable } = item;
        const exists = await this.store.mediaExists(pack, portable.name);
        if (exists && !opts.overwrite) {
          result.skipped.push(`${pack}/${portable.name}`);
          continue;
        }
        const prior = exists
          ? await this.store.readMeta(pack, portable.name).then(
              (m) => m.guid,
              () => undefined,
            )
          : undefined;
        const meta: MediaMeta = { ...portable, guid: prior ?? randomUUID() };
        await writeFileAtomic(join(staged.dir, "media", pack, `${meta.name}.json`), JSON.stringify(meta, null, 2) + "\n");
        await this.store.installFromStage(staged.dir, pack, meta.name);
        if (exists) {
          result.replaced++;
        } else {
          result.imported++;
          this.bump(pack, 1);
        }
        records.push({ ...meta, pack });
      }

      await this.cache.putMediaMany(records);
      for (const r of records) this.index.upsert(r);
      return result;
    });
  }

  // ---- submissions: uploads awaiting review ----

  /** Oldest first, so reviewing the queue top to bottom is first-come first-served. */
  listSubmissions(): SubmissionMeta[] {
    return [...this.submissions.values()].sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0));
  }

  getSubmission(guid: string): SubmissionMeta {
    const sub = this.submissions.get(guid);
    if (!sub) throw new NotFoundError("Submission not found");
    return sub;
  }

  /**
   * Accept an upload for review. Nothing here touches the library, the cache or the search index:
   * the item stays invisible to everyone but admins until `approveSubmission`.
   */
  async addSubmission(input: SubmitInput, filePath: string, originalName = ""): Promise<SubmissionMeta> {
    const full = () =>
      new AppError(503, "submissions_full", "Too many submissions are waiting for review right now. Please try again later.");
    if (this.submissions.size >= this.maxPending) throw full();
    if (input.pack) this.assertOpenToSubmissions(input.pack);

    const out = await this.submissionGate.run(() => this.transcoder.transcode(filePath));
    if (this.submissions.size >= this.maxPending) throw full(); // others may have arrived while we decoded

    const meta: SubmissionMeta = {
      guid: randomUUID(),
      name: slugify(input.name) || slugify(originalName),
      pack: input.pack ?? "",
      description: input.description,
      terms: normalizeTerms(input.terms),
      createdAt: now(),
      ...technical(out),
    };
    await this.store.writeSubmission(meta, out);
    this.submissions.set(meta.guid, meta);
    return meta;
  }

  /**
   * An unknown pack and an NSFW pack get the same answer, so the public form can't be used to find
   * out which NSFW packs exist.
   */
  private assertOpenToSubmissions(pack: string): void {
    const p = this.packs.get(pack);
    if (!p || p.nsfw) throw new ValidationError(`Pack "${pack}" is not open to submissions`);
  }

  /**
   * Publish a submission into the library under the reviewer's final name, pack and metadata. The guid
   * it was given on upload carries over, so it is the same item before and after approval.
   */
  async approveSubmission(guid: string, input: ApproveInput): Promise<MediaRecord> {
    return this.locks.run(`submission:${guid}`, async () => {
      const sub = this.getSubmission(guid);
      return this.locks.run(LIBRARY, async () => {
        const pack = input.pack || sub.pack || this.defaultPack;
        this.requirePack(pack);
        if (await this.store.mediaExists(pack, input.name)) {
          throw new ConflictError(`"${input.name}" already exists in pack "${pack}"`);
        }
        const ts = now();
        const { name: _suggested, pack: _suggestedPack, ...rest } = sub;
        const meta: MediaMeta = {
          ...rest,
          name: input.name,
          description: input.description,
          terms: normalizeTerms(input.terms),
          createdAt: ts, // "newest" means newest in the library, not newest submitted
          updatedAt: ts,
        };
        await this.store.promoteSubmission(guid, pack, meta);
        this.submissions.delete(guid);
        const record: MediaRecord = { ...meta, pack };
        await this.cache.putMedia(record);
        this.index.upsert(record);
        this.bump(pack, 1);
        return record;
      });
    });
  }

  async rejectSubmission(guid: string): Promise<void> {
    await this.locks.run(`submission:${guid}`, async () => {
      this.getSubmission(guid);
      await this.store.deleteSubmission(guid);
      this.submissions.delete(guid);
    });
  }

  // ---- media ----

  async addMedia(input: CreateMediaInput, filePath: string): Promise<MediaRecord> {
    const pack = input.pack || this.defaultPack;
    const out = await this.transcoder.transcode(filePath);
    return this.locks.run(LIBRARY, async () => {
      this.requirePack(pack);
      if (await this.store.mediaExists(pack, input.name)) {
        throw new ConflictError(`"${input.name}" already exists in pack "${pack}"`);
      }
      const ts = now();
      const meta: MediaMeta = {
        guid: randomUUID(),
        name: input.name,
        description: input.description,
        terms: normalizeTerms(input.terms),
        createdAt: ts,
        updatedAt: ts,
        ...technical(out),
      };
      await this.store.writeMedia(pack, meta, out);
      const record: MediaRecord = { ...meta, pack };
      await this.cache.putMedia(record);
      this.index.upsert(record);
      this.bump(pack, 1);
      return record;
    });
  }

  /** Changing `pack` moves the item. Its guid, name and image stay the same. */
  async updateMedia(guid: string, patch: UpdateMediaInput): Promise<MediaRecord> {
    const current = await this.getMedia(guid);
    return this.locks.run(LIBRARY, async () => {
      const target = patch.pack || current.pack;
      const moving = target !== current.pack;
      if (moving) {
        this.requirePack(target);
        if (await this.store.mediaExists(target, current.name)) {
          throw new ConflictError(`"${current.name}" already exists in pack "${target}"`);
        }
      }
      const onDisk = await this.store.readMeta(current.pack, current.name);
      const meta: MediaMeta = {
        ...onDisk,
        guid: current.guid,
        description: patch.description ?? onDisk.description,
        terms: patch.terms ? normalizeTerms(patch.terms) : onDisk.terms,
        updatedAt: now(),
      };
      if (moving) {
        await this.store.moveMedia(current.pack, target, meta);
        await this.cache.removeMedia(current);
        this.bump(current.pack, -1);
        this.bump(target, 1);
      } else {
        await this.store.writeMeta(target, meta);
      }
      const record: MediaRecord = { ...meta, pack: target };
      await this.cache.putMedia(record);
      this.index.upsert(record);
      return record;
    });
  }

  /** Swap the image for an existing item; its guid, pack, name, terms and description stay. */
  async replaceMediaFile(guid: string, filePath: string): Promise<MediaRecord> {
    const current = await this.getMedia(guid);
    const out = await this.transcoder.transcode(filePath);
    return this.locks.run(LIBRARY, async () => {
      const onDisk = await this.store.readMeta(current.pack, current.name);
      const meta: MediaMeta = { ...onDisk, guid: current.guid, ...technical(out), updatedAt: now() };
      await this.store.writeMedia(current.pack, meta, out);
      const record: MediaRecord = { ...meta, pack: current.pack };
      await this.cache.putMedia(record);
      this.index.upsert(record);
      return record;
    });
  }

  async deleteMedia(guid: string): Promise<void> {
    const current = await this.getMedia(guid);
    await this.locks.run(LIBRARY, async () => {
      await this.store.deleteMedia(current.pack, current.name);
      await this.cache.removeMedia(current);
      this.index.remove(current.guid);
      this.bump(current.pack, -1);
    });
  }
}

const byId = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** The measured, derived part of a media item's metadata. */
function technical(out: TranscodeResult) {
  return {
    width: out.width,
    height: out.height,
    frames: out.frames,
    durationMs: out.durationMs,
    bytes: out.media.length,
    sha256: sha256(out.media),
    thumbWidth: out.thumbWidth,
    thumbHeight: out.thumbHeight,
  };
}
