import { TRACK_GEN } from '../track/version';
import { isGhostRun, type GhostRun } from './ghost';

/**
 * Race records in localStorage, per track seed: the personal best (with its ghost) and the hot seat (the best
 * finisher seen on this seed: you, an AI rider or a rider in a room, with a ghost when we recorded one).
 * Ghosts of at most MAX_SEEDS seeds are kept; the oldest go first.
 * Every key has the track generator version (`g2`): a seed builds another track in another version, so a record of
 * an older version is never read. Keys of the first version (no `g`) are removed on the first save.
 */
const G = `g${TRACK_GEN}`;
const PB = (seed: number) => `downhill.pb.${G}.${seed}`;
const PBA = (seed: number) => `downhill.pba.${G}.${seed}`;
const HOT = (seed: number) => `downhill.hotseat.${G}.${seed}`;
const INDEX = `downhill.ghostSeeds.${G}`;
const MAX_SEEDS = 24;

export interface HotSeat {
  name: string;
  time: number;
  splits: number[];
  ai: boolean;
  ghost: GhostRun | null;
}

function remove(key: string) {
  try {
    localStorage.removeItem(key);
  } catch {
    /* ignore */
  }
}

/** Read a JSON value. A value that does not parse is removed, so it cannot break the next run. */
function read(key: string): unknown {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(key);
    return JSON.parse(raw || 'null');
  } catch {
    if (raw !== null) remove(key);
    return null;
  }
}

/** The longest believable Race time (s) and the shortest: a record outside this range is damaged or forged. */
export const MIN_RECORD_TIME = 20;
export const MAX_RECORD_TIME = 3600;
const MAX_SPLIT_COUNT = 16;
const plausibleTime = (t: unknown): t is number => typeof t === 'number' && Number.isFinite(t) && t >= MIN_RECORD_TIME && t <= MAX_RECORD_TIME;

/** Remove a stored record that cannot be played (used when the ghost data is damaged). */
export function discardRecord(seed: number, run: GhostRun) {
  for (const key of [PB(seed), PBA(seed), HOT(seed)]) {
    const v = read(key) as { data?: unknown; ghost?: { data?: unknown } } | null;
    if (!v) continue;
    if (v.data === run.data) remove(key);
    else if (v.ghost && v.ghost.data === run.data) write(key, { ...v, ghost: null });
  }
}

function write(key: string, v: unknown): boolean {
  try {
    localStorage.setItem(key, JSON.stringify(v));
    return true;
  } catch {
    return false;
  }
}

/** Remove the records of an older generator version (keys without a `g<n>` part, or with a lower one). */
export function removeOldRecords() {
  try {
    const old: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k) continue;
      const m = /^downhill\.(?:pb|pba|hotseat)\.(?:g(\d+)\.)?\d+$/.exec(k);
      // Only older versions go: a newer build open in another tab keeps its records.
      if (m && (m[1] === undefined || Number(m[1]) < TRACK_GEN)) old.push(k);
      else {
        const g = /^downhill\.ghostSeeds(?:\.g(\d+))?$/.exec(k);
        if (g && k !== INDEX && (g[1] === undefined || Number(g[1]) < TRACK_GEN)) old.push(k);
      }
    }
    for (const k of old) localStorage.removeItem(k);
  } catch {
    /* ignore */
  }
}

/** Keep the seed list short: the seeds used last stay. */
function touch(seed: number) {
  removeOldRecords();
  let list = read(INDEX);
  if (!Array.isArray(list)) list = [];
  const seeds = (list as unknown[]).filter((s): s is number => typeof s === 'number' && s !== seed);
  seeds.push(seed);
  while (seeds.length > MAX_SEEDS) {
    const old = seeds.shift()!;
    try {
      localStorage.removeItem(PB(old));
      localStorage.removeItem(PBA(old));
      localStorage.removeItem(HOT(old));
    } catch {
      /* ignore */
    }
  }
  write(INDEX, seeds);
}

export function loadPb(seed: number, assisted = false): GhostRun | null {
  const key = assisted ? PBA(seed) : PB(seed);
  const v = read(key);
  if (v === null) return null;
  if (isGhostRun(v, seed) && plausibleTime(v.time)) return v;
  remove(key);
  return null;
}

/**
 * Save a run as the personal best when it is faster. Returns true when it is the new best.
 * An assisted run (`run.as` is not empty) has its own record: it never replaces the unassisted personal best.
 */
export function savePbIfBetter(run: GhostRun): boolean {
  if (!plausibleTime(run.time)) return false;
  const assisted = !!run.as;
  const old = loadPb(run.seed, assisted);
  if (old && old.time <= run.time) return false;
  touch(run.seed);
  return write(assisted ? PBA(run.seed) : PB(run.seed), run);
}

export function loadHotSeat(seed: number): HotSeat | null {
  const key = HOT(seed);
  const v = read(key) as Partial<HotSeat> | null;
  if (v === null) return null;
  if (typeof v !== 'object' || typeof v.name !== 'string' || !plausibleTime(v.time) || !Array.isArray(v.splits) || v.splits.length > MAX_SPLIT_COUNT) {
    remove(key);
    return null;
  }
  // A split that is not a number becomes -1 (not crossed); the other splits keep their index.
  const splits = v.splits.map((x) => (typeof x === 'number' && Number.isFinite(x) ? x : -1));
  const ghost = isGhostRun(v.ghost, seed) && plausibleTime(v.ghost.time) ? v.ghost : null;
  return { name: v.name.slice(0, 16), time: v.time, splits, ai: !!v.ai, ghost };
}

/** A finisher takes the hot seat when it is faster than the holder. Returns true when it does. */
export function offerHotSeat(seed: number, h: HotSeat): boolean {
  if (!plausibleTime(h.time)) return false;
  const old = loadHotSeat(seed);
  if (old && old.time <= h.time) return false;
  touch(seed);
  if (!write(HOT(seed), h) && h.ghost) return write(HOT(seed), { ...h, ghost: null });
  return true;
}

/** First-run riding tips that were already shown. */
const TIPS = 'downhill.tipsShown';

export function tipsShown(): Set<string> {
  const v = read(TIPS);
  return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
}

export function markTipShown(id: string) {
  const s = tipsShown();
  s.add(id);
  write(TIPS, [...s]);
}
