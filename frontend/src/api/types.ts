// Mirrors the backend's API responses (backend/src/catalog/schema.ts).

export type Role = "user" | "admin";

export interface Me {
  sub: string;
  role: Role;
  jti: string;
  expiresAt: string | null;
}

/** A named collection of media. `nsfw` packs are only searched when a caller asks for them. */
export interface Pack {
  id: string;
  name: string;
  description: string;
  nsfw: boolean;
  count: number;
  createdAt: string;
  updatedAt: string;
}

export interface MediaItem {
  guid: string;
  name: string;
  pack: string;
  description: string;
  terms: string[];
  /** width/height are per frame, so they are the size to lay the image out at. */
  media: { url: string; width: number; height: number; frames: number; durationMs: number; bytes: number; format: "webp" };
  thumb: { url: string; width: number; height: number };
  createdAt: string;
  updatedAt: string;
}

export interface SearchResponse {
  query: string;
  results: MediaItem[];
  total: number;
  next: string | null;
}

/** An upload waiting for review. Images are fetched with a token, see AuthImage. */
export interface SubmissionItem {
  guid: string;
  suggestedName: string;
  /** The pack the submitter asked for, or '' for none. */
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

export interface SubmissionInfo {
  enabled: boolean;
  maxBytes: number;
  /** Packs a submitter may suggest. NSFW packs are never listed here. */
  packs: { id: string; name: string }[];
}

export interface ImportResult {
  imported: number;
  replaced: number;
  /** `<pack>/<name>` for items that were already there. */
  skipped: string[];
  packsCreated: number;
}
