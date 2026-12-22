import { MAX_PLAYERS, type Msg, type NetState, type PlayerInfo, type ResultRow } from './protocol';

/** Number of values in a rider state (see encodePose). */
export const STATE_LEN = 19;
/** Longest accepted id string. */
const MAX_ID = 64;
/** Highest race time in seconds that is accepted. */
export const MAX_TIME = 3600;
const MAX_SCORE = 1e7;

/** [min, max] for each value of a rider state, in the order of encodePose. */
const RANGES: readonly (readonly [number, number])[] = [
  [-20000, 20000], // x
  [-2000, 5000], // y
  [-20000, 20000], // z
  [-1000, 1000], // yaw
  [-4, 4], // pitch
  [-4, 4], // roll
  [-1000, 1000], // flip
  [-1000, 1000], // spin
  [0, 1], // grab
  [0, 16], // grabKind
  [0, 2], // crouch
  [0, 100], // crash
  [0, 1], // ghost
  [0, 120], // speed
  [0, 100000], // s
  [0, 1], // boosting
  [0, 1], // grounded
  [-1, MAX_TIME], // finish time (-1: none)
  [0, MAX_SCORE], // score
];

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isStr = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max;

/** A rider state: exactly STATE_LEN finite numbers. Values are clamped to sane ranges. Returns null when invalid. */
export function sanitiseState(a: unknown): NetState | null {
  if (!Array.isArray(a) || a.length !== STATE_LEN) return null;
  const out: number[] = new Array(STATE_LEN);
  for (let i = 0; i < STATE_LEN; i++) {
    const v = a[i];
    if (typeof v !== 'number' || !Number.isFinite(v)) return null;
    const [lo, hi] = RANGES[i];
    out[i] = v < lo ? lo : v > hi ? hi : v;
  }
  return out;
}

export function cleanName(n: unknown): string {
  return (typeof n === 'string' ? n : 'Rider').replace(/[<>]/g, '').trim().slice(0, 16) || 'Rider';
}

function player(p: unknown): PlayerInfo | null {
  if (!isObj(p) || !isStr(p.id, MAX_ID) || !p.id) return null;
  if (typeof p.slot !== 'number' || !Number.isInteger(p.slot) || p.slot < 0 || p.slot >= MAX_PLAYERS) return null;
  if (typeof p.name !== 'string' || p.name.length > 64) return null;
  if (p.ai !== undefined && typeof p.ai !== 'boolean') return null;
  const out: PlayerInfo = { id: p.id, name: cleanName(p.name), slot: p.slot };
  if (p.ai) out.ai = true;
  return out;
}

/** A list of 1..MAX_PLAYERS players with unique ids and slots. */
export function sanitisePlayers(a: unknown): PlayerInfo[] | null {
  if (!Array.isArray(a) || a.length > MAX_PLAYERS) return null;
  const out: PlayerInfo[] = [];
  const ids = new Set<string>();
  const slots = new Set<number>();
  for (const x of a) {
    const p = player(x);
    if (!p || ids.has(p.id) || slots.has(p.slot)) return null;
    ids.add(p.id);
    slots.add(p.slot);
    out.push(p);
  }
  return out;
}

export function sanitiseResults(a: unknown): ResultRow[] | null {
  if (!Array.isArray(a) || a.length > MAX_PLAYERS) return null;
  const out: ResultRow[] = [];
  for (const x of a) {
    const p = player(x);
    if (!p || !isObj(x)) return null;
    const time = x.time;
    if (time !== null && (typeof time !== 'number' || !Number.isFinite(time) || time < 0 || time > MAX_TIME)) return null;
    const score = x.score;
    if (typeof score !== 'number' || !Number.isFinite(score) || score < 0 || score > MAX_SCORE) return null;
    out.push({ ...p, time: time as number | null, score });
  }
  return out;
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const seedOk = (v: unknown): v is number => finite(v) && Math.abs(v) <= 2 ** 53;

/** Validate a message a client sent to the host. Returns null to drop it. Only hello, state and finish are allowed. */
export function parseClientMsg(raw: unknown): Msg | null {
  if (!isObj(raw)) return null;
  switch (raw.t) {
    case 'hello':
      if (!isStr(raw.name, 64) || !finite(raw.v)) return null;
      return { t: 'hello', name: cleanName(raw.name), v: raw.v };
    case 'state': {
      const st = sanitiseState(raw.st);
      return st ? { t: 'state', id: '', st } : null;
    }
    case 'finish': {
      if (!finite(raw.time) || raw.time < 0 || raw.time > MAX_TIME) return null;
      const score = finite(raw.score) ? Math.min(MAX_SCORE, Math.max(0, raw.score)) : 0;
      return { t: 'finish', id: '', time: raw.time, score };
    }
    default:
      return null;
  }
}

/** Validate a message the host sent to a client. Returns null to drop it. */
export function parseHostMsg(raw: unknown): Msg | null {
  if (!isObj(raw)) return null;
  switch (raw.t) {
    case 'welcome': {
      const players = sanitisePlayers(raw.players);
      if (!players || !isStr(raw.you, MAX_ID) || !seedOk(raw.seed) || typeof raw.fillAi !== 'boolean') return null;
      return { t: 'welcome', you: raw.you, players, seed: raw.seed, fillAi: raw.fillAi };
    }
    case 'lobby': {
      const players = sanitisePlayers(raw.players);
      if (!players || !seedOk(raw.seed) || typeof raw.fillAi !== 'boolean') return null;
      return { t: 'lobby', players, seed: raw.seed, fillAi: raw.fillAi };
    }
    case 'reject':
      return isStr(raw.reason, 200) ? { t: 'reject', reason: raw.reason } : null;
    case 'start': {
      const players = sanitisePlayers(raw.players);
      if (!players || !players.length || !seedOk(raw.seed) || !finite(raw.countdown)) return null;
      return { t: 'start', seed: raw.seed, players, countdown: Math.min(30, Math.max(0, raw.countdown)) };
    }
    case 'state': {
      const st = sanitiseState(raw.st);
      return st && isStr(raw.id, MAX_ID) ? { t: 'state', id: raw.id, st } : null;
    }
    case 'states': {
      if (!Array.isArray(raw.list) || raw.list.length > MAX_PLAYERS) return null;
      const list: [string, NetState][] = [];
      for (const e of raw.list) {
        if (!Array.isArray(e) || e.length !== 2 || !isStr(e[0], MAX_ID)) return null;
        const st = sanitiseState(e[1]);
        if (!st) return null;
        list.push([e[0], st]);
      }
      return { t: 'states', list };
    }
    case 'results': {
      const rows = sanitiseResults(raw.rows);
      return rows && typeof raw.final === 'boolean' ? { t: 'results', rows, final: raw.final } : null;
    }
    case 'left':
      return isStr(raw.id, MAX_ID) ? { t: 'left', id: raw.id } : null;
    default:
      return null;
  }
}

/** Token bucket: about `rate` messages per second, with a short burst. */
export class RateLimiter {
  private tokens: number;
  private last: number;
  constructor(
    private rate = 30,
    private burst = 45,
    now = performance.now(),
  ) {
    this.tokens = burst;
    this.last = now;
  }
  /** True when the message may pass. */
  allow(now = performance.now()): boolean {
    this.tokens = Math.min(this.burst, this.tokens + ((now - this.last) / 1000) * this.rate);
    this.last = now;
    if (this.tokens < 1) return false;
    this.tokens -= 1;
    return true;
  }
}
