import { hashSeed } from '../util/rng';
import { TRACK_GEN } from '../track/version';
import { MAX_RECORD_TIME, MIN_RECORD_TIME } from './records';

/**
 * The daily challenge: one seed for every player on the same UTC date, and the local record of your daily runs.
 * The first finished run of a day is the ranked result; later runs are practice. Assisted runs have their own
 * ranked slot and never replace the unassisted one.
 */

const KEY = 'downhill.daily';
const KEEP_DAYS = 90;

/** "2026-12-23": the UTC calendar date of a time (ms since the epoch). */
export function dayKey(ms: number): string {
  const d = new Date(ms);
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${p(d.getUTCFullYear(), 4)}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`;
}

/** True for a real calendar date written as YYYY-MM-DD. */
export function validDayKey(k: unknown): k is string {
  if (typeof k !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(k)) return false;
  const t = Date.parse(`${k}T00:00:00Z`);
  return Number.isFinite(t) && dayKey(t) === k;
}

/** The seed text of a day. The menu seed field shows it, and `parseSeed` turns it into the same number on every device. */
export function dailySeedText(key: string): string {
  return `DAILY-${key}`;
}

/** The track seed of a day: a stable hash of the UTC date (it never depends on the time zone or the locale). */
export function dailySeed(key: string): number {
  return hashSeed(dailySeedText(key));
}

/** The day key of a seed text, or null when the text is not a daily seed. */
export function dailyKeyOfText(text: string): string | null {
  const m = /^DAILY-(\d{4}-\d{2}-\d{2})$/.exec(text.trim().toUpperCase());
  return m && validDayKey(m[1]) ? m[1] : null;
}

/** The label of a seed on the result card: a daily seed of any day is shown whole, other text is cut to 14 characters. */
export function seedLabel(text: string): string {
  const k = dailyKeyOfText(text);
  if (k) return `DAILY ${k}`;
  const t = text.trim().toUpperCase();
  return `SEED ${t.length > 14 ? `${t.slice(0, 13)}…` : t}`;
}

/** Milliseconds until the next UTC midnight. */
export function msToNextDaily(now: number): number {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1) - now;
}

/** "5h 07m 03s". */
export function formatCountdown(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${h}h ${p(m)}m ${p(s % 60)}s`;
}

export interface DailyResult {
  time: number;
  /** Date.now() of the run. */
  at: number;
}

export interface DailyDay {
  /** The first finished unassisted run of the day. */
  ranked?: DailyResult;
  /** The first finished assisted run of the day (its own ladder). */
  rankedAssisted?: DailyResult;
  /** The best unassisted time of the day (ranked and practice). */
  best?: number;
  /** The best assisted time of the day. */
  bestAssisted?: number;
  /** Finished runs of the day. */
  runs: number;
  /** The track generator version of the day's results. A day of another version is ignored (the track is not the same). */
  g?: number;
}

export type Days = Record<string, DailyDay>;

function plausible(t: unknown): t is number {
  return typeof t === 'number' && Number.isFinite(t) && t >= MIN_RECORD_TIME && t <= MAX_RECORD_TIME;
}

function cleanResult(v: unknown): DailyResult | undefined {
  if (typeof v !== 'object' || v === null) return undefined;
  const r = v as Record<string, unknown>;
  return plausible(r.time) && typeof r.at === 'number' && Number.isFinite(r.at) ? { time: r.time, at: r.at } : undefined;
}

/** Read the stored days. Anything that is not valid is dropped. */
export function loadDays(): Days {
  let raw: unknown = null;
  try {
    raw = JSON.parse(localStorage.getItem(KEY) || 'null');
  } catch {
    return {};
  }
  const days = typeof raw === 'object' && raw !== null ? (raw as { days?: unknown }).days : null;
  const out: Days = {};
  if (typeof days !== 'object' || days === null) return out;
  for (const [k, v] of Object.entries(days as Record<string, unknown>)) {
    if (!validDayKey(k) || typeof v !== 'object' || v === null) continue;
    const d = v as Record<string, unknown>;
    // A result of another generator version was set on another track: it is not today's result.
    if (d.g !== TRACK_GEN) continue;
    out[k] = {
      g: TRACK_GEN,
      ranked: cleanResult(d.ranked),
      rankedAssisted: cleanResult(d.rankedAssisted),
      best: plausible(d.best) ? d.best : undefined,
      bestAssisted: plausible(d.bestAssisted) ? d.bestAssisted : undefined,
      runs: typeof d.runs === 'number' && Number.isInteger(d.runs) && d.runs >= 0 && d.runs < 1e6 ? d.runs : 0,
    };
  }
  return out;
}

/** The streak count is stored on its own: the days list keeps only the last 90 days, a streak can be longer. */
export interface StoredStreak {
  /** Days in a row, ending at `last`. */
  count: number;
  /** The day key of the latest ranked day that the count includes. */
  last: string;
}

export function loadStreak(): StoredStreak | null {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || 'null') as { streak?: unknown } | null;
    const s = raw?.streak as Record<string, unknown> | undefined;
    if (s && typeof s === 'object' && validDayKey(s.last) && typeof s.count === 'number' && Number.isInteger(s.count) && s.count >= 1 && s.count <= 100000) return { count: s.count, last: s.last };
  } catch {
    /* unreadable: no stored streak */
  }
  return null;
}

function saveDays(days: Days, streakNow: StoredStreak | null) {
  const keys = Object.keys(days).sort();
  while (keys.length > KEEP_DAYS) delete days[keys.shift()!];
  try {
    localStorage.setItem(KEY, JSON.stringify({ v: 1, days, ...(streakNow ? { streak: streakNow } : {}) }));
  } catch {
    /* private mode or full */
  }
}

export interface DailyOutcome {
  /** True when this run is the ranked result of its ladder for the day. */
  ranked: boolean;
  /** True when this run is the best of the day on its ladder. */
  best: boolean;
  day: DailyDay;
}

/** Record a finished run of the daily seed of `key`. */
export function recordDailyRun(key: string, time: number, assisted: boolean, at = Date.now()): DailyOutcome | null {
  if (!validDayKey(key) || !plausible(time)) return null;
  const days = loadDays();
  const stored = loadStreak();
  const day = days[key] ?? { runs: 0, g: TRACK_GEN };
  // The first ranked result of the day (on either ladder) adds a day to the streak.
  const newDay = !day.ranked && !day.rankedAssisted;
  // A stored streak that already includes this day (a result of an older generator version) counts the day once.
  const before = newDay ? (stored && stored.last === key ? stored.count - 1 : streak(days, key, stored)) : 0;
  day.runs++;
  const slot = assisted ? 'rankedAssisted' : 'ranked';
  const ranked = !day[slot];
  if (ranked) day[slot] = { time, at };
  const bestKey = assisted ? 'bestAssisted' : 'best';
  const best = day[bestKey] === undefined || time < day[bestKey]!;
  if (best) day[bestKey] = time;
  days[key] = day;
  const next: StoredStreak | null = newDay && ranked ? { count: before + 1, last: key } : stored;
  saveDays(days, next);
  return { ranked, best, day };
}

/** Days in a row with a ranked result (on either ladder), counted back from today. Today may still be open. */
export function streak(days: Days, today: string, stored: StoredStreak | null = null): number {
  const has = (k: string) => !!(days[k]?.ranked || days[k]?.rankedAssisted);
  const prev = (k: string) => dayKey(Date.parse(`${k}T00:00:00Z`) - 86400000);
  let k = has(today) ? today : prev(today);
  let n = 0;
  while (has(k) && n < 10000) {
    n++;
    k = prev(k);
  }
  // The days list is cut at 90 days: a longer streak is counted from the stored value, while it still reaches today or yesterday.
  if (stored && (stored.last === today || stored.last === prev(today))) return Math.max(n, stored.count);
  return n;
}

export interface DailyStatus {
  key: string;
  seedText: string;
  day: DailyDay | null;
  streak: number;
}

export function dailyStatus(now = Date.now()): DailyStatus {
  const key = dayKey(now);
  const days = loadDays();
  return { key, seedText: dailySeedText(key), day: days[key] ?? null, streak: streak(days, key, loadStreak()) };
}
