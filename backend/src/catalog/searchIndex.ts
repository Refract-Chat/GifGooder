import MiniSearch from 'minisearch';
import type { MediaRecord } from './schema.js';

export interface SearchOptions {
  q: string;
  limit: number;
  offset: number;
  /** Only media in these packs may match. The catalog works out which packs a caller may see. */
  packs: ReadonlySet<string>;
}

export interface SearchResult {
  guids: string[];
  total: number;
}

/** Ranks media for a query. Implementations return guids; the catalog hydrates them from the cache. */
export interface SearchIndex {
  rebuild(records: MediaRecord[]): void;
  upsert(record: MediaRecord): void;
  remove(guid: string): void;
  search(opts: SearchOptions): SearchResult;
}

interface Doc {
  guid: string;
  pack: string;
  name: string;
  terms: string;
  description: string;
  createdAt: string;
}

const toDoc = (r: MediaRecord): Doc => ({
  guid: r.guid,
  pack: r.pack,
  name: r.name,
  terms: r.terms.join(' '),
  description: r.description,
  createdAt: r.createdAt,
});

/** In-process full-text index. Fine to tens of thousands of items; swap behind the interface beyond that. */
export class MiniSearchIndex implements SearchIndex {
  private mini = this.createIndex();
  private docs = new Map<string, Doc>();

  private createIndex() {
    return new MiniSearch<Doc>({
      idField: 'guid',
      fields: ['name', 'terms', 'description'],
      // `pack` is not searched, but it is stored so a filter can read it without touching the cache.
      storeFields: ['pack'],
      searchOptions: { boost: { name: 3, terms: 2 }, prefix: true, fuzzy: 0.2 },
    });
  }

  rebuild(records: MediaRecord[]): void {
    this.mini = this.createIndex();
    this.docs.clear();
    const docs = records.map(toDoc);
    for (const d of docs) this.docs.set(d.guid, d);
    this.mini.addAll(docs);
  }

  upsert(record: MediaRecord): void {
    this.remove(record.guid);
    const d = toDoc(record);
    this.docs.set(d.guid, d);
    this.mini.add(d);
  }

  remove(guid: string): void {
    if (!this.docs.has(guid)) return;
    this.docs.delete(guid);
    this.mini.discard(guid);
  }

  search({ q, limit, offset, packs }: SearchOptions): SearchResult {
    const guids = q
      ? this.mini.search(q, { filter: (hit) => packs.has(hit.pack as string) }).map((hit) => String(hit.id))
      : [...this.docs.values()]
          .filter((d) => packs.has(d.pack))
          .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : a.guid.localeCompare(b.guid)))
          .map((d) => d.guid);
    return { guids: guids.slice(offset, offset + limit), total: guids.length };
  }
}
