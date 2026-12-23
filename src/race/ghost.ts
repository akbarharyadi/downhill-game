import type { RiderPose } from '../physics/bike';
import { TRACK_GEN } from '../track/version';
import { clamp, wrapAngle } from '../util/math';
import { SETUP_CODE_RE } from '../physics/setup';

/**
 * A recorded run: a compact sampled path (10 samples a second, 17 bytes each, base64), with its time and splits.
 * A 3.5 minute run is about 48 KB of text.
 */
export interface GhostRun {
  v: 1;
  /** The track generator version of the track this run rode (`TRACK_GEN`). */
  g: number;
  seed: number;
  name: string;
  /** Finish time including penalties (s). */
  time: number;
  /** Split times (s), and the speed trap speed (m/s). */
  splits: number[];
  trap: number;
  ai: boolean;
  /** Samples per second. */
  rate: number;
  /** Number of samples. */
  n: number;
  /** First position (m). */
  x0: number;
  y0: number;
  z0: number;
  data: string;
  date: number;
  /** Assists that changed the controls in this run (B brake, P pump, S steer); absent or empty for an unassisted run. */
  as?: string;
  /** The bike setup of this run (4 letters, see physics/setup.ts); absent for a run from before setups (the default). */
  su?: string;
}

export const BYTES = 17;

/** Records a rider's pose at a fixed rate. */
export class GhostRecorder {
  private buf: Uint8Array;
  private view: DataView;
  private n = 0;
  private next = 0;
  private x = 0;
  private y = 0;
  private z = 0;
  private x0 = 0;
  private y0 = 0;
  private z0 = 0;

  constructor(
    readonly rate = 10,
    maxSeconds = 900,
  ) {
    this.buf = new Uint8Array(Math.ceil(maxSeconds * rate) * BYTES);
    this.view = new DataView(this.buf.buffer);
  }

  get samples() {
    return this.n;
  }

  /** Add the pose at race time `t` when the next sample is due. */
  push(t: number, p: RiderPose) {
    if (t + 1e-6 < this.next || (this.n + 1) * BYTES > this.buf.length) return;
    this.next = (this.n + 1) / this.rate;
    const v = this.view;
    const o = this.n * BYTES;
    if (this.n === 0) {
      this.x0 = this.x = p.x;
      this.y0 = this.y = p.y;
      this.z0 = this.z = p.z;
    }
    // Position deltas in centimetres; the running sum keeps the rounding from adding up.
    const dx = Math.round((p.x - this.x) * 100);
    const dy = Math.round((p.y - this.y) * 100);
    const dz = Math.round((p.z - this.z) * 100);
    v.setInt16(o, clamp(dx, -32767, 32767), true);
    v.setInt16(o + 2, clamp(dy, -32767, 32767), true);
    v.setInt16(o + 4, clamp(dz, -32767, 32767), true);
    this.x += clamp(dx, -32767, 32767) / 100;
    this.y += clamp(dy, -32767, 32767) / 100;
    this.z += clamp(dz, -32767, 32767) / 100;
    v.setInt16(o + 6, Math.round((wrapAngle(p.yaw) / Math.PI) * 32767), true);
    v.setInt16(o + 8, Math.round(clamp(p.pitch, -3.2, 3.2) * 10000), true);
    v.setInt16(o + 10, Math.round(clamp(p.roll, -3.2, 3.2) * 10000), true);
    v.setUint16(o + 12, Math.round(clamp(p.s, 0, 6553) * 10), true);
    v.setUint8(o + 14, Math.round(clamp(p.speed, 0, 63) * 4));
    v.setUint8(o + 15, Math.round(clamp(p.crash, 0, 5) * 50));
    v.setUint8(o + 16, (p.grounded ? 1 : 0) | (p.ghost ? 2 : 0) | (Math.round(clamp(p.foot, 0, 1) * 31) << 2));
    this.n++;
  }

  finish(meta: Omit<GhostRun, 'v' | 'g' | 'rate' | 'n' | 'x0' | 'y0' | 'z0' | 'data' | 'date'>): GhostRun {
    return { v: 1, g: TRACK_GEN, ...meta, rate: this.rate, n: this.n, x0: this.x0, y0: this.y0, z0: this.z0, data: toBase64(this.buf.subarray(0, this.n * BYTES)), date: Date.now() };
  }
}

interface Sample {
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  roll: number;
  s: number;
  speed: number;
  crash: number;
  grounded: boolean;
  ghost: boolean;
  foot: number;
}

/** Plays a recorded run back: the pose at any race time, interpolated between samples. */
export class GhostPlayer {
  private samples: Sample[] = [];

  constructor(readonly run: GhostRun) {
    const bytes = fromBase64(run.data);
    const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let x = run.x0;
    let y = run.y0;
    let z = run.z0;
    const n = Math.min(run.n, Math.floor(bytes.length / BYTES));
    for (let i = 0; i < n; i++) {
      const o = i * BYTES;
      x += v.getInt16(o, true) / 100;
      y += v.getInt16(o + 2, true) / 100;
      z += v.getInt16(o + 4, true) / 100;
      const f = v.getUint8(o + 16);
      this.samples.push({
        x,
        y,
        z,
        yaw: (v.getInt16(o + 6, true) / 32767) * Math.PI,
        pitch: v.getInt16(o + 8, true) / 10000,
        roll: v.getInt16(o + 10, true) / 10000,
        s: v.getUint16(o + 12, true) / 10,
        speed: v.getUint8(o + 14) / 4,
        crash: v.getUint8(o + 15) / 50,
        grounded: (f & 1) === 1,
        ghost: (f & 2) === 2,
        foot: ((f >> 2) & 31) / 31,
      });
    }
  }

  get length() {
    return this.samples.length;
  }

  /** Duration of the recording (s). */
  get duration() {
    return this.samples.length / this.run.rate;
  }

  /** The pose at race time t. After the end the ghost stays at its last pose. */
  sample(t: number, out: RiderPose): RiderPose {
    const S = this.samples;
    if (!S.length) return out;
    const f = clamp(t * this.run.rate, 0, S.length - 1);
    const i = Math.min(S.length - 2, Math.floor(f));
    const a = S[Math.max(0, i)];
    const b = S[Math.max(0, Math.min(S.length - 1, i + 1))];
    const k = S.length < 2 ? 0 : f - i;
    out.x = a.x + (b.x - a.x) * k;
    out.y = a.y + (b.y - a.y) * k;
    out.z = a.z + (b.z - a.z) * k;
    out.yaw = a.yaw + wrapAngle(b.yaw - a.yaw) * k;
    out.pitch = a.pitch + (b.pitch - a.pitch) * k;
    out.roll = a.roll + (b.roll - a.roll) * k;
    out.s = a.s + (b.s - a.s) * k;
    out.speed = a.speed + (b.speed - a.speed) * k;
    out.crash = a.crash > 0 ? a.crash + k / this.run.rate : 0;
    out.grounded = k < 0.5 ? a.grounded : b.grounded;
    out.ghost = false;
    out.foot = a.foot + (b.foot - a.foot) * k;
    out.flip = out.spin = out.grab = out.crouch = 0;
    out.grabKind = 0;
    out.boosting = false;
    return out;
  }
}

export function toBase64(b: Uint8Array): string {
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}

export function fromBase64(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** True for a string that atob accepts: base64 characters, padded to a multiple of 4. */
export function isBase64(s: unknown): s is string {
  return typeof s === 'string' && s.length % 4 === 0 && /^[A-Za-z0-9+/]*={0,2}$/.test(s);
}

/** True when a value read back from storage looks like a ghost run for this seed. */
export function isGhostRun(v: unknown, seed: number): v is GhostRun {
  if (typeof v !== 'object' || v === null) return false;
  const r = v as Record<string, unknown>;
  return (
    r.v === 1 &&
    r.g === TRACK_GEN &&
    (r.as === undefined || (typeof r.as === 'string' && /^[BPS]{0,3}$/.test(r.as))) &&
    (r.su === undefined || (typeof r.su === 'string' && SETUP_CODE_RE.test(r.su))) &&
    isBase64(r.data) &&
    typeof r.n === 'number' &&
    Number.isInteger(r.n) &&
    r.n >= 0 &&
    r.n <= 20000 &&
    (r.data as string).length >= Math.floor((r.n * BYTES * 4) / 3) - 4 &&
    r.seed === seed &&
    typeof r.name === 'string' &&
    typeof r.time === 'number' &&
    Number.isFinite(r.time) &&
    Array.isArray(r.splits) &&
    r.splits.every((x) => typeof x === 'number') &&
    typeof r.rate === 'number' &&
    r.rate > 0 &&
    typeof r.n === 'number' &&
    typeof r.data === 'string' &&
    typeof r.x0 === 'number' &&
    typeof r.y0 === 'number' &&
    typeof r.z0 === 'number'
  );
}
