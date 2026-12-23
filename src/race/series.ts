import { Rng, hashSeed } from '../util/rng';
import { TRACK_GEN } from '../track/version';
import { makeField, parseWeekend, PLAYER_ID, newWeekend, type FieldRider, type WeekendRow, type WeekendState } from './weekend';

/**
 * A series: four venues from one series seed, one race weekend at each, the points of every weekend added up. The
 * same field of riders rides every round. The daily challenge stays separate.
 */
export const SERIES_ROUNDS = 4;

export interface Venue {
  seed: number;
  /** The seed text of the venue track (an exact seed: "#123456"). */
  seedText: string;
  name: string;
}

export interface SeriesState {
  v: 1;
  g: number;
  /** The series seed text the player typed (or a random one). */
  seedText: string;
  venues: Venue[];
  /** The round that is next (0..3), or SERIES_ROUNDS when the series is over. */
  round: number;
  /** Points of every rider per finished round. */
  rounds: Record<string, number>[];
  /** Places of every rider per finished round (1-based). */
  places: Record<string, number>[];
  field: FieldRider[];
  created: number;
}

const PLACE_A = ['Val', 'Mont', 'Pic', 'Glen', 'Port', 'Cap', 'Mas', 'Riva', 'Alt', 'Coll', 'Bec', 'Roc'];
const PLACE_B = ['Ferrand', 'Corrie', 'Brune', 'Aldery', 'Tessore', 'Morvan', 'Halsey', 'Vorne', 'Caldera', 'Ostro', 'Liddel', 'Sarne', 'Kestrel', 'Duvane'];

/** The four venues of a series seed text: four track seeds and four original place names, all different. */
export function seriesVenues(seedText: string): Venue[] {
  const key = seedText.trim().toUpperCase() || 'SERIES';
  const rng = new Rng(hashSeed(`SERIES-NAMES-${key}`));
  const names = new Set<string>();
  const out: Venue[] = [];
  for (let i = 0; i < SERIES_ROUNDS; i++) {
    let name = '';
    for (let k = 0; k < 50 && (!name || names.has(name)); k++) name = `${rng.pick(PLACE_A)} ${rng.pick(PLACE_B)}`;
    names.add(name);
    const seed = hashSeed(`SERIES-${key}-${i + 1}`);
    out.push({ seed, seedText: `#${seed}`, name });
  }
  return out;
}

export function newSeries(seedText: string, playerName: string, now = Date.now()): SeriesState {
  const key = seedText.trim().toUpperCase() || 'SERIES';
  return { v: 1, g: TRACK_GEN, seedText: key, venues: seriesVenues(key), round: 0, rounds: [], places: [], field: makeField(hashSeed(`SERIES-FIELD-${key}`), playerName), created: now };
}

/** The weekend of the next round of a series (the series field rides it). */
export function seriesWeekend(s: SeriesState, now = Date.now()): WeekendState | null {
  if (s.round >= SERIES_ROUNDS) return null;
  const v = s.venues[s.round];
  const w = newWeekend({ seed: v.seed, seedText: v.seedText, venue: v.name, playerName: s.field.find((r) => r.id === PLAYER_ID)?.name ?? 'Rider', series: { id: s.seedText, round: s.round }, now });
  w.field = s.field.map((r) => ({ ...r }));
  return w;
}

/** Add the results of a finished weekend to its series. Returns false when the weekend is not the next round. */
export function addRound(s: SeriesState, w: WeekendState, rows: WeekendRow[]): boolean {
  if (!w.series || w.series.id !== s.seedText || w.series.round !== s.round || s.round >= SERIES_ROUNDS || !rows.length) return false;
  const pts: Record<string, number> = {};
  const pl: Record<string, number> = {};
  for (const r of rows) {
    pts[r.id] = r.points;
    pl[r.id] = r.place;
  }
  s.rounds.push(pts);
  s.places.push(pl);
  s.round++;
  return true;
}

export interface StandingRow {
  id: string;
  name: string;
  place: number;
  points: number;
  /** Points per round (undefined for a round not ridden yet). */
  perRound: (number | undefined)[];
  wins: number;
}

/** Series standings: most points first; a tie goes to more wins, then to the better place in the last round. */
export function standings(s: SeriesState): StandingRow[] {
  const rows = s.field.map((r) => {
    const perRound = Array.from({ length: SERIES_ROUNDS }, (_, i) => s.rounds[i]?.[r.id]);
    const points = perRound.reduce<number>((a, b) => a + (b ?? 0), 0);
    const wins = s.places.filter((p) => p[r.id] === 1).length;
    return { id: r.id, name: r.name, place: 0, points, perRound, wins };
  });
  const last = s.places[s.places.length - 1] ?? {};
  rows.sort((a, b) => b.points - a.points || b.wins - a.wins || (last[a.id] ?? 99) - (last[b.id] ?? 99) || (a.id < b.id ? -1 : 1));
  rows.forEach((r, i) => (r.place = i + 1));
  return rows;
}

export function seriesDone(s: SeriesState): boolean {
  return s.round >= SERIES_ROUNDS;
}

// ---------------------------------------------------------------- storage

const KEY = 'downhill.series';

export function parseSeries(v: unknown): SeriesState | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  if (o.v !== 1 || o.g !== TRACK_GEN || typeof o.seedText !== 'string' || o.seedText.length > 40) return null;
  if (typeof o.round !== 'number' || !Number.isInteger(o.round) || o.round < 0 || o.round > SERIES_ROUNDS) return null;
  // The venues must be the ones of the seed text (a changed seed or name is not ours).
  const want = seriesVenues(o.seedText);
  if (!Array.isArray(o.venues) || JSON.stringify(o.venues) !== JSON.stringify(want)) return null;
  // The field is checked with the weekend's rules (a weekend with this field must parse).
  const probe = newWeekend({ seed: 1, seedText: '1', venue: 'x', playerName: 'x' });
  probe.field = o.field as FieldRider[];
  if (!parseWeekend(JSON.parse(JSON.stringify(probe)))) return null;
  const ids = new Set((o.field as FieldRider[]).map((r) => r.id));
  const tables = (a: unknown) => Array.isArray(a) && a.length === o.round && a.every((t) => t && typeof t === 'object' && Object.entries(t).every(([k, x]) => ids.has(k) && typeof x === 'number' && Number.isFinite(x) && x >= 0 && x <= 1000));
  if (!tables(o.rounds) || !tables(o.places)) return null;
  return o as unknown as SeriesState;
}

export function loadSeries(): SeriesState | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const s = parseSeries(JSON.parse(raw));
    if (!s) localStorage.removeItem(KEY);
    return s;
  } catch {
    return null;
  }
}

export function saveSeries(s: SeriesState | null) {
  try {
    if (s) localStorage.setItem(KEY, JSON.stringify(s));
    else localStorage.removeItem(KEY);
  } catch {
    /* private mode */
  }
}
