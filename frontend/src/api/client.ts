import type { ImportResult, MediaItem, Me, Pack, SearchResponse, SubmissionInfo, SubmissionItem } from './types';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

let token: string | null = null;
let onUnauthorized: (() => void) | undefined;

/** Set the bearer token for all requests, and what to do when the server rejects it. */
export function configureAuth(t: string | null, handler?: () => void) {
  token = t;
  onUnauthorized = handler;
}

async function request(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  if (token) headers.set('Authorization', `Bearer ${token}`);
  let res: Response;
  try {
    res = await fetch(`/api/v1${path}`, { ...init, headers });
  } catch {
    throw new ApiError(0, 'network', 'Cannot reach the server');
  }
  if (!res.ok) {
    let code = 'error';
    let message = res.statusText || `HTTP ${res.status}`;
    try {
      const body = await res.json();
      code = body.error?.code ?? code;
      message = body.error?.message ?? message;
    } catch {
      /* non-JSON error body */
    }
    if (res.status === 401) onUnauthorized?.();
    throw new ApiError(res.status, code, message);
  }
  return res;
}

const jsonBody = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

async function getJson<T>(path: string, init?: RequestInit): Promise<T> {
  return (await request(path, init)).json() as Promise<T>;
}

export interface MediaFields {
  name: string;
  description: string;
  terms: string[];
  /** A pack id. Empty or missing means the default pack (or, for submissions, no suggestion). */
  pack?: string;
}

function form(fields: MediaFields, file: File): FormData {
  const body = new FormData();
  body.append('name', fields.name);
  body.append('description', fields.description);
  body.append('terms', JSON.stringify(fields.terms));
  if (fields.pack) body.append('pack', fields.pack);
  body.append('file', file);
  return body;
}

export interface SearchParams {
  q: string;
  pos: number;
  limit?: number;
  /** Only these packs. Omit for every visible pack. */
  packs?: string[];
  /** Never these packs. */
  excludePacks?: string[];
  /** Include NSFW packs. Off by default, as it is for the public. */
  includeNsfw?: boolean;
}

export const api = {
  me: () => getJson<Me>('/auth/me'),

  search: (p: SearchParams) => {
    const qs = new URLSearchParams({ q: p.q, pos: String(p.pos), limit: String(p.limit ?? 40) });
    for (const pack of p.packs ?? []) qs.append('packs', pack);
    for (const pack of p.excludePacks ?? []) qs.append('exclude_packs', pack);
    if (p.includeNsfw) qs.set('include_nsfw', 'true');
    return getJson<SearchResponse>(`/search?${qs}`);
  },

  // ---- packs (listing is open to users; changes are admin only) ----
  packs: () => getJson<{ packs: Pack[] }>('/packs'),
  createPack: (p: { id: string; name: string; description?: string; nsfw?: boolean }) =>
    getJson<Pack>('/packs', jsonBody('POST', p)),
  updatePack: (id: string, patch: { name?: string; description?: string; nsfw?: boolean }) =>
    getJson<Pack>(`/packs/${id}`, jsonBody('PATCH', patch)),
  deletePack: async (id: string) => void (await request(`/packs/${id}`, { method: 'DELETE' })),

  // ---- media (admin) ----
  uploadMedia: (f: MediaFields, file: File) => getJson<MediaItem>('/media', { method: 'POST', body: form(f, file) }),
  updateMedia: (guid: string, patch: { description?: string; terms?: string[]; pack?: string }) =>
    getJson<MediaItem>(`/media/${guid}`, jsonBody('PATCH', patch)),
  replaceFile: (guid: string, file: File) => {
    const body = new FormData();
    body.append('file', file);
    return getJson<MediaItem>(`/media/${guid}/file`, { method: 'PUT', body });
  },
  deleteMedia: async (guid: string) => void (await request(`/media/${guid}`, { method: 'DELETE' })),

  // ---- whole-library zip (admin) ----
  importLibrary: (file: File, overwrite: boolean) => {
    const body = new FormData();
    body.append('file', file);
    return getJson<ImportResult>(`/library/import${overwrite ? '?overwrite=true' : ''}`, { method: 'POST', body });
  },
  /** The export needs the bearer header, so it can't be a plain link; fetch it as a blob. */
  exportLibrary: async () => (await request('/library/export')).blob(),

  // ---- public submissions (no token needed) ----
  submissionInfo: () => getJson<SubmissionInfo>('/submissions/info'),
  submit: (f: MediaFields, file: File) => getJson<{ status: 'pending' }>('/submissions', { method: 'POST', body: form(f, file) }),

  // ---- review queue (admin) ----
  submissions: () => getJson<{ submissions: SubmissionItem[]; total: number }>('/submissions'),
  submissionImage: async (guid: string, kind: 'media' | 'thumb') => (await request(`/submissions/${guid}/${kind}`)).blob(),
  approveSubmission: (guid: string, f: MediaFields) =>
    getJson<MediaItem>(
      `/submissions/${guid}/approve`,
      jsonBody('POST', { name: f.name, description: f.description, terms: f.terms, pack: f.pack ?? '' }),
    ),
  rejectSubmission: async (guid: string) => void (await request(`/submissions/${guid}`, { method: 'DELETE' })),
};
