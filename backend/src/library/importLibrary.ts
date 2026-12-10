import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import sharp, { type Metadata } from 'sharp';
import yauzl from 'yauzl';
import type { DiskStore } from '../catalog/diskStore.js';
import {
  libraryManifestSchema,
  packInfoSchema,
  portableMediaMetaSchema,
  SLUG_RE,
  type PackInfo,
  type PortableMediaMeta,
} from '../catalog/schema.js';
import { PayloadTooLargeError, ValidationError } from '../errors.js';

export interface ImportLimits {
  maxEntries: number;
  /** Sum of uncompressed entry sizes. */
  maxTotalBytes: number;
  maxEntryBytes: number;
  /** Max uncompressed:compressed ratio, checked on entries larger than 1 MiB. */
  maxRatio: number;
  thumbWidth: number;
  quality: number;
}

/** An export zip unpacked into a staging dir and fully validated; ready for `Catalog.installStaged`. */
export interface StagedLibrary {
  dir: string;
  /** Pack metadata from the zip. A pack with items but no pack.json is not listed; the catalog gives it defaults. */
  packs: PackInfo[];
  /** Verified metadata with sizes/hashes recomputed from the real files. No guid. */
  items: (PortableMediaMeta & { pack: string })[];
}

const IGNORED_SEGMENTS = new Set(['__MACOSX']);
const IGNORED_FILES = new Set(['.DS_Store', 'Thumbs.db']);
const SLUG = SLUG_RE.source.slice(1, -1);
/** `media/<pack>/pack.json` */
const PACK_INFO_RE = new RegExp(`^media/(${SLUG})/pack\\.json$`);
/** `media/<pack>/<name>.{webp,thumb.webp,json}` (schema 2) */
const ITEM_RE = new RegExp(`^media/(${SLUG})/(${SLUG})\\.(thumb\\.webp|webp|json)$`);
/** `media/<name>.{webp,thumb.webp,json}` (schema 1, no packs). Goes into the default pack. */
const LEGACY_ITEM_RE = new RegExp(`^media/(${SLUG})\\.(thumb\\.webp|webp|json)$`);
/** `pack` is reserved for `pack.json`, so no item may take it as a name. */
const RESERVED_NAME = 'pack';
const MAX_PIXELS = 50_000_000;

function openZip(path: string): Promise<yauzl.ZipFile> {
  return new Promise((resolve, reject) => {
    // autoClose off: we list every entry first, then read streams; stageLibraryFromZip closes the file.
    const opts = { lazyEntries: true, autoClose: false, strictFileNames: true, validateEntrySizes: true };
    yauzl.open(path, opts, (err, zip) => {
      if (err || !zip) return reject(new ValidationError(`Not a valid zip file: ${err?.message ?? 'unreadable'}`));
      resolve(zip);
    });
  });
}

function readEntries(zip: yauzl.ZipFile, limits: ImportLimits): Promise<yauzl.Entry[]> {
  return new Promise((resolve, reject) => {
    const entries: yauzl.Entry[] = [];
    let total = 0;
    const fail = (err: Error) => reject(err);
    zip.on('error', (err) => fail(new ValidationError(`Not a valid zip file: ${err.message}`)));
    zip.on('end', () => resolve(entries));
    zip.on('entry', (entry: yauzl.Entry) => {
      if (entries.length >= limits.maxEntries) {
        return fail(new PayloadTooLargeError(`Zip has too many entries (max ${limits.maxEntries})`));
      }
      if (!entry.fileName.endsWith('/')) {
        total += entry.uncompressedSize;
        if (entry.uncompressedSize > limits.maxEntryBytes) {
          return fail(new PayloadTooLargeError(`"${entry.fileName}" is too large when uncompressed`));
        }
        if (total > limits.maxTotalBytes) {
          return fail(new PayloadTooLargeError('Zip is too large when uncompressed'));
        }
        if (
          entry.uncompressedSize > 1024 * 1024 &&
          entry.uncompressedSize > Math.max(1, entry.compressedSize) * limits.maxRatio
        ) {
          return fail(new ValidationError(`"${entry.fileName}" has a suspicious compression ratio`));
        }
      }
      entries.push(entry);
      zip.readEntry();
    });
    zip.readEntry();
  });
}

function extract(zip: yauzl.ZipFile, entry: yauzl.Entry, dest: string): Promise<void> {
  return new Promise((resolve, reject) => {
    zip.openReadStream(entry, async (err, stream) => {
      if (err || !stream) return reject(new ValidationError(`Cannot read "${entry.fileName}": ${err?.message}`));
      try {
        await mkdir(dirname(dest), { recursive: true });
      } catch (e) {
        return reject(e);
      }
      pipeline(stream, createWriteStream(dest)).then(resolve, (e: Error) =>
        reject(new ValidationError(`Cannot read "${entry.fileName}": ${e.message}`)),
      );
    });
  });
}

const isJunk = (name: string) => {
  const parts = name.split('/');
  return parts.some((p) => IGNORED_SEGMENTS.has(p)) || IGNORED_FILES.has(parts[parts.length - 1]!);
};

/** Which pack and item a `media/...` entry belongs to, for either layout. Null if it is not an item. */
function matchItem(rel: string, defaultPack: string): { pack: string; name: string; ext: string } | null {
  const nested = ITEM_RE.exec(rel);
  const legacy = nested ? null : LEGACY_ITEM_RE.exec(rel);
  const m = nested
    ? { pack: nested[1]!, name: nested[2]!, ext: nested[3]! }
    : legacy
      ? { pack: defaultPack, name: legacy[1]!, ext: legacy[2]! }
      : null;
  // `pack.json` is a pack's metadata, never an item (see RESERVED_NAME).
  return m && m.name !== RESERVED_NAME ? m : null;
}

/**
 * Unpack and validate an export zip into a fresh staging dir. Entries are never extracted by their
 * own path: each is matched against a strict whitelist and written to a path we construct.
 * Items from a schema 1 zip (no packs) go into `defaultPack`. On any failure the staging dir is removed.
 */
export async function stageLibraryFromZip(
  zipPath: string,
  store: DiskStore,
  limits: ImportLimits,
  defaultPack: string,
): Promise<StagedLibrary> {
  const zip = await openZip(zipPath);
  const stageDir = await store.newStagingDir();
  try {
    const all = (await readEntries(zip, limits)).filter((e) => !e.fileName.endsWith('/') && !isJunk(e.fileName));

    // Allow one wrapper folder (people often zip the directory itself).
    const manifests = all.filter((e) => e.fileName === 'library.json' || /^[^/]+\/library\.json$/.test(e.fileName));
    if (manifests.length !== 1) throw new ValidationError('Zip must contain exactly one library.json at its root');
    const prefix = manifests[0]!.fileName.slice(0, -'library.json'.length);

    const wanted = new Map<string, { entry: yauzl.Entry; dest: string }>(); // key: relative entry name
    const dests = new Set<string>();
    for (const entry of all) {
      if (!entry.fileName.startsWith(prefix)) {
        throw new ValidationError(`Unexpected entry outside the library folder: "${entry.fileName}"`);
      }
      const rel = entry.fileName.slice(prefix.length);
      let dest: string;
      if (rel === 'library.json') {
        dest = join(stageDir, 'library.json');
      } else if (PACK_INFO_RE.test(rel)) {
        dest = join(stageDir, 'media', PACK_INFO_RE.exec(rel)![1]!, 'pack.json');
      } else {
        const m = matchItem(rel, defaultPack);
        if (!m) throw new ValidationError(`Unexpected entry in zip: "${rel}"`);
        dest = join(stageDir, 'media', m.pack, `${m.name}.${m.ext}`);
      }
      // Two entries that would land on one file (e.g. a flat and a nested copy of the same item) are ambiguous.
      if (dests.has(dest)) throw new ValidationError(`Duplicate entry in zip: "${rel}"`);
      dests.add(dest);
      wanted.set(rel, { entry, dest });
    }

    for (const { entry, dest } of wanted.values()) await extract(zip, entry, dest);

    checkManifest(await readFile(join(stageDir, 'library.json'), 'utf8'));

    const packs: PackInfo[] = [];
    for (const rel of wanted.keys()) {
      const m = PACK_INFO_RE.exec(rel);
      if (m) packs.push(await verifyPack(stageDir, m[1]!));
    }

    // Every image must sit beside its sidecar, in the same pack.
    for (const rel of wanted.keys()) {
      const m = matchItem(rel, defaultPack);
      if (m && m.ext !== 'json' && !wanted.has(rel.replace(/\.(thumb\.webp|webp)$/, '.json'))) {
        throw new ValidationError(`${rel} has no matching ${m.name}.json`);
      }
    }

    const items: (PortableMediaMeta & { pack: string })[] = [];
    for (const rel of wanted.keys()) {
      const m = matchItem(rel, defaultPack);
      if (!m || m.ext !== 'json') continue;
      const hasThumb = wanted.has(rel.replace(/\.json$/, '.thumb.webp'));
      items.push({ ...(await verifyMedia(stageDir, m.pack, m.name, hasThumb, limits)), pack: m.pack });
    }

    return { dir: stageDir, packs, items };
  } catch (err) {
    await rm(stageDir, { recursive: true, force: true });
    throw err;
  } finally {
    zip.close();
  }
}

function checkManifest(raw: string): void {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    throw new ValidationError('library.json is not valid JSON');
  }
  const r = libraryManifestSchema.safeParse(json);
  if (!r.success) throw new ValidationError(`library.json is invalid: ${formatIssues(r.error.issues)}`);
}

/** Validate a pack.json from the zip. The folder name is its id. */
async function verifyPack(stageDir: string, pack: string): Promise<PackInfo> {
  let json: unknown;
  try {
    json = JSON.parse(await readFile(join(stageDir, 'media', pack, 'pack.json'), 'utf8'));
  } catch {
    throw new ValidationError(`media/${pack}/pack.json is not valid JSON`);
  }
  const parsed = packInfoSchema.safeParse(json);
  if (!parsed.success) throw new ValidationError(`media/${pack}/pack.json is invalid: ${formatIssues(parsed.error.issues)}`);
  if (parsed.data.id !== pack) throw new ValidationError(`media/${pack}/pack.json has id "${parsed.data.id}"`);
  return parsed.data;
}

/** Validate one item's sidecar and images, and recompute everything measurable from the real bytes. */
async function verifyMedia(
  stageDir: string,
  pack: string,
  name: string,
  hasThumb: boolean,
  limits: ImportLimits,
): Promise<PortableMediaMeta> {
  const dir = join(stageDir, 'media', pack);
  const where = `media/${pack}/${name}`;

  let json: unknown;
  try {
    json = JSON.parse(await readFile(join(dir, `${name}.json`), 'utf8'));
  } catch {
    throw new ValidationError(`${where}.json is not valid JSON`);
  }
  const parsed = portableMediaMetaSchema.safeParse(json);
  if (!parsed.success) throw new ValidationError(`${where}.json is invalid: ${formatIssues(parsed.error.issues)}`);
  if (parsed.data.name !== name) throw new ValidationError(`${where}.json has name "${parsed.data.name}"`);

  let probe: Metadata;
  try {
    probe = await sharp(join(dir, `${name}.webp`), { animated: true, limitInputPixels: MAX_PIXELS }).metadata();
  } catch (err) {
    throw new ValidationError(`${where}.webp is not a readable image: ${(err as Error).message}`);
  }
  if (probe.format !== 'webp' || !probe.width || !probe.height) throw new ValidationError(`${where}.webp is not a WebP image`);

  const mediaBytes = await readFile(join(dir, `${name}.webp`));
  const thumbPath = join(dir, `${name}.thumb.webp`);
  let thumbWidth: number;
  let thumbHeight: number;
  try {
    if (hasThumb) {
      const t = await sharp(thumbPath, { limitInputPixels: MAX_PIXELS }).metadata();
      if (t.format !== 'webp' || !t.width || !t.height) throw new Error('not a WebP image');
      thumbWidth = t.width;
      thumbHeight = t.height;
    } else {
      const t = await sharp(mediaBytes, { limitInputPixels: MAX_PIXELS })
        .resize({ width: limits.thumbWidth, withoutEnlargement: true })
        .webp({ quality: limits.quality })
        .toBuffer({ resolveWithObject: true });
      await writeFile(thumbPath, t.data);
      thumbWidth = t.info.width;
      thumbHeight = t.info.height;
    }
  } catch (err) {
    throw new ValidationError(`${where}.thumb.webp is not usable: ${(err as Error).message}`);
  }

  const bytes = (await stat(join(dir, `${name}.webp`))).size;
  return {
    ...parsed.data,
    width: probe.width,
    height: probe.pageHeight ?? probe.height,
    frames: probe.pages ?? 1,
    durationMs: (probe.delay ?? []).reduce((a, b) => a + b, 0),
    bytes,
    sha256: createHash('sha256').update(mediaBytes).digest('hex'),
    thumbWidth,
    thumbHeight,
  };
}

function formatIssues(issues: { path: PropertyKey[]; message: string }[]): string {
  return issues
    .slice(0, 3)
    .map((i) => `${i.path.map(String).join('.') || '(root)'}: ${i.message}`)
    .join('; ');
}
