import { KEYS, type RedisClient } from "../redis.js";
import type { MediaRecord } from "./schema.js";

const CHUNK = 500;

function chunks<T>(items: T[], size = CHUNK): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/**
 * Redis copy of the library metadata, for quick API reads.
 *
 *   gg:media   hash   guid -> MediaRecord JSON
 *   gg:ref     hash   "<pack>/<name>" -> guid
 *
 * Derived from disk: it is rebuilt wholesale on startup and written through on every change.
 */
export class MetaCache {
  constructor(private readonly redis: RedisClient) {}

  /** Throw away whatever is cached and repopulate from the given disk state. */
  async replaceAll(records: MediaRecord[]): Promise<void> {
    await this.redis.del(KEYS.media, KEYS.ref);
    await this.putMediaMany(records);
  }

  async putMediaMany(records: MediaRecord[]): Promise<void> {
    for (const batch of chunks(records)) {
      await this.redis
        .pipeline()
        .hset(KEYS.media, ...batch.flatMap((r) => [r.guid, JSON.stringify(r)]))
        .hset(KEYS.ref, ...batch.flatMap((r) => [refKey(r), r.guid]))
        .exec();
    }
  }

  async putMedia(r: MediaRecord): Promise<void> {
    await this.putMediaMany([r]);
  }

  async removeMedia(r: Pick<MediaRecord, "guid" | "pack" | "name">): Promise<void> {
    await this.redis.pipeline().hdel(KEYS.media, r.guid).hdel(KEYS.ref, refKey(r)).exec();
  }

  async get(guid: string): Promise<MediaRecord | null> {
    const raw = await this.redis.hget(KEYS.media, guid);
    return raw ? (JSON.parse(raw) as MediaRecord) : null;
  }

  /** Records for the given guids, in the same order; unknown guids are skipped. */
  async getMany(guids: string[]): Promise<MediaRecord[]> {
    const out: MediaRecord[] = [];
    for (const batch of chunks(guids)) {
      const raws = await this.redis.hmget(KEYS.media, ...batch);
      for (const raw of raws) if (raw) out.push(JSON.parse(raw) as MediaRecord);
    }
    return out;
  }

  async guidForName(pack: string, name: string): Promise<string | null> {
    return this.redis.hget(KEYS.ref, `${pack}/${name}`);
  }
}

const refKey = (r: Pick<MediaRecord, "pack" | "name">) => `${r.pack}/${r.name}`;
