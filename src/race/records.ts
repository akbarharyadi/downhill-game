import { isGhostRun, type GhostRun } from './ghost';

/**
 * Race records in localStorage, per track seed: the personal best (with its ghost) and the hot seat (the best
 * finisher seen on this seed: you, an AI rider or a rider in a room, with a ghost when we recorded one).
 * Ghosts of at most MAX_SEEDS seeds are kept; the oldest go first.
 */
const PB = (seed: number) => `downhill.pb.${seed}`;
const HOT = (seed: number) => `downhill.hotseat.${seed}`;
const INDEX = 'downhill.ghostSeeds';
const MAX_SEEDS = 24;

export interface HotSeat {
  name: string;
  time: number;
  splits: number[];
  ai: boolean;
  ghost: GhostRun | null;
}

function read(key: string): unknown {
  try {
    return JSON.parse(localStorage.getItem(key) || 'null');
  } catch {
    return null;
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

/** Keep the seed list short: the seeds used last stay. */
function touch(seed: number) {
  let list = read(INDEX);
  if (!Array.isArray(list)) list = [];
  const seeds = (list as unknown[]).filter((s): s is number => typeof s === 'number' && s !== seed);
  seeds.push(seed);
  while (seeds.length > MAX_SEEDS) {
    const old = seeds.shift()!;
    try {
      localStorage.removeItem(PB(old));
      localStorage.removeItem(HOT(old));
    } catch {
      /* ignore */
    }
  }
  write(INDEX, seeds);
}

export function loadPb(seed: number): GhostRun | null {
  const v = read(PB(seed));
  return isGhostRun(v, seed) ? v : null;
}

/** Save a run as the personal best when it is faster. Returns true when it is the new best. */
export function savePbIfBetter(run: GhostRun): boolean {
  const old = loadPb(run.seed);
  if (old && old.time <= run.time) return false;
  touch(run.seed);
  return write(PB(run.seed), run);
}

export function loadHotSeat(seed: number): HotSeat | null {
  const v = read(HOT(seed)) as Partial<HotSeat> | null;
  if (!v || typeof v.name !== 'string' || typeof v.time !== 'number' || !Number.isFinite(v.time) || !Array.isArray(v.splits)) return null;
  return { name: v.name.slice(0, 16), time: v.time, splits: v.splits.filter((x) => typeof x === 'number'), ai: !!v.ai, ghost: isGhostRun(v.ghost, seed) ? v.ghost : null };
}

/** A finisher takes the hot seat when it is faster than the holder. Returns true when it does. */
export function offerHotSeat(seed: number, h: HotSeat): boolean {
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
