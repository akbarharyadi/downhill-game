import { hashSeed } from '../util/rng';

/**
 * The track seed of a seed text. Up to 9 digits is the number itself; "#" and up to 10 digits is an exact 32-bit seed
 * (a challenge link uses it); any other text is hashed.
 */
export function parseSeedText(text: string): number {
  const t = text.trim().toUpperCase();
  if (/^\d{1,9}$/.test(t)) return Number(t);
  const m = /^#(\d{1,10})$/.exec(t);
  if (m && Number(m[1]) <= 4294967295) return Number(m[1]);
  return hashSeed(t || 'DOWNHILL');
}

