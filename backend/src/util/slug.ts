import { SLUG_RE } from '../catalog/schema.js';

/** Best-effort slug from free text or a file name; '' when nothing usable is left. */
export function slugify(input: string): string {
  const s = input
    .toLowerCase()
    .replace(/\.(gif|webp|png|jpe?g|apng|avif)$/, '') // image file extension only
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '') // drop the accents NFKD split off, so "crème" -> "creme"
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '')
    .slice(0, 64)
    .replace(/[-_]+$/, '');
  return SLUG_RE.test(s) ? s : '';
}
