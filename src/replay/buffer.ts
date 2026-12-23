/**
 * Replay recording: every rider of a run at up to 30 samples a second in a compact binary buffer. Each sample carries
 * its race time (uint32 milliseconds from the first sample), so a run recorded at a low frame rate replays at real speed.
 *
 * One sample is 46 bytes: position (3 x float32), yaw, pitch, roll, flip, spin (int16), track position, speed, crash time,
 * grab, crouch, foot, flags (grounded, ghost, boost, grab kind, crash kind), the bike parts (fork and rear travel, crank,
 * chain, tyre squash, derailleur cage), the camera of the local rider, the number of a crash frame (0: none) and the sample time.
 * While the ragdoll runs, a crash frame of 128 bytes is stored too: the 15 rider joints and the 6 bike points (int16
 * centimetres from the sample position), the get-up progress and the crash kind. So a replayed crash shows what the
 * ragdoll did, without running it again. A 3.5 minute run of one rider is about 270 KB; the buffers grow in steps
 * and stop at a fixed limit (MAX_SECONDS).
 */
import { emptyPose, type RiderPose } from '../physics/bike';
import type { BikeState } from '../render/bikeRig';
import type { CrashFrame } from '../motion/crash';
import { BN, RN, type CrashKind } from '../motion/ragdoll';

export const RATE = 30;
export const SAMPLE = 46;
/** Format version of ReplayData and of the encoded file (buffers are kept in memory only, so old ones are not read). */
export const VERSION = 2;
export const CRASH_REC = 128;
const CRASH_PTS = (RN + BN) * 3;
/** At most this many seconds per rider (about 1.1 MB); a longer run keeps its first part. */
export const MAX_SECONDS = 900;

/** Camera of the local rider in a sample (the replay's "as it was ridden" camera). */
export const CAMERAS = ['chase', 'helmet', 'chest'] as const;
export type RecordedCamera = (typeof CAMERAS)[number];

const TAU = Math.PI * 2;
const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
const wrap = (a: number) => {
  a = (a + Math.PI) % TAU;
  if (a < 0) a += TAU;
  return a - Math.PI;
};

/** A growable byte buffer with a hard limit. */
class Bytes {
  buf: Uint8Array;
  view: DataView;
  length = 0;
  constructor(
    initial: number,
    readonly limit: number,
  ) {
    this.buf = new Uint8Array(initial);
    this.view = new DataView(this.buf.buffer);
  }
  /** Room for n more bytes; false at the limit. */
  reserve(n: number): boolean {
    if (this.length + n > this.limit) return false;
    if (this.length + n <= this.buf.length) return true;
    const next = new Uint8Array(Math.min(this.limit, Math.max(this.length + n, this.buf.length * 2)));
    next.set(this.buf.subarray(0, this.length));
    this.buf = next;
    this.view = new DataView(next.buffer);
    return true;
  }
}

export interface ReplayRiderInfo {
  id: string;
  name: string;
  slot: number;
  /** Drawn as a ghost in the run (race mode AI and other riders). */
  ghost: boolean;
  local: boolean;
}

/** The recording of one rider. */
export class RiderTrackRec {
  readonly samples: Bytes;
  readonly crashes: Bytes;
  constructor(readonly info: ReplayRiderInfo) {
    this.samples = new Bytes(64 * 1024, MAX_SECONDS * RATE * SAMPLE);
    this.crashes = new Bytes(8 * 1024, 65535 * CRASH_REC);
  }
  get count() {
    return this.samples.length / SAMPLE;
  }

  push(tMs: number, p: RiderPose, bike: BikeState | null, crash: CrashFrame | null, camera: RecordedCamera | null): boolean {
    const S = this.samples;
    if (!S.reserve(SAMPLE)) return false;
    let crashNo = 0;
    if (crash && this.crashes.reserve(CRASH_REC)) {
      const C = this.crashes;
      const o = C.length;
      const v = C.view;
      for (let i = 0; i < RN * 3; i++) v.setInt16(o + i * 2, Math.round(clamp((crash.rider[i] - [p.x, p.y, p.z][i % 3]) * 100, -32767, 32767)), true);
      for (let i = 0; i < BN * 3; i++) v.setInt16(o + (RN * 3 + i) * 2, Math.round(clamp((crash.bike[i] - [p.x, p.y, p.z][i % 3]) * 100, -32767, 32767)), true);
      v.setUint8(o + CRASH_PTS * 2, Math.round(clamp(crash.getup, 0, 1) * 255));
      v.setUint8(o + CRASH_PTS * 2 + 1, crash.kind);
      C.length += CRASH_REC;
      crashNo = C.length / CRASH_REC;
    }
    const v = S.view;
    const o = S.length;
    v.setFloat32(o, p.x, true);
    v.setFloat32(o + 4, p.y, true);
    v.setFloat32(o + 8, p.z, true);
    v.setInt16(o + 12, Math.round((wrap(p.yaw) / Math.PI) * 32767), true);
    v.setInt16(o + 14, Math.round(clamp(p.pitch, -3.2, 3.2) * 10000), true);
    v.setInt16(o + 16, Math.round(clamp(p.roll, -3.2, 3.2) * 10000), true);
    v.setInt16(o + 18, Math.round(clamp(p.flip, -32, 32) * 1000), true);
    v.setInt16(o + 20, Math.round(clamp(p.spin, -32, 32) * 1000), true);
    v.setUint16(o + 22, Math.round(clamp(p.s, 0, 6553) * 10), true);
    v.setUint8(o + 24, Math.round(clamp(p.speed, 0, 63) * 4));
    v.setUint8(o + 25, Math.round(clamp(p.crash, 0, 5.1) * 50));
    v.setUint8(o + 26, Math.round(clamp(p.grab, 0, 1) * 255));
    v.setUint8(o + 27, Math.round(clamp(p.crouch, 0, 1) * 255));
    v.setUint8(o + 28, Math.round(clamp(p.foot, 0, 1) * 255));
    const kind = (p.crashKind ?? 0) & 7;
    v.setUint8(o + 29, (p.grounded ? 1 : 0) | (p.ghost ? 2 : 0) | (p.boosting ? 4 : 0) | ((p.grabKind & 3) << 3) | (kind << 5));
    if (bike) {
      v.setUint8(o + 30, Math.round(clamp(bike.travelF, 0, 0.255) * 1000));
      v.setUint8(o + 31, Math.round(clamp(bike.travelR, 0, 0.255) * 1000));
      v.setUint8(o + 32, Math.round(((((bike.crank % TAU) + TAU) % TAU) / TAU) * 255));
      v.setUint8(o + 33, Math.round(clamp(bike.squashF, 0, 0.051) * 5000));
      v.setUint8(o + 34, Math.round(clamp(bike.squashR, 0, 0.051) * 5000));
      v.setInt8(o + 35, Math.round(clamp(bike.cage, -0.6, 0.6) * 200));
      v.setUint16(o + 36, Math.round(((((bike.chain % 1) + 1) % 1) * 65535)), true);
      v.setUint8(o + 38, 1);
    } else v.setUint8(o + 38, 0);
    v.setUint8(o + 39, camera ? CAMERAS.indexOf(camera) + 1 : 0);
    v.setUint16(o + 40, crashNo, true);
    v.setUint32(o + 42, tMs >>> 0, true);
    S.length += SAMPLE;
    return true;
  }
}

/** Everything a replay needs: the seed, the riders and their tracks. */
export interface ReplayData {
  seed: number;
  mode: string;
  version: number;
  /** Race time of the first sample (s); the samples hold their time from it. */
  t0: number;
  riders: { info: ReplayRiderInfo; samples: Uint8Array; crashes: Uint8Array }[];
}

/** Records the riders of a run (call `capture` every frame; it samples at RATE). */
export class ReplayRecorder {
  private tracks = new Map<string, RiderTrackRec>();
  private next = 0;
  private t0 = NaN;
  /** Time (ms from t0) of each sample taken, shared by all tracks (for a rider that joins late). */
  private times: number[] = [];
  private nextT = 0;
  full = false;

  constructor(
    readonly seed: number,
    readonly mode: string,
  ) {}

  /**
   * True when a sample is due at race time t (then call `add` for each rider and `done`). At most RATE samples a
   * second; a slower frame rate gives one sample a frame, each stamped with its own time.
   */
  due(t: number): boolean {
    if (Number.isNaN(this.t0)) {
      this.t0 = t;
      this.nextT = t;
    }
    this.t = t;
    return !this.full && t + 1e-6 >= this.nextT;
  }
  private t = 0;

  add(info: ReplayRiderInfo, p: RiderPose, bike: BikeState | null, crash: CrashFrame | null, camera: RecordedCamera | null) {
    let tr = this.tracks.get(info.id);
    if (!tr) {
      tr = new RiderTrackRec(info);
      this.tracks.set(info.id, tr);
      // A rider that joins late starts with copies of its first sample, so every track has the same sample times.
      for (let i = 0; i < this.next; i++) tr.push(this.times[i], p, bike, null, null);
    }
    if (!tr.push(Math.round((this.t - this.t0) * 1000), p, bike, crash, camera)) this.full = true;
  }

  done() {
    this.times.push(Math.round((this.t - this.t0) * 1000));
    this.next++;
    this.nextT = Math.max(this.nextT + 1 / RATE, this.t);
  }

  get samples() {
    return this.next;
  }

  /** Bytes used now (all riders). */
  get bytes() {
    let n = 0;
    for (const t of this.tracks.values()) n += t.samples.length + t.crashes.length;
    return n;
  }

  finish(): ReplayData {
    const riders = [...this.tracks.values()].map((t) => ({
      info: t.info,
      samples: t.samples.buf.slice(0, Math.min(t.samples.length, this.next * SAMPLE)),
      crashes: t.crashes.buf.slice(0, t.crashes.length),
    }));
    return { seed: this.seed, mode: this.mode, version: VERSION, t0: Number.isNaN(this.t0) ? 0 : this.t0, riders };
  }
}

/** One decoded moment of a rider. */
export interface ReplayFrame {
  pose: RiderPose;
  bike: BikeState | null;
  crash: CrashFrame | null;
  camera: RecordedCamera | null;
}

export function emptyReplayFrame(): ReplayFrame {
  return { pose: emptyPose(), bike: null, crash: null, camera: null };
}

const _bikeA: BikeState = { travelF: 0, travelR: 0, crank: 0, chain: 0, squashF: 0, squashR: 0, cage: 0 };

/** Reads a recorded rider at any time, interpolated between samples. */
export class RiderTrackReader {
  private v: DataView;
  private c: DataView;
  readonly count: number;
  private bike: BikeState = { travelF: 0, travelR: 0, crank: 0, chain: 0, squashF: 0, squashR: 0, cage: 0 };
  private crash: CrashFrame = { rider: new Float32Array(RN * 3), bike: new Float32Array(BN * 3), getup: 0, kind: 0 };

  constructor(
    readonly info: ReplayRiderInfo,
    samples: Uint8Array,
    crashes: Uint8Array,
  ) {
    this.v = new DataView(samples.buffer, samples.byteOffset, samples.byteLength);
    this.c = new DataView(crashes.buffer, crashes.byteOffset, crashes.byteLength);
    this.count = Math.floor(samples.byteLength / SAMPLE);
    // Sample times in seconds, kept non-decreasing.
    this.times = new Float64Array(this.count);
    let last = 0;
    for (let i = 0; i < this.count; i++) {
      last = Math.max(last, this.v.getUint32(i * SAMPLE + 42, true) / 1000);
      this.times[i] = last;
    }
  }

  private times: Float64Array;
  private hint = 0;

  get duration() {
    return this.count > 1 ? this.times[this.count - 1] - this.times[0] : 0;
  }

  /** Index a of the sample pair (a, a + 1) that holds time s (s from the recording start), and the blend k. */
  private locate(s: number): { a: number; k: number; dt: number } {
    const T = this.times;
    const n = this.count;
    s = clamp(s + T[0], T[0], T[n - 1]);
    let a = this.hint;
    if (a >= n - 1 || T[a] > s || T[a + 1] < s) {
      let lo = 0;
      let hi = n - 1;
      while (hi - lo > 1) {
        const m = (lo + hi) >> 1;
        if (T[m] <= s) lo = m;
        else hi = m;
      }
      a = lo;
      this.hint = a;
    }
    const dt = T[a + 1] - T[a];
    return { a, k: dt > 1e-6 ? clamp((s - T[a]) / dt, 0, 1) : 0, dt: Math.max(dt, 1e-3) };
  }

  private readBike(i: number, out: BikeState): boolean {
    const v = this.v;
    const o = i * SAMPLE;
    if (v.getUint8(o + 38) !== 1) return false;
    out.travelF = v.getUint8(o + 30) / 1000;
    out.travelR = v.getUint8(o + 31) / 1000;
    out.crank = (v.getUint8(o + 32) / 255) * TAU;
    out.squashF = v.getUint8(o + 33) / 5000;
    out.squashR = v.getUint8(o + 34) / 5000;
    out.cage = v.getInt8(o + 35) / 200;
    out.chain = v.getUint16(o + 36, true) / 65535;
    return true;
  }

  /** The rider at time t (s from the first sample). */
  sample(t: number, out: ReplayFrame): ReplayFrame {
    const n = this.count;
    if (n === 0) return out;
    let a = 0;
    let k = 0;
    let dt = 1 / RATE;
    if (n > 1) ({ a, k, dt } = this.locate(t));
    const b = Math.min(n - 1, a + 1);
    const v = this.v;
    const oa = a * SAMPLE;
    const ob = b * SAMPLE;
    const lerp = (x: number, y: number) => x + (y - x) * k;
    const p = out.pose;
    p.x = lerp(v.getFloat32(oa, true), v.getFloat32(ob, true));
    p.y = lerp(v.getFloat32(oa + 4, true), v.getFloat32(ob + 4, true));
    p.z = lerp(v.getFloat32(oa + 8, true), v.getFloat32(ob + 8, true));
    const ya = (v.getInt16(oa + 12, true) / 32767) * Math.PI;
    const yb = (v.getInt16(ob + 12, true) / 32767) * Math.PI;
    p.yaw = ya + wrap(yb - ya) * k;
    p.pitch = lerp(v.getInt16(oa + 14, true), v.getInt16(ob + 14, true)) / 10000;
    p.roll = lerp(v.getInt16(oa + 16, true), v.getInt16(ob + 16, true)) / 10000;
    p.flip = lerp(v.getInt16(oa + 18, true), v.getInt16(ob + 18, true)) / 1000;
    p.spin = lerp(v.getInt16(oa + 20, true), v.getInt16(ob + 20, true)) / 1000;
    p.s = lerp(v.getUint16(oa + 22, true), v.getUint16(ob + 22, true)) / 10;
    p.speed = lerp(v.getUint8(oa + 24), v.getUint8(ob + 24)) / 4;
    const ca = v.getUint8(oa + 25) / 50;
    const cb = v.getUint8(ob + 25) / 50;
    p.crash = ca > 0 ? (cb > ca ? lerp(ca, cb) : ca + k * dt) : 0;
    p.grab = lerp(v.getUint8(oa + 26), v.getUint8(ob + 26)) / 255;
    p.crouch = lerp(v.getUint8(oa + 27), v.getUint8(ob + 27)) / 255;
    p.foot = lerp(v.getUint8(oa + 28), v.getUint8(ob + 28)) / 255;
    const fl = v.getUint8(k < 0.5 ? oa + 29 : ob + 29);
    p.grounded = (fl & 1) === 1;
    p.ghost = (fl & 2) === 2;
    p.boosting = (fl & 4) === 4;
    p.grabKind = (fl >> 3) & 3;
    p.crashKind = (fl >> 5) & 7;
    // Bike parts.
    if (this.readBike(a, this.bike)) {
      if (this.readBike(b, _bikeA)) {
        const B = this.bike;
        B.travelF += (_bikeA.travelF - B.travelF) * k;
        B.travelR += (_bikeA.travelR - B.travelR) * k;
        let dc = _bikeA.crank - B.crank;
        dc = wrap(dc);
        B.crank += dc * k;
        B.squashF += (_bikeA.squashF - B.squashF) * k;
        B.squashR += (_bikeA.squashR - B.squashR) * k;
        B.cage += (_bikeA.cage - B.cage) * k;
        let dch = _bikeA.chain - B.chain;
        if (dch < -0.5) dch += 1;
        if (dch > 0.5) dch -= 1;
        B.chain += dch * k;
      }
      out.bike = this.bike;
    } else out.bike = null;
    const cam = v.getUint8(oa + 39);
    out.camera = cam > 0 ? CAMERAS[cam - 1] ?? null : null;
    // Crash frame: interpolated between two recorded frames when both are there.
    const na = v.getUint16(oa + 40, true);
    const nb = v.getUint16(ob + 40, true);
    if (na > 0 && (na - 1) * CRASH_REC + CRASH_REC <= this.c.byteLength) {
      const cr = this.crash;
      const c = this.c;
      const ca2 = (na - 1) * CRASH_REC;
      const cb2 = nb > 0 && (nb - 1) * CRASH_REC + CRASH_REC <= this.c.byteLength ? (nb - 1) * CRASH_REC : ca2;
      const base = [p.x, p.y, p.z];
      const baseA = [v.getFloat32(oa, true), v.getFloat32(oa + 4, true), v.getFloat32(oa + 8, true)];
      const baseB = [v.getFloat32(ob, true), v.getFloat32(ob + 4, true), v.getFloat32(ob + 8, true)];
      for (let j = 0; j < CRASH_PTS; j++) {
        const ax = baseA[j % 3] + c.getInt16(ca2 + j * 2, true) / 100;
        const bx = (cb2 === ca2 ? baseA : baseB)[j % 3] + c.getInt16(cb2 + j * 2, true) / 100;
        const val = ax + (bx - ax) * (cb2 === ca2 ? 0 : k);
        if (j < RN * 3) cr.rider[j] = val;
        else cr.bike[j - RN * 3] = val;
      }
      void base;
      const ga = c.getUint8(ca2 + CRASH_PTS * 2) / 255;
      const gb = c.getUint8(cb2 + CRASH_PTS * 2) / 255;
      cr.getup = ga + (gb - ga) * (cb2 === ca2 ? 0 : k);
      cr.kind = c.getUint8(ca2 + CRASH_PTS * 2 + 1) as CrashKind;
      out.crash = cr;
    } else out.crash = null;
    return out;
  }
}

// ---------------------------------------------------------------- file format (save, load, tests)

const MAGIC = 0x52504c32; // "RPL2" (version 2: samples hold their time)

/** A replay as bytes: magic, header length, JSON header, then each rider's samples and crash frames. */
export function encodeReplay(d: ReplayData): Uint8Array {
  const header = JSON.stringify({
    seed: d.seed,
    mode: d.mode,
    version: d.version,
    t0: d.t0,
    riders: d.riders.map((r) => ({ info: r.info, samples: r.samples.byteLength, crashes: r.crashes.byteLength })),
  });
  const hb = new TextEncoder().encode(header);
  let total = 8 + hb.length;
  for (const r of d.riders) total += r.samples.byteLength + r.crashes.byteLength;
  const out = new Uint8Array(total);
  const v = new DataView(out.buffer);
  v.setUint32(0, MAGIC, true);
  v.setUint32(4, hb.length, true);
  out.set(hb, 8);
  let o = 8 + hb.length;
  for (const r of d.riders) {
    out.set(r.samples, o);
    o += r.samples.byteLength;
    out.set(r.crashes, o);
    o += r.crashes.byteLength;
  }
  return out;
}

/** Read bytes from encodeReplay. Throws on a damaged or foreign file. */
export function decodeReplay(bytes: Uint8Array): ReplayData {
  if (bytes.byteLength < 8) throw new Error('replay: too short');
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (v.getUint32(0, true) !== MAGIC) throw new Error('replay: not a replay');
  const hl = v.getUint32(4, true);
  if (hl > 1e6 || 8 + hl > bytes.byteLength) throw new Error('replay: bad header');
  const h = JSON.parse(new TextDecoder().decode(bytes.subarray(8, 8 + hl)));
  if (typeof h.seed !== 'number' || h.version !== VERSION || !Array.isArray(h.riders) || h.riders.length > 16) throw new Error('replay: bad header');
  let o = 8 + hl;
  const riders = (h.riders as { info: ReplayRiderInfo; samples: number; crashes: number }[]).map((r) => {
    if (!Number.isInteger(r.samples) || !Number.isInteger(r.crashes) || r.samples % SAMPLE || r.crashes % CRASH_REC) throw new Error('replay: bad sizes');
    if (o + r.samples + r.crashes > bytes.byteLength) throw new Error('replay: truncated');
    const samples = bytes.slice(o, o + r.samples);
    o += r.samples;
    const crashes = bytes.slice(o, o + r.crashes);
    o += r.crashes;
    return { info: r.info, samples, crashes };
  });
  return { seed: h.seed, mode: String(h.mode), version: VERSION, t0: Number(h.t0) || 0, riders };
}
