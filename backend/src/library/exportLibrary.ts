import { ZipArchive, type ZipEntryData } from 'archiver';
import type { Readable } from 'node:stream';
import type { DiskStore } from '../catalog/diskStore.js';
import { libraryManifestSchema, portableMediaMetaSchema } from '../catalog/schema.js';

interface SnapshotItem {
  pack: string;
  name: string;
  /** Portable sidecar JSON, already serialised (guid stripped). */
  json: string;
  mediaPath: string;
  thumbPath: string;
}

interface SnapshotPack {
  id: string;
  /** pack.json, already serialised. */
  json: string;
}

export interface LibrarySnapshot {
  manifestJson: string;
  packs: SnapshotPack[];
  items: SnapshotItem[];
}

/**
 * Read every pack and sidecar into memory; image bytes are streamed later. With `packIds`, only those
 * packs are included (unknown ids are ignored); an empty list means the whole library.
 */
export async function snapshotLibrary(store: DiskStore, packIds: string[] = []): Promise<LibrarySnapshot> {
  const wanted = (pack: string) => packIds.length === 0 || packIds.includes(pack);
  const scan = await store.scanPacks();
  const packs = scan.packs.filter((p) => wanted(p.id));
  const items = scan.items.filter((m) => wanted(m.pack));
  return {
    manifestJson:
      JSON.stringify(libraryManifestSchema.parse({ schema: 2, exportedAt: new Date().toISOString(), count: items.length }), null, 2) +
      '\n',
    packs: packs.map((p) => ({ id: p.id, json: JSON.stringify(p, null, 2) + '\n' })),
    items: items.map((meta) => ({
      pack: meta.pack,
      name: meta.name,
      // Parsing with the portable schema drops the instance-local guid.
      json: JSON.stringify(portableMediaMetaSchema.parse(meta), null, 2) + '\n',
      mediaPath: store.mediaPath(meta.pack, `${meta.name}.webp`),
      thumbPath: store.mediaPath(meta.pack, `${meta.name}.thumb.webp`),
    })),
  };
}

/**
 * Stream a snapshot as a zip with entries at the archive root:
 *   library.json, media/<pack>/pack.json, media/<pack>/<name>.{webp,thumb.webp,json}
 */
export function zipSnapshot(snapshot: LibrarySnapshot): Readable {
  const archive = new ZipArchive({ zlib: { level: 6 } });
  archive.append(snapshot.manifestJson, { name: 'library.json' });
  for (const pack of snapshot.packs) {
    archive.append(pack.json, { name: `media/${pack.id}/pack.json` });
  }
  for (const item of snapshot.items) {
    // WebP is already compressed; storing it avoids burning CPU for nothing.
    archive.file(item.mediaPath, { name: `media/${item.pack}/${item.name}.webp`, store: true } as ZipEntryData);
    archive.file(item.thumbPath, { name: `media/${item.pack}/${item.name}.thumb.webp`, store: true } as ZipEntryData);
    archive.append(item.json, { name: `media/${item.pack}/${item.name}.json` });
  }
  void archive.finalize();
  return archive;
}
