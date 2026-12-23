import { MAX_PLAYERS, type HitData, type HotSeatInfo, type Msg, type NetState, type PlayerInfo, type ResultRow } from './protocol';
import type { GameMode } from '../physics/tuning';
import { isCondition, type Condition } from '../track/conditions';
import { MAX_SPLITS } from '../race/course';

/** Number of values in a rider state (see encodePose). */
export const STATE_LEN = 20;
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
  [0, 1], // foot (dab)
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
    if (x.as !== undefined && typeof x.as !== 'boolean') return null;
    out.push({ ...p, ...(x.as ? { as: true } : {}), time: time as number | null, score });
  }
  return out;
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const modeOk = (v: unknown): v is GameMode => v === 'race' || v === 'h2h';
/** The track condition: dry, damp or wet only. */
const condOk = (v: unknown): v is Condition => isCondition(v);
/** A time penalty: whole seconds, 0..MAX_TIME. Anything else counts as 0. */
const penalty = (v: unknown): number => (finite(v) && v >= 0 && v <= MAX_TIME ? Math.round(v) : 0);
const seedOk = (v: unknown): v is number => finite(v) && Math.abs(v) <= 2 ** 53;

/** Largest closing speed (m/s) a hit message may claim; more is clamped. */
export const MAX_HIT_REL = 25;

/** The hit fields: positions in the world range, a closing speed (clamped) and a race time. Null when invalid. */
export function sanitiseHit(raw: Record<string, unknown>): HitData | null {
  const { x, z, rel, time } = raw;
  if (!finite(x) || !finite(z) || Math.abs(x) > 20000 || Math.abs(z) > 20000) return null;
  if (!finite(rel) || rel < 0) return null;
  if (!finite(time) || time < 0 || time > MAX_TIME) return null;
  return { x, z, rel: Math.min(MAX_HIT_REL, rel), time };
}

/** Validate a message a client sent to the host. Returns null to drop it. Only hello, state, finish and hit are allowed. */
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
      return { t: 'finish', id: '', time: raw.time, score, pen: penalty(raw.pen), ...(raw.as === true ? { as: true } : {}) };
    }
    case 'split': {
      // Any `id` in the message is ignored: the host takes the sender from the connection.
      if (!Number.isInteger(raw.i) || (raw.i as number) < 0 || (raw.i as number) >= MAX_SPLITS) return null;
      if (!finite(raw.time) || raw.time < 0 || raw.time > MAX_TIME) return null;
      return { t: 'split', id: '', i: raw.i as number, time: raw.time, pen: penalty(raw.pen), ...(raw.as === true ? { as: true } : {}) };
    }
    case 'hit': {
      // Any `from` in the message is ignored: the host takes the sender from the connection.
      if (!isStr(raw.to, MAX_ID) || !raw.to) return null;
      const h = sanitiseHit(raw);
      return h ? { t: 'hit', to: raw.to, from: '', ...h } : null;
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
      if (!players || !isStr(raw.you, MAX_ID) || !seedOk(raw.seed) || typeof raw.fillAi !== 'boolean' || !modeOk(raw.mode) || !condOk(raw.cond)) return null;
      return { t: 'welcome', you: raw.you, players, seed: raw.seed, fillAi: raw.fillAi, mode: raw.mode, cond: raw.cond };
    }
    case 'lobby': {
      const players = sanitisePlayers(raw.players);
      if (!players || !seedOk(raw.seed) || typeof raw.fillAi !== 'boolean' || !modeOk(raw.mode) || !condOk(raw.cond)) return null;
      return { t: 'lobby', players, seed: raw.seed, fillAi: raw.fillAi, mode: raw.mode, cond: raw.cond };
    }
    case 'reject':
      return isStr(raw.reason, 200) ? { t: 'reject', reason: raw.reason } : null;
    case 'start': {
      const players = sanitisePlayers(raw.players);
      if (!players || !players.length || !seedOk(raw.seed) || !finite(raw.countdown) || !modeOk(raw.mode) || !condOk(raw.cond)) return null;
      return { t: 'start', seed: raw.seed, players, countdown: Math.min(30, Math.max(0, raw.countdown)), mode: raw.mode, cond: raw.cond };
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
    case 'split': {
      if (!isStr(raw.id, MAX_ID) || !raw.id || !Number.isInteger(raw.i) || (raw.i as number) < 0 || (raw.i as number) >= MAX_SPLITS) return null;
      if (!finite(raw.time) || raw.time < 0 || raw.time > MAX_TIME * 2) return null;
      return { t: 'split', id: raw.id, i: raw.i as number, time: raw.time, pen: 0, ...(raw.as === true ? { as: true } : {}) };
    }
    case 'hotseat': {
      if (raw.hot === null) return { t: 'hotseat', hot: null };
      const h = raw.hot;
      if (!isObj(h) || typeof h.name !== 'string' || h.name.length > 64 || !finite(h.time) || h.time <= 0 || h.time > MAX_TIME * 2) return null;
      const hot: HotSeatInfo = { name: cleanName(h.name), time: h.time };
      return { t: 'hotseat', hot };
    }
    case 'hit': {
      if (!isStr(raw.to, MAX_ID) || !raw.to || !isStr(raw.from, MAX_ID) || !raw.from || raw.from === raw.to) return null;
      const h = sanitiseHit(raw);
      return h ? { t: 'hit', to: raw.to, from: raw.from, ...h } : null;
    }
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

// ------------------------------------------------------------------ hit check (victim side)

/** Tolerances for a hit message. Generous, because each client sees the others about 0.1 to 0.3 s late. */
export const HIT_CHECK = {
  /** At most one accepted hit per attacker in this time (ms). */
  rateMs: 700,
  /** Largest difference between the attacker's race time and ours (s). */
  timeTol: 2.5,
  /** The claimed attacker position must be this close (m) to where we see the attacker, ... */
  attackerTol: 3,
  /** ... allowing for the attacker to be this far ahead of (s) or behind (s) our view of it. */
  attackerLead: 0.45,
  attackerLag: 0.25,
  /** The claimed attacker position must be this close (m) to one of our own positions in the last `trailMs`. */
  victimReach: 3.2,
  trailMs: 1200,
  /** A claimed closing speed is cut to the speed difference we see plus this (m/s): room for a shove lunge. */
  relSlack: 8,
  /** The same attacker takes the same victim down at most once in this time (ms). */
  takedownPairMs: 8000,
};

/** A remote rider whose snapshots move faster than `maxSpeed` (plus `slack` m) is a cheat or a teleport: it is not solid. */
export const MOTION = { maxSpeed: 45, slack: 6, suspectMs: 4000, maxReported: 50 };

/**
 * Watches the snapshots of one remote rider. A snapshot that is further from the last one than a rider can
 * travel in the time between them (or that reports an impossible speed) makes the rider untouchable for a few
 * seconds: it cannot hit anyone, and nobody can hit it through it. A checkpoint reset looks the same, and the
 * rider is also immune for a moment after it.
 */
export class MotionWatch {
  private ax = NaN;
  private az = 0;
  private at = 0;
  /** The clock time (ms) until which the rider is suspect. */
  until = 0;
  /** Jumps seen so far (for tests and debugging). */
  jumps = 0;

  /** Add a snapshot. Returns true when it is a jump. */
  push(now: number, x: number, z: number, speed: number): boolean {
    let jump = speed > MOTION.maxReported;
    if (Number.isFinite(this.ax)) {
      const allowed = (MOTION.maxSpeed * Math.max(0, now - this.at)) / 1000 + MOTION.slack;
      if (Math.hypot(x - this.ax, z - this.az) > allowed) jump = true;
    }
    this.ax = x;
    this.az = z;
    this.at = now;
    if (jump) {
      this.jumps++;
      this.until = now + MOTION.suspectMs;
    }
    return jump;
  }

  suspect(now: number): boolean {
    return now < this.until;
  }
}

export interface TrailPoint {
  /** Clock time (ms). */
  t: number;
  x: number;
  z: number;
}

export interface HitView {
  /** Our own (victim) positions, oldest first. */
  trail: readonly TrailPoint[];
  victim: { x: number; z: number; vx: number; vz: number; canCrash: boolean };
  /** The attacker as we see it now, or null when we do not know the rider. */
  attacker: { x: number; z: number; vx: number; vz: number } | null;
  raceTime: number;
  now: number;
  /** When we last accepted a hit from this attacker (ms), if ever. */
  lastAcceptedAt?: number;
  /** When this attacker last took us down (ms), if ever. */
  lastTakedownAt?: number;
}

/** `px/pz`: our own position that the hit matched (where the attacker saw us). */
export type HitVerdict = { ok: false; reason: string } | { ok: true; nx: number; nz: number; rel: number; px: number; pz: number };

function distToSegment(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const dx = bx - ax;
  const dz = bz - az;
  const l2 = dx * dx + dz * dz;
  const t = l2 > 1e-9 ? Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / l2)) : 0;
  return Math.hypot(px - (ax + dx * t), pz - (az + dz * t));
}

/**
 * Victim side: is a hit message believable from what we see? It must be recent, not too frequent, from where we
 * see the attacker, and close to where we were. Returns the contact normal (attacker to victim) and the closing
 * speed we accept, or the reason to ignore it.
 */
export function checkHit(h: HitData, v: HitView): HitVerdict {
  const C = HIT_CHECK;
  if (!v.attacker) return { ok: false, reason: 'unknown attacker' };
  if (!v.victim.canCrash) return { ok: false, reason: 'immune' };
  if (v.lastAcceptedAt !== undefined && v.now - v.lastAcceptedAt < C.rateMs) return { ok: false, reason: 'rate' };
  if (v.lastTakedownAt !== undefined && v.now - v.lastTakedownAt < C.takedownPairMs) return { ok: false, reason: 'pair limit' };
  if (!(Math.abs(h.time - v.raceTime) <= C.timeTol)) return { ok: false, reason: 'time' };
  const a = v.attacker;
  const far = distToSegment(h.x, h.z, a.x - a.vx * C.attackerLag, a.z - a.vz * C.attackerLag, a.x + a.vx * C.attackerLead, a.z + a.vz * C.attackerLead);
  if (!(far <= C.attackerTol)) return { ok: false, reason: 'attacker not there' };
  let best = Math.hypot(h.x - v.victim.x, h.z - v.victim.z);
  let bx = v.victim.x;
  let bz = v.victim.z;
  for (const p of v.trail) {
    if (v.now - p.t > C.trailMs) continue;
    const d = Math.hypot(h.x - p.x, h.z - p.z);
    if (d < best) {
      best = d;
      bx = p.x;
      bz = p.z;
    }
  }
  if (!(best <= C.victimReach)) return { ok: false, reason: 'out of reach' };
  let nx = bx - h.x;
  let nz = bz - h.z;
  const l = Math.hypot(nx, nz);
  if (l > 0.05) {
    nx /= l;
    nz /= l;
  } else {
    // On top of each other: use the attacker's motion relative to us.
    const rx = a.vx - v.victim.vx;
    const rz = a.vz - v.victim.vz;
    const rl = Math.hypot(rx, rz) || 1;
    nx = rx / rl;
    nz = rz / rl;
  }
  const seen = Math.hypot(a.vx - v.victim.vx, a.vz - v.victim.vz);
  const rel = Math.min(h.rel, seen + C.relSlack, MAX_HIT_REL);
  return { ok: true, nx, nz, rel, px: bx, pz: bz };
}

// ------------------------------------------------------------------ split check (host side)

/**
 * What the host believes from a remote rider, per mode. Race is capped at 25 m/s on the ground (honest runs take
 * 199 to 210 s on 2526 m), so a progress above 26 m/s is a forged one. Head-to-head has boost and a ground limit of
 * 48 m/s. `wallFloor` is the lowest share of the host's own clock that a reported time may have: a slow device
 * runs its clock slow, but a rider cannot be much faster than the host's clock.
 */
export const PROGRESS_LIMITS: Record<GameMode, { speed: number; wallFloor: number }> = {
  race: { speed: 26, wallFloor: 0.95 },
  h2h: { speed: 40, wallFloor: 0.7 },
};

/** The most track progress (m) a remote rider can have made after `wall` seconds, with a small allowance. */
export function creditedProgress(mode: GameMode, wall: number): number {
  return PROGRESS_LIMITS[mode].speed * Math.max(0, wall) + 10;
}

/**
 * Host: the finish time (with the penalty) that is believed for a reported `time`. A low time is not rejected, but it
 * is raised to the progress limit of the mode and to the floor from the host's clock.
 */
/**
 * The share of the AI reference time (the fastest AI run on the seed, see race/reference.ts) that is the least Race time
 * the host believes: for a finish, and for a split (scaled by the share of the course, with more room).
 */
export const REF_FLOOR = { finish: 0.75, split: 0.6 };

export function believedTime(mode: GameMode, time: number, pen: number, wall: number, distance: number, minTime = 0): number {
  const L = PROGRESS_LIMITS[mode];
  return Math.max(time, wall * L.wallFloor, distance / L.speed, minTime) + pen;
}

export interface SplitView {
  /** Split points (track s), from the deterministic course. */
  splitS: readonly number[];
  /** The game mode: it sets the speed limit and the clock floor. */
  mode: GameMode;
  startS: number;
  /** Race: the finish line (track s) and the AI reference time (s) for the seed, when the host has it. */
  finishS?: number;
  refTime?: number | null;
  /** The most progress (track s) the host has seen and can believe from this rider. */
  credS: number;
  /** Seconds since the start on the host's clock. */
  wall: number;
  /** The last split index accepted from this rider (-1: none), its race clock time and penalty. */
  last: number;
  lastTime: number;
  lastPen: number;
}

export type SplitVerdict = { ok: false; reason: string } | { ok: true; time: number };

/**
 * Host: is a split message believable? The same rules as for a finish: the clock time may not be ahead of the
 * host's clock, the host must have seen the rider near the split, splits come in order, penalties never go down.
 * A low time is raised to what the host can believe (a slow device runs its clock slow). The result has the
 * penalty in it.
 */
export function checkSplit(i: number, time: number, pen: number, v: SplitView): SplitVerdict {
  if (!Number.isInteger(i) || i < 0 || i >= v.splitS.length) return { ok: false, reason: 'no such split' };
  if (i <= v.last) return { ok: false, reason: 'out of order' };
  if (!(time >= 0) || !(time <= v.wall + 2.5)) return { ok: false, reason: 'time ahead of the host' };
  if (!(time >= v.lastTime)) return { ok: false, reason: 'time went back' };
  if (!(pen >= v.lastPen) || pen % 5 !== 0) return { ok: false, reason: 'bad penalty' };
  if (!(v.credS >= v.splitS[i] - 15)) return { ok: false, reason: 'not seen there' };
  let minTime = 0;
  if (v.mode === 'race' && v.refTime && v.finishS && v.finishS > v.startS) minTime = REF_FLOOR.split * v.refTime * Math.min(1, (v.splitS[i] - v.startS) / (v.finishS - v.startS));
  return { ok: true, time: believedTime(v.mode, time, pen, v.wall, v.splitS[i] - v.startS, minTime) };
}
