import { BYTES, fromBase64, isGhostRun, toBase64, type GhostRun } from './ghost';
import { MAX_RECORD_TIME, MIN_RECORD_TIME } from './records';
import { dailySeed, validDayKey } from './daily';
import { isCondition, type Condition } from '../track/conditions';
import { TRACK_GEN } from '../track/version';
import { DEFAULT_SETUP, parseSetupCode, setupCode, type BikeSetup } from '../physics/setup';

/**
 * Challenge links. A link holds the seed, the mode, your result and a thinned copy of your ghost in the URL fragment
 * (#c=...): a small header and the ghost samples, gzip compressed with CompressionStream and written as base64url.
 * The fragment never goes to a server.
 *
 * A link is untrusted input: anyone can write one. `decodeChallenge` checks every size, number and character, and
 * throws a ChallengeError with a message the player can read. Nothing decoded is used before it passes.
 */

export interface Challenge {
  seed: number;
  mode: 'race';
  /** The UTC day key when the seed is a daily seed. */
  day?: string;
  /** The track condition the run rode (the seed's own, or the one the rider chose for practice). */
  condition: Condition;
  /** True when the run used assists that change the controls. */
  assisted: boolean;
  /** The bike setup of the run (version 3; a version 2 link has the default setup). */
  setup: BikeSetup;
  /** Track wear 0..1 of the run (a race weekend in the wet; 0 elsewhere). */
  wear: number;
  /** The friend's run: name, time, splits and speed trap are in it. */
  run: GhostRun;
}

export class ChallengeError extends Error {}

/** The most characters of the fragment value that a link may have (about 8 KB). */
export const MAX_LINK_CHARS = 8000;
/** The most characters that we try to decode from a link or a file. */
const MAX_DECODE_LINK = 16000;
const MAX_DECODE_FILE = 400000;
/** The most bytes that the unzipped data may have (a zip bomb stops here). */
const MAX_UNZIPPED = 600000;
const MAX_SAMPLES = 20000;
/**
 * "DL" and the link version. Version 1 had no generator version and no condition: its seeds build another track now.
 * Version 2 had no bike setup and no wear (they decode with the default setup and no wear). Version 3 has both, and
 * the condition can be wet.
 */
const MAGIC = [0x44, 0x4c, 0x03];
const LINK_VERSION = MAGIC[2];
/** The oldest link version that this game still opens. */
const OLDEST_LINK = 2;
export const OLD_COURSE = 'This challenge is from an older course. The tracks changed, so the ghost does not fit. Ask your friend for a new link.';
const NEW_COURSE = 'This challenge is from a newer version of Downhill. Reload the game and open it again.';
const MAX_META = 2000;
const MAX_SPLITS = 16;
const POS_LIMIT = 50000;

const bad = (why: string): never => {
  throw new ChallengeError(why);
};
const FRIENDLY = 'This challenge link is damaged or not from Downhill.';

// ---------------------------------------------------------------- base64url and gzip

export function toBase64Url(b: Uint8Array): string {
  return toBase64(b).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromBase64Url(s: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]*$/.test(s) || s.length % 4 === 1) bad(FRIENDLY);
  const std = s.replace(/-/g, '+').replace(/_/g, '/');
  return fromBase64(std + '='.repeat((4 - (std.length % 4)) % 4));
}

async function pipe(data: Uint8Array, stream: CompressionStream | DecompressionStream, cap: number): Promise<Uint8Array> {
  const w = stream.writable.getWriter();
  // The write ends with the stream; an error of a bad input shows up on the reading side.
  const written = w.write(data as BufferSource).then(() => w.close());
  written.catch(() => {});
  const reader = stream.readable.getReader();
  const chunks: Uint8Array[] = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.length;
    if (n > cap) {
      reader.cancel().catch(() => {});
      return bad(FRIENDLY);
    }
    chunks.push(value);
  }
  const out = new Uint8Array(n);
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.length;
  }
  return out;
}

export const gzip = (d: Uint8Array) => pipe(d, new CompressionStream('gzip'), MAX_UNZIPPED);
export const gunzip = (d: Uint8Array) => pipe(d, new DecompressionStream('gzip'), MAX_UNZIPPED);

// ---------------------------------------------------------------- thinning the ghost

/** Round to a step, so that the compressor sees repeated values. */
const q = (v: number, step: number) => Math.round(v / step) * step;

/**
 * Keep every `k`-th sample (and the last one) of a ghost. Positions are kept exact (centimetres); angles are rounded,
 * so the data compresses well. The result plays like the original at a lower sample rate.
 */
export function thinGhost(run: GhostRun, k: number): GhostRun {
  const src = fromBase64(run.data);
  const n = Math.min(run.n, Math.floor(src.length / BYTES));
  const sv = new DataView(src.buffer, src.byteOffset, src.byteLength);
  const keep: number[] = [];
  for (let i = 0; i < n; i += k) keep.push(i);
  if (n > 0 && keep[keep.length - 1] !== n - 1) keep.push(n - 1);
  const out = new Uint8Array(keep.length * BYTES);
  const ov = new DataView(out.buffer);
  // Absolute positions in centimetres.
  const cum = new Int32Array(n * 3);
  let x = 0;
  let y = 0;
  let z = 0;
  for (let i = 0; i < n; i++) {
    x += sv.getInt16(i * BYTES, true);
    y += sv.getInt16(i * BYTES + 2, true);
    z += sv.getInt16(i * BYTES + 4, true);
    cum[i * 3] = x;
    cum[i * 3 + 1] = y;
    cum[i * 3 + 2] = z;
  }
  let px = 0;
  let py = 0;
  let pz = 0;
  keep.forEach((i, j) => {
    const o = j * BYTES;
    const c = (v: number) => Math.max(-32767, Math.min(32767, v));
    ov.setInt16(o, c(cum[i * 3] - px), true);
    ov.setInt16(o + 2, c(cum[i * 3 + 1] - py), true);
    ov.setInt16(o + 4, c(cum[i * 3 + 2] - pz), true);
    px += c(cum[i * 3] - px);
    py += c(cum[i * 3 + 1] - py);
    pz += c(cum[i * 3 + 2] - pz);
    ov.setInt16(o + 6, c(q(sv.getInt16(i * BYTES + 6, true), 128)), true);
    ov.setInt16(o + 8, q(sv.getInt16(i * BYTES + 8, true), 200), true);
    ov.setInt16(o + 10, q(sv.getInt16(i * BYTES + 10, true), 200), true);
    ov.setUint16(o + 12, sv.getUint16(i * BYTES + 12, true));
    ov.setUint8(o + 14, sv.getUint8(i * BYTES + 14));
    ov.setUint8(o + 15, sv.getUint8(i * BYTES + 15));
    // The foot-down amount is dropped; the grounded and ghost flags stay.
    ov.setUint8(o + 16, sv.getUint8(i * BYTES + 16) & 3);
  });
  // The last sample is not at a multiple of k: the rate is the average of the kept samples over the run time.
  const dur = (n - 1) / run.rate;
  const rate = keep.length > 1 && dur > 0 ? (keep.length - 1) / dur : run.rate / k;
  return { ...run, rate, n: keep.length, data: toBase64(out) };
}

// ---------------------------------------------------------------- encode

interface Meta {
  /** The track generator version. */
  g: number;
  /** The condition. */
  k: Condition;
  /** The bike setup code (version 3). */
  su?: string;
  /** Track wear 0..1 (version 3; left out when 0). */
  w?: number;
  s: number;
  m: 'race';
  n: string;
  t: number;
  sp: number[];
  tr: number;
  d?: string;
  a: 0 | 1;
  r: number;
  c: number;
  x: number;
  y: number;
  z: number;
}

const r2 = (v: number) => Math.round(v * 100) / 100;

/** Pack a challenge into the gzip container. */
async function pack(c: Challenge): Promise<Uint8Array> {
  const g = c.run;
  const meta: Meta = {
    g: TRACK_GEN,
    k: c.condition,
    su: setupCode(c.setup),
    ...(c.wear > 0 ? { w: Math.round(c.wear * 100) / 100 } : {}),
    s: c.seed,
    m: 'race',
    n: g.name,
    t: r2(g.time),
    sp: g.splits.map(r2),
    tr: r2(g.trap),
    d: c.day,
    a: c.assisted ? 1 : 0,
    r: Math.round(g.rate * 1000) / 1000,
    c: g.n,
    x: g.x0,
    y: g.y0,
    z: g.z0,
  };
  const head = new TextEncoder().encode(JSON.stringify(meta));
  const body = fromBase64(g.data).subarray(0, g.n * BYTES);
  const raw = new Uint8Array(MAGIC.length + 2 + head.length + body.length);
  raw.set(MAGIC, 0);
  raw[MAGIC.length] = head.length & 255;
  raw[MAGIC.length + 1] = head.length >> 8;
  raw.set(head, MAGIC.length + 2);
  raw.set(body, MAGIC.length + 2 + head.length);
  return gzip(raw);
}

export interface EncodedLink {
  /** The value after "#c=". */
  fragment: string;
  /** Every k-th sample of the ghost was kept (1: all of them). */
  thin: number;
}

/**
 * The link value for a challenge, or null when even the thinnest ghost is too long for a link (then use a file).
 * The ghost is thinned by 2, 3, 4, ... until the value is at most `max` characters.
 */
export async function encodeChallenge(c: Challenge, max = MAX_LINK_CHARS): Promise<EncodedLink | null> {
  for (const k of [2, 3, 4, 5, 6, 8, 10, 12, 15, 20, 30]) {
    const frag = toBase64Url(await pack({ ...c, run: thinGhost(c.run, k) }));
    if (frag.length <= max) return { fragment: frag, thin: k };
  }
  return null;
}

/** The file for a challenge that is too long for a link: the full ghost, in a small JSON wrapper. */
export async function encodeChallengeFile(c: Challenge): Promise<string> {
  const frag = toBase64Url(await pack({ ...c, run: thinGhost(c.run, 1) }));
  return JSON.stringify({ app: 'downhill', kind: 'challenge', v: LINK_VERSION, c: frag });
}

/** The result line against a friend's time. Times are compared as they are shown (2 decimals): the same shown time is a tie. */
export function challengeResultLine(time: number, targetTime: number, name: string): string {
  const dc = Math.round(time * 100) - Math.round(targetTime * 100);
  if (dc < 0) return `You beat ${name} by ${(-dc / 100).toFixed(2)} s.`;
  if (dc > 0) return `${name} is ${(dc / 100).toFixed(2)} s faster.`;
  return `A tie with ${name}.`;
}

export function challengeUrl(base: string, fragment: string): string {
  return `${base.split('#')[0]}#c=${fragment}`;
}

// ---------------------------------------------------------------- decode

const num = (v: unknown, lo: number, hi: number): number => {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < lo || v > hi) return bad(FRIENDLY);
  return v;
};

/** A name from a link: printable text of at most 16 characters (it is shown with textContent, and escaped again). */
export function cleanName(v: unknown): string {
  if (typeof v !== 'string') return bad(FRIENDLY);
  // eslint-disable-next-line no-control-regex
  // Control characters, the soft hyphen, zero-width and direction marks, line separators and the BOM are removed.
  const s = v.replace(/[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff\ufff9-\ufffb<>&"']/g, '').trim().slice(0, 16);
  return s || 'Rider';
}

async function unpack(bytes: Uint8Array): Promise<Challenge> {
  const raw = await gunzip(bytes).catch(() => bad(FRIENDLY));
  if (raw.length < MAGIC.length + 2 || raw[0] !== MAGIC[0] || raw[1] !== MAGIC[1]) bad(FRIENDLY);
  if (raw[2] < OLDEST_LINK) bad(OLD_COURSE);
  if (raw[2] > LINK_VERSION) bad(NEW_COURSE);
  const version = raw[2];
  const metaLen = raw[MAGIC.length] | (raw[MAGIC.length + 1] << 8);
  if (metaLen < 2 || metaLen > MAX_META || MAGIC.length + 2 + metaLen > raw.length) bad(FRIENDLY);
  let meta: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw.subarray(MAGIC.length + 2, MAGIC.length + 2 + metaLen)));
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return bad(FRIENDLY);
    meta = parsed as Record<string, unknown>;
  } catch {
    return bad(FRIENDLY);
  }
  if (meta.g !== TRACK_GEN) bad(typeof meta.g === 'number' && meta.g > TRACK_GEN ? NEW_COURSE : OLD_COURSE);
  if (!isCondition(meta.k) || (version < 3 && meta.k === 'wet')) bad(FRIENDLY);
  const condition = meta.k as Condition;
  // Version 3: the setup must be there and valid, the wear a number 0..1 or absent. Version 2 has neither.
  let setup: BikeSetup = { ...DEFAULT_SETUP };
  let wear = 0;
  if (version >= 3) {
    const su = parseSetupCode(meta.su);
    if (!su) bad(FRIENDLY);
    setup = su!;
    if (meta.w !== undefined) wear = num(meta.w, 0, 1);
  } else if (meta.su !== undefined || meta.w !== undefined) bad(FRIENDLY);
  if (meta.m !== 'race') bad('This challenge is for a game mode that this version does not have.');
  const seed = num(meta.s, 0, 4294967295);
  if (!Number.isInteger(seed)) bad(FRIENDLY);
  const name = cleanName(meta.n);
  const time = num(meta.t, MIN_RECORD_TIME, MAX_RECORD_TIME);
  if (!Array.isArray(meta.sp) || meta.sp.length > MAX_SPLITS) bad(FRIENDLY);
  const splits = (meta.sp as unknown[]).map((v) => num(v, -1, MAX_RECORD_TIME));
  // A split is -1 (not crossed) or a time that is later than the one before and not later than the finish.
  let prevSplit = 0;
  for (const sp of splits) {
    if (sp < 0) continue;
    if (sp <= prevSplit || sp > time) bad(FRIENDLY);
    prevSplit = sp;
  }
  const trap = num(meta.tr, 0, 60);
  const rate = num(meta.r, 0.5, 20);
  const n = num(meta.c, 2, MAX_SAMPLES);
  if (!Number.isInteger(n)) bad(FRIENDLY);
  const x0 = num(meta.x, -POS_LIMIT, POS_LIMIT);
  const y0 = num(meta.y, -POS_LIMIT, POS_LIMIT);
  const z0 = num(meta.z, -POS_LIMIT, POS_LIMIT);
  if (meta.a !== 0 && meta.a !== 1) bad(FRIENDLY);
  let day: string | undefined;
  if (meta.d !== undefined) {
    if (!validDayKey(meta.d)) bad(FRIENDLY);
    day = meta.d as string;
    // The day must be the one whose daily seed this is.
    if (dailySeed(day) !== seed) bad(FRIENDLY);
  }
  // The samples: exactly n of them, and every position inside the limit.
  const body = raw.subarray(MAGIC.length + 2 + metaLen);
  if (body.length !== n * BYTES) bad(FRIENDLY);
  const v = new DataView(body.buffer, body.byteOffset, body.byteLength);
  let x = x0;
  let y = y0;
  let z = z0;
  for (let i = 0; i < n; i++) {
    x += v.getInt16(i * BYTES, true) / 100;
    y += v.getInt16(i * BYTES + 2, true) / 100;
    z += v.getInt16(i * BYTES + 4, true) / 100;
    if (Math.abs(x) > POS_LIMIT || Math.abs(y) > POS_LIMIT || Math.abs(z) > POS_LIMIT) bad(FRIENDLY);
  }
  // The recording must be about as long as the time (the run is the ghost's clock).
  const dur = (n - 1) / rate;
  if (Math.abs(dur - time) > Math.max(8, time * 0.15)) bad(FRIENDLY);
  const run: GhostRun = { v: 1, g: TRACK_GEN, seed, name, time, splits, trap, ai: false, rate, n, x0, y0, z0, data: toBase64(body), date: 0, ...(meta.a === 1 ? { as: 'B' } : {}), su: setupCode(setup) };
  if (!isGhostRun(run, seed)) bad(FRIENDLY);
  return { seed, mode: 'race', day, condition, assisted: meta.a === 1, setup, wear, run };
}

/** Decode the value after "#c=". Throws a ChallengeError. */
export async function decodeChallenge(fragment: string, maxChars = MAX_DECODE_LINK): Promise<Challenge> {
  if (typeof fragment !== 'string' || fragment.length < 16 || fragment.length > maxChars) bad(fragment && fragment.length > maxChars ? 'This challenge link is too long.' : FRIENDLY);
  return unpack(fromBase64Url(fragment));
}

/** Decode the text of a challenge file. Throws a ChallengeError. */
export async function decodeChallengeFile(text: string): Promise<Challenge> {
  if (typeof text !== 'string' || text.length > MAX_DECODE_FILE) bad('This file is too large to be a Downhill challenge.');
  let j: unknown;
  try {
    j = JSON.parse(text);
  } catch {
    return bad('This file is not a Downhill challenge.');
  }
  const o = j as Record<string, unknown> | null;
  if (!o || typeof o !== 'object' || o.app !== 'downhill' || o.kind !== 'challenge' || typeof o.v !== 'number' || typeof o.c !== 'string') return bad('This file is not a Downhill challenge.');
  if (o.v < OLDEST_LINK) bad(OLD_COURSE);
  if (o.v > LINK_VERSION) bad(NEW_COURSE);
  return decodeChallenge(o.c, MAX_DECODE_FILE);
}

/** The "#c=..." value of a URL hash, or null when the hash has no challenge. */
export function challengeFromHash(hash: string): string | null {
  const m = /^#c=(.*)$/.exec(hash);
  return m ? m[1] : null;
}
