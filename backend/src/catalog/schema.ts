import { z } from "zod";

/** Media names: lowercase slug. Also what keeps file paths safe. */
export const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
export const slug = z.string().regex(SLUG_RE, 'must be lowercase letters, digits, "-" or "_" (max 64, no leading symbol)');

export const MAX_TERMS = 30;
export const MAX_TERM_LENGTH = 50;
export const MAX_DESCRIPTION_LENGTH = 1000;

/** Trim, lowercase, collapse whitespace, de-duplicate, drop empties. */
export function normalizeTerms(terms: readonly string[]): string[] {
  const seen = new Set<string>();
  for (const raw of terms) {
    const t = raw.trim().toLowerCase().replace(/\s+/g, " ");
    if (t) seen.add(t);
  }
  return [...seen];
}

const termsField = z.array(z.string().max(MAX_TERM_LENGTH)).transform(normalizeTerms).pipe(z.array(z.string()).max(MAX_TERMS));

/** Form fields and query strings send terms as a JSON array or a comma separated string. */
export function parseTermsInput(raw: unknown): string[] {
  if (raw === undefined || raw === null || raw === "") return [];
  if (Array.isArray(raw)) return raw.map(String);
  const s = String(raw).trim();
  if (s.startsWith("[")) {
    try {
      const v = JSON.parse(s);
      if (Array.isArray(v)) return v.map(String);
    } catch {
      /* fall through to comma split */
    }
  }
  return s.split(",");
}

const isoDate = z.string().datetime({ offset: true });

/** A pack id in a request body: optional, and an empty string (a blank form field) also means "not given". */
const optionalSlug = z.union([slug, z.literal("")]).optional();

/** Query and form lists: repeated params and comma separated values both work. Unknown ids simply match nothing. */
export function parseListInput(raw: unknown): string[] {
  const parts = raw === undefined ? [] : Array.isArray(raw) ? raw : [raw];
  return parts
    .flatMap((p) => String(p).split(","))
    .map((s) => s.trim())
    .filter(Boolean);
}
const listParam = z
  .unknown()
  .transform(parseListInput)
  .pipe(z.array(z.string().max(64)).max(100))
  .default([]);

/** Facts measured from the stored image rather than supplied by anyone. `height` is one frame's height. */
const technicalShape = {
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  frames: z.number().int().positive(),
  durationMs: z.number().int().min(0),
  bytes: z.number().int().positive(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  thumbWidth: z.number().int().positive(),
  thumbHeight: z.number().int().positive(),
};

/** `library.json` at the root of an export zip. Identifies the format and its version. */
export const libraryManifestSchema = z.object({
  // 1: flat media/<name>.*  (no packs). 2: media/<pack>/ directories with pack.json.
  schema: z.union([z.literal(1), z.literal(2)]),
  exportedAt: isoDate.optional(),
  count: z.number().int().min(0).optional(),
});
export type LibraryManifest = z.infer<typeof libraryManifestSchema>;

/** The portable part of a media item's metadata: what goes into an export zip. */
export const portableMediaMetaSchema = z.object({
  name: slug,
  description: z.string().max(MAX_DESCRIPTION_LENGTH).default(""),
  terms: termsField.default([]),
  createdAt: isoDate,
  updatedAt: isoDate,
  ...technicalShape,
});
export type PortableMediaMeta = z.infer<typeof portableMediaMetaSchema>;

/**
 * On disk the sidecar also carries the instance-local guid. It is optional when
 * reading so hand-copied files get one assigned at load.
 */
export const diskMediaMetaSchema = portableMediaMetaSchema.extend({
  guid: z.string().uuid().optional(),
});
export type DiskMediaMeta = z.infer<typeof diskMediaMetaSchema>;

/** Media metadata as held by the catalog, always with a guid. The pack is not part of it: the directory holds that. */
export type MediaMeta = PortableMediaMeta & { guid: string };

/** What the cache and search index hold for each media item. */
export type MediaRecord = MediaMeta & { pack: string };

/**
 * A pack: a named collection of media, stored as `media/<id>/pack.json`. `nsfw` packs are left out of
 * search unless a caller asks for them. The directory name is the id; `pack.json` never repeats it.
 */
export const packInfoSchema = z.object({
  schema: z.literal(1),
  id: slug,
  name: z.string().trim().min(1).max(100),
  description: z.string().max(MAX_DESCRIPTION_LENGTH).default(""),
  nsfw: z.boolean().default(false),
  createdAt: isoDate,
  updatedAt: isoDate,
});
export type PackInfo = z.infer<typeof packInfoSchema>;

/** Metadata for a pack that has none on disk yet. */
export function newPackInfo(id: string, nsfw = false): PackInfo {
  const ts = new Date().toISOString();
  return { schema: 1, id, name: id, description: "", nsfw, createdAt: ts, updatedAt: ts };
}

/** A pack as listed by the API: its metadata plus how many items it holds. */
export interface PackItem extends PackInfo {
  count: number;
}

/**
 * An upload waiting for review. It lives outside the library (DATA_DIR/submissions/<guid>/), so it
 * can't appear in search, public file URLs or exports until an admin approves it.
 * `name` is only a suggestion (a slug, or '' if none could be derived). `pack` is a suggested pack id ('' if none).
 */
export const submissionMetaSchema = z.object({
  guid: z.string().uuid(),
  name: z
    .string()
    .max(64)
    .refine((v) => v === "" || SLUG_RE.test(v)),
  pack: z.string().max(64).default(""),
  description: z.string().max(MAX_DESCRIPTION_LENGTH).default(""),
  terms: termsField.default([]),
  createdAt: isoDate,
  ...technicalShape,
});
export type SubmissionMeta = z.infer<typeof submissionMetaSchema>;

// ---- request payloads ----

export const createPackInput = z.object({
  id: slug,
  name: z.string().trim().min(1).max(100),
  description: z.string().max(MAX_DESCRIPTION_LENGTH).default(""),
  nsfw: z.boolean().default(false),
});
export type CreatePackInput = z.infer<typeof createPackInput>;

export const updatePackInput = z
  .object({
    name: z.string().trim().min(1).max(100),
    description: z.string().max(MAX_DESCRIPTION_LENGTH),
    nsfw: z.boolean(),
  })
  .partial()
  .refine((v) => Object.values(v).some((x) => x !== undefined), "Provide name, description and/or nsfw");
export type UpdatePackInput = z.infer<typeof updatePackInput>;

/** A media name. "pack" is taken: it is the pack metadata file's name inside each pack directory. */
const itemName = slug.refine((v) => v !== "pack", '"pack" is a reserved name');

export const createMediaInput = z.object({
  name: itemName,
  pack: optionalSlug,
  description: z.string().max(MAX_DESCRIPTION_LENGTH).default(""),
  terms: termsField.default([]),
});
export type CreateMediaInput = z.infer<typeof createMediaInput>;

export const updateMediaInput = z
  .object({
    description: z.string().max(MAX_DESCRIPTION_LENGTH),
    terms: termsField,
    pack: slug,
  })
  .partial()
  .refine((v) => v.description !== undefined || v.terms !== undefined || v.pack !== undefined, "Provide description, terms and/or pack");
export type UpdateMediaInput = z.infer<typeof updateMediaInput>;

/** What an anonymous visitor may supply. All of it is a suggestion for the reviewer. */
export const submitInput = z.object({
  name: z.string().trim().max(100).default(""),
  pack: z.string().trim().max(64).optional(),
  description: z.string().trim().max(MAX_DESCRIPTION_LENGTH).default(""),
  terms: termsField.default([]),
});
export type SubmitInput = z.infer<typeof submitInput>;

/** The reviewer's final say when approving a submission into the library. */
export const approveInput = z.object({
  name: itemName,
  pack: optionalSlug,
  description: z.string().max(MAX_DESCRIPTION_LENGTH).default(""),
  terms: termsField.default([]),
});
export type ApproveInput = z.infer<typeof approveInput>;

/** `include_nsfw` is off unless asked for. Anything other than these four values is rejected. */
const boolParam = z
  .enum(["true", "false", "1", "0"])
  .default("false")
  .transform((v) => v === "true" || v === "1");

export const searchQuery = z.object({
  q: z.string().trim().max(200).default(""),
  limit: z.coerce.number().int().min(1).max(50).default(25),
  pos: z.coerce.number().int().min(0).default(0),
  include_nsfw: boolParam,
  /** Only these packs. Default: every sfw pack. */
  packs: listParam,
  /** Never these packs. */
  exclude_packs: listParam,
});
export type SearchQuery = z.infer<typeof searchQuery>;

export const exportQuery = z.object({ pack: listParam });

// ---- API response shapes ----

export interface MediaItem {
  guid: string;
  name: string;
  pack: string;
  description: string;
  terms: string[];
  media: { url: string; width: number; height: number; frames: number; durationMs: number; bytes: number; format: "webp" };
  thumb: { url: string; width: number; height: number };
  createdAt: string;
  updatedAt: string;
}

/** Build the public API representation of a record. URLs are absolute. */
export function toMediaItem(r: MediaRecord, baseUrl: string): MediaItem {
  const file = `${baseUrl}/media-files/${r.pack}/${r.name}`;
  return {
    guid: r.guid,
    name: r.name,
    pack: r.pack,
    description: r.description,
    terms: r.terms,
    media: {
      url: `${file}.webp`,
      width: r.width,
      height: r.height,
      frames: r.frames,
      durationMs: r.durationMs,
      bytes: r.bytes,
      format: "webp",
    },
    thumb: { url: `${file}.thumb.webp`, width: r.thumbWidth, height: r.thumbHeight },
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

/** A pending submission as shown to admins. Previews are fetched with a token from /submissions/:guid/{media,thumb}. */
export interface SubmissionItem {
  guid: string;
  suggestedName: string;
  suggestedPack: string;
  description: string;
  terms: string[];
  width: number;
  height: number;
  frames: number;
  durationMs: number;
  bytes: number;
  createdAt: string;
}

export function toSubmissionItem(s: SubmissionMeta): SubmissionItem {
  return {
    guid: s.guid,
    suggestedName: s.name,
    suggestedPack: s.pack,
    description: s.description,
    terms: s.terms,
    width: s.width,
    height: s.height,
    frames: s.frames,
    durationMs: s.durationMs,
    bytes: s.bytes,
    createdAt: s.createdAt,
  };
}
