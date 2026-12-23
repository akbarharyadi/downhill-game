import { Rng, hashSeed } from '../util/rng';
import { TRACK_GEN } from '../track/version';
import { isCondition, seededCondition, type Condition } from '../track/conditions';
import type { AiProfile } from '../ai/ai';
import { clamp } from '../util/math';

/**
 * A race weekend, like a real downhill World Cup round, solo against an AI field:
 * - Practice: free runs. Your best time shows. The field rides one practice run each.
 * - Q1: one ranked run each. The fastest `Q1_TO_FINAL` go to the final; the others ride Q2.
 * - Q2: one run each for the others. The fastest `Q2_TO_FINAL` of them go to the final too.
 * - Final: the slowest qualifier starts first, the fastest qualifier last. The fastest finisher sits in the hot seat
 *   until someone beats the time.
 * A seeded forecast gives the condition of each session; rain can come in the middle of a session (the later starters
 * ride in the rain). In the wet, every run wears the track (mud ruts): later runs ride deeper ruts.
 *
 * Everything here is pure data and rules (no DOM, no rendering), so the tests can drive a whole weekend.
 */

export type SessionId = 'practice' | 'q1' | 'q2' | 'final';
export const SESSIONS: readonly SessionId[] = ['practice', 'q1', 'q2', 'final'];
export const SESSION_LABEL: Record<SessionId, string> = { practice: 'Practice', q1: 'Qualifying 1', q2: 'Qualifying 2', final: 'Final' };

/** AI riders in the field (the player makes one more). */
export const FIELD_AI = 15;
export const Q1_TO_FINAL = 6;
export const Q2_TO_FINAL = 4;
/** Rider-runs in the wet that make the wear 1 (fully rutted). */
export const WEAR_RUNS = 60;
/** Practice runs of the player that add wear (more runs add none: practice cannot ruin the track for the others). */
export const PRACTICE_WEAR_RUNS = 10;

/**
 * Points (an original table in the style of the World Cup). Final places 1 to 10; riders that did not reach the final
 * get points by their Q2 place; the five fastest of Q1 get qualifying points on top.
 */
export const FINAL_POINTS = [100, 80, 65, 55, 48, 42, 37, 33, 30, 27];
export const Q2_POINTS = [20, 17, 15, 13, 11, 10];
export const QUALI_POINTS = [12, 9, 7, 5, 3];

/** The weather of one session: the condition, and a change of the weather after some riders have started. */
export interface SessionWeather {
  cond: Condition;
  /** From this start position (0-based) on, the riders ride in `to`. */
  turnAt?: number;
  to?: Condition;
  /** How hard the rain is when `to` is wet (0.4 to 1; left out: 1). A shower has less effect on grip and rolling than a downpour. */
  strength?: number;
  /** Fresh rain: the first riders after the turn find the track damp, not yet wet (2 or 3; left out: 0). */
  fresh?: number;
}
/** The weakest rain of a forecast. */
export const MIN_RAIN = 0.4;
export type Forecast = Record<SessionId, SessionWeather>;

export interface FieldRider {
  id: string;
  name: string;
  /** The player is the one rider that is not AI. */
  ai: boolean;
  /** AI riding numbers (see ai/ai.ts). */
  skill: number;
  style: number;
  line: number;
  seed: number;
  risk: number;
}

/** A result of one rider in a session: the time (penalties in it), or null for a rider that did not finish. */
export type Times = Record<string, number | null>;

export interface WeekendState {
  v: 1;
  /** The track generator version (a weekend of another version is not continued: the track is not the same). */
  g: number;
  /** The venue: the track seed, the seed text and a name. */
  seed: number;
  seedText: string;
  venue: string;
  /** A round of a series, or null for a single weekend. */
  series: { id: string; round: number } | null;
  forecast: Forecast;
  field: FieldRider[];
  /** The session that is next (or on), or 'done'. */
  stage: SessionId | 'done';
  /** Practice: the player's runs and best time, and the field's practice times. */
  practice: { runs: number; best: number | null; times: Times };
  q1: Times | null;
  q2: Times | null;
  final: Times | null;
  /**
   * The player's run of the session that is on (Q1, Q2 or the final), before the session is complete: the AI times are
   * computed again when the weekend is continued (they are deterministic), the player's time is kept here.
   */
  pending?: { session: SessionId; time: number | null } | null;
  /** The weekend was made at this time (ms). */
  created: number;
  /** Save counter: a tab that finds a newer save in the storage does not overwrite it (see saveWeekend). */
  rev?: number;
}

export const PLAYER_ID = 'me';

/**
 * Original rider names for the AI field (first name and family name). The same list is used for every series, in an
 * order from the seed.
 */
const FIRST = ['Ana', 'Tomas', 'Ines', 'Rafe', 'Mika', 'Jory', 'Lena', 'Odo', 'Sela', 'Bram', 'Kaia', 'Nils', 'Tove', 'Emil', 'Rosa', 'Iker', 'Wren', 'Pavo', 'Ilsa', 'Coen'];
const LAST = ['Krell', 'Vey', 'Dunmore', 'Aldo', 'Strand', 'Pike', 'Oyen', 'Marr', 'Tessin', 'Halloran', 'Fenn', 'Brask', 'Lindqvist', 'Corvo', 'Saelen', 'Ruiz', 'Achterberg', 'Moll', 'Varga', 'Quill'];

/** The AI field of a seed: 15 riders, skills spread from about 0.86 to 1.01, each with its own style and line. */
export function makeField(seed: number, playerName: string): FieldRider[] {
  const rng = new Rng((seed ^ 0xf1e1d) >>> 0);
  const first = shuffle([...FIRST], rng);
  const last = shuffle([...LAST], rng);
  const out: FieldRider[] = [{ id: PLAYER_ID, name: cleanPlayerName(playerName), ai: false, skill: 1, style: 0.5, line: 0, seed: 1, risk: 0.5 }];
  for (let i = 0; i < FIELD_AI; i++) {
    out.push({
      id: `f${i}`,
      name: `${first[i % first.length]} ${last[i % last.length]}`,
      ai: true,
      skill: Math.round((1.01 - (0.15 * i) / (FIELD_AI - 1) + rng.range(-0.012, 0.012)) * 1000) / 1000,
      style: Math.round(rng.range(0.3, 0.85) * 100) / 100,
      line: Math.round(rng.range(-0.3, 0.3) * 100) / 100,
      seed: rng.int(1, 1e6),
      risk: Math.round(rng.next() * 100) / 100,
    });
  }
  return out;
}

function cleanPlayerName(n: string): string {
  // eslint-disable-next-line no-control-regex
  const s = String(n ?? '').replace(/[\u0000-\u001f\u007f<>&"']/g, '').trim().slice(0, 16);
  return s || 'Rider';
}

function shuffle<T>(a: T[], rng: Rng): T[] {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng.next() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/**
 * The forecast of a weekend, from its seed: about a third of the weekends keep the track's own condition all through;
 * the others bring rain into the final (the later starters ride in the rain), rain in qualifying, a wet start that
 * dries out, or a wet weekend.
 */
export function makeForecast(seed: number, fieldSize = FIELD_AI + 1): Forecast {
  const rng = new Rng((seed ^ 0x77e47) >>> 0);
  const base = seededCondition(seed);
  const all = (c: Condition): Forecast => ({ practice: { cond: c }, q1: { cond: c }, q2: { cond: c }, final: { cond: c } });
  const r = rng.next();
  const finalSize = Q1_TO_FINAL + Q2_TO_FINAL;
  const o = FORECAST_ODDS;
  if (r < o.dry) return all(base);
  if (r < o.dry + o.finalRain) {
    // Rain comes during the final (rare): the first starters ride the track's own condition, the next ones a damp
    // track (fresh rain), the later ones the rain. A shower is weaker than a downpour.
    const f = all(base);
    f.q2 = { cond: base === 'dry' && rng.chance(0.5) ? 'damp' : base };
    f.final = { cond: base, turnAt: rng.int(3, finalSize - 3), to: 'wet', strength: Math.round(rng.range(MIN_RAIN, 1) * 100) / 100, fresh: rng.int(2, 3) };
    return f;
  }
  if (r < o.dry + o.finalRain + o.wetStart) {
    // A wet start that dries out.
    return { practice: { cond: 'wet' }, q1: { cond: 'wet' }, q2: { cond: 'damp' }, final: { cond: rng.chance(0.5) ? 'damp' : 'dry' } };
  }
  if (r < o.dry + o.finalRain + o.wetStart + o.allWet) return all('wet');
  // Rain in qualifying: Q1 starts on the track's own condition and turns wet; then it dries to damp for the final.
  return {
    practice: { cond: base },
    q1: { cond: base, turnAt: rng.int(4, fieldSize - 4), to: 'wet', strength: Math.round(rng.range(MIN_RAIN, 1) * 100) / 100, fresh: rng.int(2, 3) },
    q2: { cond: 'wet' },
    final: { cond: 'damp' },
  };
}

/** The odds of the forecast kinds (the rest is rain in qualifying). Rain in the middle of the final is rare: it decides the result. */
export const FORECAST_ODDS = { dry: 0.4, finalRain: 0.1, wetStart: 0.18, allWet: 0.12 };

/** A new weekend at the venue of `seed`. */
export function newWeekend(o: { seed: number; seedText: string; venue: string; playerName: string; fieldSeed?: number; series?: { id: string; round: number } | null; now?: number }): WeekendState {
  return {
    v: 1,
    g: TRACK_GEN,
    seed: o.seed >>> 0,
    seedText: o.seedText,
    venue: o.venue,
    series: o.series ?? null,
    forecast: makeForecast(o.seed >>> 0),
    field: makeField(o.fieldSeed ?? o.seed, o.playerName),
    stage: 'practice',
    practice: { runs: 0, best: null, times: {} },
    q1: null,
    q2: null,
    final: null,
    created: o.now ?? Date.now(),
  };
}

/** The AI profile of a field rider in a session: a small "form on the day" change of the skill (from a hash). */
export function sessionProfile(r: FieldRider, session: SessionId, weekendSeed: number): AiProfile {
  const h = hashSeed(`${weekendSeed}:${r.seed}:${session}`);
  const form = ((h % 1000) / 1000 - 0.5) * 0.024;
  return { skill: clamp(r.skill * (1 + form), 0.8, 1.06), style: r.style, line: r.line, seed: (r.seed + hashSeed(session)) >>> 0, aggression: 0, risk: r.risk };
}

// ---------------------------------------------------------------- order, weather, wear

const byTime = (times: Times) => (a: string, b: string) => {
  const ta = times[a];
  const tb = times[b];
  if (ta == null && tb == null) return a < b ? -1 : 1;
  if (ta == null) return 1;
  if (tb == null) return -1;
  return ta - tb || (a < b ? -1 : 1);
};

/** The riders of a session in start order. Practice and Q1: a seeded order. Q2: the slowest of Q1 first. Final: the slowest qualifier first. */
export function startOrder(w: WeekendState, session: SessionId): string[] {
  if (session === 'practice' || session === 'q1') {
    const ids = w.field.map((r) => r.id);
    return shuffle(ids, new Rng((w.seed ^ (session === 'q1' ? 0x9101 : 0x9100)) >>> 0));
  }
  if (session === 'q2') {
    if (!w.q1) return [];
    return q1Ranking(w).slice(Q1_TO_FINAL).reverse();
  }
  const q = finalists(w);
  // q is fastest first (Q1 qualifiers, then Q2 qualifiers): reverse it.
  return [...q].reverse();
}

/** Q1 ranking, fastest first. */
export function q1Ranking(w: WeekendState): string[] {
  return w.q1 ? Object.keys(w.q1).sort(byTime(w.q1)) : [];
}

/** Q2 ranking, fastest first. */
export function q2Ranking(w: WeekendState): string[] {
  return w.q2 ? Object.keys(w.q2).sort(byTime(w.q2)) : [];
}

/** The finalists, in qualifying order (Q1 qualifiers fastest first, then the Q2 qualifiers fastest first). */
export function finalists(w: WeekendState): string[] {
  const q1 = q1Ranking(w).slice(0, Q1_TO_FINAL);
  const q2 = q2Ranking(w).slice(0, Q2_TO_FINAL);
  return [...q1, ...q2];
}

/** The condition for the rider that starts at `index` in a session. Fresh rain rides as damp for the first riders after the turn. */
export function riderWeather(w: WeekendState, session: SessionId, index: number): Condition {
  const sw = w.forecast[session];
  if (sw.turnAt === undefined || !sw.to || index < sw.turnAt) return sw.cond;
  if (sw.to === 'wet' && index < sw.turnAt + (sw.fresh ?? 0)) return sw.cond === 'wet' ? 'wet' : 'damp';
  return sw.to;
}

/** How hard it rains for the rider that starts at `index` (1 when the whole session is wet or the rain has not turned). */
export function riderRain(w: WeekendState, session: SessionId, index: number): number {
  const sw = w.forecast[session];
  return sw.turnAt !== undefined && sw.to === 'wet' && index >= sw.turnAt ? clamp(sw.strength ?? 1, MIN_RAIN, 1) : 1;
}

/** Rider-runs in the wet in a session before start position `index` (the whole session when index is past the end). */
function wetRunsIn(w: WeekendState, session: SessionId, index: number): number {
  const n = Math.min(index, startOrder(w, session).length);
  let k = 0;
  for (let i = 0; i < n; i++) if (riderWeather(w, session, i) === 'wet') k++;
  if (session === 'practice' && index >= n && w.forecast.practice.cond === 'wet') k += Math.max(0, Math.min(w.practice.runs, PRACTICE_WEAR_RUNS) - 1);
  return k;
}

/** Track wear (0..1) for the rider at `index` of a session: the wet runs before it in this weekend. */
export function riderWear(w: WeekendState, session: SessionId, index: number): number {
  let k = 0;
  for (const s of SESSIONS) {
    if (s === session) {
      // Practice: the field rides at the same time as the player; the wear is that of the start of practice plus the player's own runs.
      k += session === 'practice' ? (w.forecast.practice.cond === 'wet' ? Math.min(w.practice.runs, PRACTICE_WEAR_RUNS) : 0) : wetRunsIn(w, s, index);
      break;
    }
    k += wetRunsIn(w, s, Infinity);
  }
  return clamp(k / WEAR_RUNS, 0, 1);
}

// ---------------------------------------------------------------- progress

/** True when the player rides in this session (Q2 only after missing the final in Q1; the final only as a finalist). */
export function playerRides(w: WeekendState, session: SessionId): boolean {
  if (session === 'practice' || session === 'q1') return true;
  if (session === 'q2') return !!w.q1 && !q1Ranking(w).slice(0, Q1_TO_FINAL).includes(PLAYER_ID);
  return finalists(w).includes(PLAYER_ID);
}

/** The player's start position in a session (-1 when the player does not ride it). */
export function playerIndex(w: WeekendState, session: SessionId): number {
  return playerRides(w, session) ? startOrder(w, session).indexOf(PLAYER_ID) : -1;
}

/**
 * The player starts a ranked run (Q1, Q2 or the final). From now on it counts as a run without a time: a reload, a
 * closed tab or a quit is a DNF, and the run cannot be ridden again. Returns false when the session is not on, or the
 * run was started already.
 */
export function beginRankedRun(w: WeekendState, session: SessionId): boolean {
  if (session === 'practice' || w.stage !== session || w.pending) return false;
  w.pending = { session, time: null };
  return true;
}

/** The player finished the ranked run: the time (with penalties) stands from now on, also after a reload. */
export function finishRankedRun(w: WeekendState, session: SessionId, time: number): boolean {
  if (session === 'practice' || w.stage !== session || !w.pending || w.pending.session !== session || w.pending.time !== null || !isTime(time)) return false;
  w.pending = { session, time };
  return true;
}

/** The player's stored time of the session that is on: undefined (not ridden), null (ridden, no time) or the time. */
export function pendingTime(w: WeekendState, session: SessionId): number | null | undefined {
  return w.pending?.session === session ? w.pending.time : undefined;
}

/** A practice run of the player (time with penalties, or null when the run did not finish). */
export function recordPractice(w: WeekendState, time: number | null) {
  if (w.stage !== 'practice') return;
  w.practice.runs++;
  if (time !== null && (w.practice.best === null || time < w.practice.best)) w.practice.best = time;
  w.practice.times[PLAYER_ID] = w.practice.best;
}

/** The field's practice times (the AI riders ride one practice run each). */
export function recordFieldPractice(w: WeekendState, times: Times) {
  for (const [id, t] of Object.entries(times)) if (id !== PLAYER_ID) w.practice.times[id] = t;
}

/** End practice: Q1 is next. */
export function endPractice(w: WeekendState) {
  if (w.stage === 'practice') w.stage = 'q1';
}

/**
 * The results of a session (every rider of its start order, the player too when the player rode it). The stage moves
 * on: after Q1 to Q2 (or to the final when no one rides Q2), after Q2 to the final, after the final to 'done'.
 */
export function recordSession(w: WeekendState, session: 'q1' | 'q2' | 'final', times: Times) {
  if (w.stage !== session) return;
  const order = startOrder(w, session);
  const out: Times = {};
  for (const id of order) out[id] = Object.prototype.hasOwnProperty.call(times, id) && isTime(times[id]) ? times[id] : null;
  w[session] = out;
  w.pending = null;
  w.stage = session === 'q1' ? 'q2' : session === 'q2' ? 'final' : 'done';
}

const isTime = (t: unknown): t is number => typeof t === 'number' && Number.isFinite(t) && t > 0;

// ---------------------------------------------------------------- points

export interface WeekendRow {
  id: string;
  name: string;
  /** 1-based place in the weekend. */
  place: number;
  /** The final time, or the Q2 time for a rider that did not reach the final (null: did not finish). */
  time: number | null;
  /** 'final' or 'q2' (where the place comes from). */
  from: 'final' | 'q2';
  points: number;
  /** Qualifying points (part of `points`). */
  quali: number;
}

/** The weekend classification with points: finalists by their final time, then the others by their Q2 time. */
export function weekendResults(w: WeekendState): WeekendRow[] {
  if (!w.final || !w.q1 || !w.q2) return [];
  const name = (id: string) => w.field.find((r) => r.id === id)?.name ?? id;
  const quali = new Map(q1Ranking(w).slice(0, QUALI_POINTS.length).map((id, i) => [id, w.q1![id] != null ? QUALI_POINTS[i] : 0]));
  const rows: WeekendRow[] = [];
  const fin = Object.keys(w.final).sort(byTime(w.final));
  fin.forEach((id, i) => {
    const t = w.final![id];
    const q = quali.get(id) ?? 0;
    rows.push({ id, name: name(id), place: i + 1, time: t, from: 'final', points: (t != null ? FINAL_POINTS[i] ?? 0 : 0) + q, quali: q });
  });
  const rest = q2Ranking(w).filter((id) => !fin.includes(id));
  rest.forEach((id, i) => {
    const t = w.q2![id];
    const q = quali.get(id) ?? 0;
    rows.push({ id, name: name(id), place: fin.length + i + 1, time: t, from: 'q2', points: (t != null ? Q2_POINTS[i] ?? 0 : 0) + q, quali: q });
  });
  return rows;
}

/** The hot seat of the final after the first `n` starters: the fastest finisher so far, or null. */
export function hotSeatAfter(w: WeekendState, times: Times, n: number): { id: string; time: number } | null {
  let best: { id: string; time: number } | null = null;
  for (const id of startOrder(w, 'final').slice(0, n)) {
    const t = times[id];
    if (isTime(t) && (!best || t < best.time)) best = { id, time: t };
  }
  return best;
}

// ---------------------------------------------------------------- storage

/** A single weekend and the weekend of the series round that is on have their own keys, so one never ends the other. */
const KEY = 'downhill.weekend';
const SERIES_KEY = 'downhill.weekend.series';

/** The most practice runs a stored weekend can have. */
export const MAX_PRACTICE_RUNS = 5000;

/** A finite number (an integer when asked) within [lo, hi]. */
function inRange(v: unknown, lo: number, hi: number, int = false): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi && (!int || Number.isInteger(v));
}

/** Check a stored weekend. Anything wrong (shape, generator version, numbers) gives null. */
export function parseWeekend(v: unknown): WeekendState | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  if (o.v !== 1 || o.g !== TRACK_GEN) return null;
  if (typeof o.seed !== 'number' || !Number.isInteger(o.seed) || o.seed < 0 || o.seed > 4294967295) return null;
  if (typeof o.seedText !== 'string' || o.seedText.length > 40 || typeof o.venue !== 'string' || o.venue.length > 40) return null;
  if (!['practice', 'q1', 'q2', 'final', 'done'].includes(o.stage as string)) return null;
  const f = o.forecast as Record<string, unknown> | null;
  if (!f || typeof f !== 'object') return null;
  for (const s of SESSIONS) {
    const sw = f[s] as Record<string, unknown> | undefined;
    if (!sw || !isCondition(sw.cond)) return null;
    if (sw.turnAt !== undefined && (typeof sw.turnAt !== 'number' || !Number.isInteger(sw.turnAt) || sw.turnAt < 0 || sw.turnAt > 64 || !isCondition(sw.to))) return null;
    if (sw.strength !== undefined && !inRange(sw.strength, MIN_RAIN, 1)) return null;
    if (sw.fresh !== undefined && !inRange(sw.fresh, 0, 5, true)) return null;
  }
  if (!Array.isArray(o.field) || o.field.length < 2 || o.field.length > 64) return null;
  const ids = new Set<string>();
  for (const r of o.field as unknown[]) {
    const x = r as Record<string, unknown>;
    if (!x || typeof x.id !== 'string' || typeof x.name !== 'string' || x.name.length > 40 || typeof x.ai !== 'boolean') return null;
    // The ranges are those of makeField, with room to spare.
    if (!inRange(x.skill, 0.5, 1.2) || !inRange(x.style, 0, 1) || !inRange(x.line, -1, 1) || !inRange(x.risk, 0, 1) || !inRange(x.seed, 0, 4294967295, true)) return null;
    ids.add(x.id);
  }
  if (!ids.has(PLAYER_ID) || ids.size !== (o.field as unknown[]).length) return null;
  const timesOk = (t: unknown, allowNull: boolean) =>
    (allowNull && t === null) || (!!t && typeof t === 'object' && !Array.isArray(t) && Object.entries(t as object).every(([k, x]) => ids.has(k) && (x === null || isTime(x))));
  if (!timesOk(o.q1, true) || !timesOk(o.q2, true) || !timesOk(o.final, true)) return null;
  const p = o.practice as Record<string, unknown> | null;
  if (!p || !inRange(p.runs, 0, MAX_PRACTICE_RUNS, true) || (p.best !== null && !isTime(p.best)) || !timesOk(p.times, false)) return null;
  if (!inRange(o.created, 0, 8.64e15)) return null;
  if (o.rev !== undefined && !inRange(o.rev, 0, 1e9, true)) return null;
  const s = o.series as Record<string, unknown> | null;
  if (s !== null && (!s || typeof s.id !== 'string' || typeof s.round !== 'number' || !Number.isInteger(s.round) || s.round < 0 || s.round > 16)) return null;
  // The stage must fit the results that are there.
  const st = o.stage as string;
  if ((st === 'q2' || st === 'final' || st === 'done') && !o.q1) return null;
  if ((st === 'final' || st === 'done') && !o.q2) return null;
  if (st === 'done' && !o.final) return null;
  const pe = o.pending as Record<string, unknown> | null | undefined;
  if (pe !== undefined && pe !== null && (pe.session !== st || st === 'practice' || st === 'done' || (pe.time !== null && !isTime(pe.time)))) return null;
  return o as unknown as WeekendState;
}

export function loadWeekend(kind: 'single' | 'series' = 'single'): WeekendState | null {
  const key = kind === 'series' ? SERIES_KEY : KEY;
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const w = parseWeekend(JSON.parse(raw));
    if (!w || (kind === 'series') !== !!w.series) {
      localStorage.removeItem(key);
      return null;
    }
    return w;
  } catch {
    return null;
  }
}

/**
 * Save a weekend. Returns false (and writes nothing) when the storage holds a newer save of the same weekend, made by
 * another tab: the caller loads it instead. `force` writes anyway (a new weekend).
 */
export function saveWeekend(w: WeekendState | null, kind?: 'single' | 'series', force = false): boolean {
  const key = (kind ?? (w?.series ? 'series' : 'single')) === 'series' ? SERIES_KEY : KEY;
  try {
    if (!w) {
      localStorage.removeItem(key);
      return true;
    }
    if (!force) {
      let stored: WeekendState | null = null;
      try {
        const raw = localStorage.getItem(key);
        stored = raw ? parseWeekend(JSON.parse(raw)) : null;
      } catch {
        /* a broken stored weekend does not block the save */
      }
      // A newer save, or another weekend (a tab that started a new one).
      if (stored && (stored.created !== w.created || (stored.rev ?? 0) > (w.rev ?? 0))) return false;
    }
    w.rev = (w.rev ?? 0) + 1;
    localStorage.setItem(key, JSON.stringify(w));
  } catch {
    /* private mode: the weekend lives in memory only */
  }
  return true;
}

/** The warning line when the tyres do not fit the condition of the rider's start slot ('' when they fit). */
export function tyreWarning(cond: Condition, tyre: 'dry' | 'mud'): string {
  if (cond === 'wet' && tyre === 'dry') return 'Your slot is wet and your bike has dry tyres. Mud tyres grip better in the rain: change them in Bike setup.';
  if (cond === 'dry' && tyre === 'mud') return 'Your slot is dry and your bike has mud tyres. They drag on hard ground: dry tyres are faster here.';
  return '';
}
