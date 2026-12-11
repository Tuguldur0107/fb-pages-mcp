import { config } from './config.js';

// Accepts ISO 8601 ("2026-12-12T19:00", "2026-12-12T19:00:00+08:00") or unix seconds.
// A time without an offset is read in DEFAULT_TZ_OFFSET (Ulaanbaatar, +08:00).
export function parseTime(input) {
  if (input === undefined || input === null || input === '') return null;
  if (typeof input === 'number' || /^\d{9,11}$/.test(String(input))) {
    return new Date(Number(input) * 1000);
  }
  let s = String(input).trim().replace(' ', 'T');
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) s += 'T09:00';
  if (!/(Z|[+-]\d{2}:?\d{2})$/.test(s)) s += config.defaultTz;
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) throw new Error(`Invalid time: ${input}`);
  return d;
}

export const unix = (d) => Math.floor(d.getTime() / 1000);

export function fmtLocal(d) {
  const sign = config.defaultTz.startsWith('-') ? -1 : 1;
  const [h, m] = config.defaultTz.slice(1).split(':').map(Number);
  const local = new Date(d.getTime() + sign * (h * 60 + (m || 0)) * 60_000);
  return local.toISOString().slice(0, 16).replace('T', ' ') + ` (${config.defaultTz})`;
}
