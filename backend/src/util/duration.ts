const UNITS: Record<string, number> = { s: 1, m: 60, h: 3600, d: 86400, w: 604800 };

/** Parse "30d", "12h", "45m", "90s" or a bare number of seconds. Returns seconds. */
export function parseDurationSeconds(input: string): number {
  const m = /^(\d+)\s*([smhdw]?)$/i.exec(input.trim());
  if (!m) throw new Error(`Invalid duration "${input}" (expected e.g. 30d, 12h, 45m, 90s)`);
  const n = Number(m[1]);
  const secs = n * (m[2] ? UNITS[m[2].toLowerCase()]! : 1);
  if (secs <= 0) throw new Error('Duration must be greater than zero');
  return secs;
}
