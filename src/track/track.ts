import { Rng } from '../util/rng';
import { noise1, noise2, fbm2 } from '../util/noise';
import { clamp, lerp, smoothstep } from '../util/math';

/** A wooden kicker ramp sitting on the track. The lip is at s0 + len. */
export interface Kicker {
  s0: number;
  len: number;
  height: number;
  /** Lateral centre offset from the track centre line (m, right is positive). */
  d: number;
  width: number;
}

/** A dirt tabletop jump built into the track profile. */
export interface Tabletop {
  s0: number;
  up: number;
  top: number;
  down: number;
  height: number;
}

export interface Obstacle {
  x: number;
  y: number;
  z: number;
  r: number;
  kind: 'tree' | 'rock';
  scale: number;
  rot: number;
  variant: number;
}

export interface NearestResult {
  idx: number;
  s: number;
  /** Signed lateral offset, right of travel is positive. */
  d: number;
}

export interface SurfaceSample extends NearestResult {
  h: number;
  halfWidth: number;
  onTrack: boolean;
}

export const TRACK_STEP = 2;

/**
 * Seeded downhill track. Everything here is deterministic from the seed so all
 * peers build the same course.
 *
 * Conventions: y is up, travel heads roughly toward -z. Yaw 0 points along -z;
 * direction = (sin yaw, 0, -cos yaw); right = (cos yaw, 0, sin yaw).
 */
export class Track {
  readonly seed: number;
  readonly length: number;
  readonly n: number;
  readonly px: Float32Array;
  readonly pz: Float32Array;
  readonly yaw: Float32Array;
  /** Base height without dirt features (used for far terrain). */
  readonly baseY: Float32Array;
  /** Track centre height including tabletops and rollers. */
  readonly profileY: Float32Array;
  readonly halfWidth: Float32Array;
  /** Bank angle (rad). Positive means a right turn, left (outer) side higher. */
  readonly bank: Float32Array;
  readonly curvature: Float32Array;
  readonly kickers: Kicker[] = [];
  readonly tabletops: Tabletop[] = [];
  readonly rollers: { s0: number; s1: number }[] = [];
  readonly checkpoints: number[] = [];
  readonly startS = 14;
  readonly finishS: number;
  obstacles: Obstacle[] = [];
  private grid = new Map<number, Obstacle[]>();
  private readonly cell = 8;

  constructor(seed: number, length = 2600) {
    this.seed = seed >>> 0;
    this.length = length;
    this.n = Math.floor(length / TRACK_STEP) + 1;
    const n = this.n;
    this.px = new Float32Array(n);
    this.pz = new Float32Array(n);
    this.yaw = new Float32Array(n);
    this.baseY = new Float32Array(n);
    this.profileY = new Float32Array(n);
    this.halfWidth = new Float32Array(n);
    this.bank = new Float32Array(n);
    this.curvature = new Float32Array(n);
    this.finishS = length - 60;
    this.generate();
    this.generateObstacles();
  }

  private generate() {
    const { n, seed } = this;
    const L = this.length;
    const rng = new Rng(seed ^ 0xa5a5a5);

    // Heading: layered smooth noise, faded to straight at start and finish.
    for (let i = 0; i < n; i++) {
      const s = i * TRACK_STEP;
      const fade = smoothstep(40, 140, s) * (1 - smoothstep(L - 200, L - 90, s));
      const raw =
        1.0 * noise1(s / 260 + 3.1, seed + 11) +
        0.5 * noise1(s / 95 + 7.7, seed + 12) +
        0.32 * noise1(s / 40 + 1.3, seed + 13);
      this.yaw[i] = clamp(raw, -1.0, 1.0) * fade;
    }
    // Positions by integrating the heading.
    for (let i = 1; i < n; i++) {
      const a = this.yaw[i - 1];
      this.px[i] = this.px[i - 1] + Math.sin(a) * TRACK_STEP;
      this.pz[i] = this.pz[i - 1] - Math.cos(a) * TRACK_STEP;
    }
    // Curvature (smoothed) for berms and AI speed planning.
    const raw = new Float32Array(n);
    for (let i = 1; i < n - 1; i++) raw[i] = (this.yaw[i + 1] - this.yaw[i - 1]) / (2 * TRACK_STEP);
    for (let i = 0; i < n; i++) {
      let sum = 0;
      let c = 0;
      for (let k = -8; k <= 8; k++) {
        const j = i + k;
        if (j < 0 || j >= n) continue;
        sum += raw[j];
        c++;
      }
      this.curvature[i] = sum / c;
    }
    // Berms and width.
    for (let i = 0; i < n; i++) {
      const b = clamp(this.curvature[i] * 19, -0.46, 0.46);
      this.bank[i] = b;
      this.halfWidth[i] = 4.6 + 1.6 * (Math.abs(b) / 0.46);
    }
    // Features along the course.
    let s = 150;
    const cps: number[] = [];
    for (let c = 330; c < this.finishS - 120; c += 330) cps.push(c);
    this.checkpoints.push(...cps);
    const nearCp = (a: number, b: number) => cps.some((c) => c > a - 20 && c < b + 20);
    let rollerCount = 0;
    while (s < L - 220) {
      const i0 = Math.floor(s / TRACK_STEP);
      let maxK = 0;
      for (let k = 0; k < 30 && i0 + k < n; k++) maxK = Math.max(maxK, Math.abs(this.curvature[i0 + k]));
      if (maxK > 0.013 || nearCp(s, s + 40)) {
        s += 24;
        continue;
      }
      const r = rng.next();
      if (r < 0.45) {
        const height = rng.range(1.1, 1.5);
        this.kickers.push({ s0: s, len: 7, height, d: rng.range(-1.8, 1.8), width: 4.4 });
        s += rng.range(75, 130);
      } else if (r < 0.85) {
        const height = rng.range(1.9, 2.7);
        const t: Tabletop = { s0: s, up: 10, top: rng.range(6, 10), down: 13, height };
        this.tabletops.push(t);
        s += t.up + t.top + t.down + rng.range(60, 110);
      } else if (rollerCount < 3) {
        this.rollers.push({ s0: s, s1: s + 72 });
        rollerCount++;
        s += 72 + rng.range(50, 90);
      } else {
        s += 40;
      }
    }
    // Slope profile: steep sections, a few flatter pedal sections, and steeper
    // landing zones after each kicker (step-downs), so jumps land on a down-slope.
    let y = L * 0.2 + 60;
    for (let i = 0; i < n; i++) {
      const s = i * TRACK_STEP;
      let g =
        0.17 + 0.1 * noise1(s / 230 + 0.5, seed + 21) + 0.03 * noise1(s / 55, seed + 22);
      g = Math.max(0.035, g);
      for (const k of this.kickers) {
        const u = (s - (k.s0 + k.len + 2)) / 44;
        if (u > 0 && u < 1) g += 0.27 * Math.sin(Math.PI * u);
      }
      if (s < 40) g = 0.03;
      if (s > L - 70) g = 0.05;
      this.baseY[i] = y;
      y -= g * TRACK_STEP;
    }
    for (let i = 0; i < n; i++) {
      const si = i * TRACK_STEP;
      this.profileY[i] = this.baseY[i] + this.featureHeight(si);
    }
  }

  /** Dirt features (tabletops, rollers) added to the base profile. */
  private featureHeight(s: number): number {
    let h = 0;
    for (const t of this.tabletops) {
      const u = s - t.s0;
      if (u < 0 || u > t.up + t.top + t.down) continue;
      if (u < t.up) h += t.height * Math.pow(u / t.up, 1.6);
      else if (u < t.up + t.top) h += t.height;
      else {
        const v = (u - t.up - t.top) / t.down;
        h += t.height * (1 - v * v * (3 - 2 * v));
      }
    }
    for (const r of this.rollers) {
      if (s < r.s0 || s > r.s1) continue;
      const u = (s - r.s0) / (r.s1 - r.s0);
      const env = Math.sin(u * Math.PI);
      h += 0.38 * env * (1 - Math.cos(((s - r.s0) / 18) * Math.PI * 2)) * 0.5 * 2;
    }
    return h;
  }

  // ---------------------------------------------------------------- sampling

  private fi(s: number) {
    const f = clamp(s / TRACK_STEP, 0, this.n - 1.0001);
    const i = Math.floor(f);
    return { i, t: f - i };
  }

  sampleArr(arr: Float32Array, s: number): number {
    const { i, t } = this.fi(s);
    return lerp(arr[i], arr[i + 1], t);
  }

  /** Exact centre profile height at s, including features (higher res than the sample array). */
  centreY(s: number): number {
    const { i, t } = this.fi(s);
    return lerp(this.baseY[i], this.baseY[i + 1], t) + this.featureHeight(s);
  }

  yawAt(s: number) {
    return this.sampleArr(this.yaw, s);
  }
  halfWidthAt(s: number) {
    return this.sampleArr(this.halfWidth, s);
  }
  bankAt(s: number) {
    return this.sampleArr(this.bank, s);
  }
  curvatureAt(s: number) {
    return this.sampleArr(this.curvature, s);
  }

  /** World x/z of a point at distance s and lateral offset d. */
  pointXZ(s: number, d: number, out = { x: 0, z: 0 }) {
    const { i, t } = this.fi(s);
    const cx = lerp(this.px[i], this.px[i + 1], t);
    const cz = lerp(this.pz[i], this.pz[i + 1], t);
    const a = this.yawAt(s);
    out.x = cx + Math.cos(a) * d;
    out.z = cz + Math.sin(a) * d;
    return out;
  }

  /** Track surface height at (s, d) for |d| <= half width, without kickers. */
  trackSurfaceY(s: number, d: number): number {
    const hw = this.halfWidthAt(s);
    const dd = clamp(d, -hw, hw);
    return this.centreY(s) - dd * Math.tan(this.bankAt(s));
  }

  kickerHeight(s: number, d: number): number {
    for (const k of this.kickers) {
      if (s < k.s0 || s > k.s0 + k.len) continue;
      if (Math.abs(d - k.d) > k.width / 2) continue;
      const u = (s - k.s0) / k.len;
      return k.height * Math.pow(u, 1.7);
    }
    return 0;
  }

  /** d(kicker height)/ds at (s, d); 0 when not on a kicker. */
  kickerSlope(s: number, d: number): number {
    for (const k of this.kickers) {
      if (s < k.s0 || s > k.s0 + k.len) continue;
      if (Math.abs(d - k.d) > k.width / 2) continue;
      const u = (s - k.s0) / k.len;
      return (k.height * 1.7 * Math.pow(Math.max(u, 0.001), 0.7)) / k.len;
    }
    return 0;
  }

  // ---------------------------------------------------------------- nearest

  private dist2(i: number, x: number, z: number) {
    const dx = this.px[i] - x;
    const dz = this.pz[i] - z;
    return dx * dx + dz * dz;
  }

  /** Nearest track position by hill climbing from a hint index (fast, for moving riders). */
  nearest(x: number, z: number, hint: number): NearestResult {
    let i = clamp(Math.round(hint), 0, this.n - 1);
    let best = this.dist2(i, x, z);
    // Coarse stride first so a bad hint still converges quickly.
    for (const stride of [16, 4, 1]) {
      let moved = true;
      while (moved) {
        moved = false;
        if (i + stride < this.n) {
          const v = this.dist2(i + stride, x, z);
          if (v < best) {
            best = v;
            i += stride;
            moved = true;
            continue;
          }
        }
        if (i - stride >= 0) {
          const v = this.dist2(i - stride, x, z);
          if (v < best) {
            best = v;
            i -= stride;
            moved = true;
          }
        }
      }
    }
    return this.project(i, x, z);
  }

  /** Nearest by scanning a window (robust, for terrain building). */
  nearestScan(x: number, z: number, centre: number, range: number): NearestResult {
    const lo = Math.max(0, Math.floor(centre - range));
    const hi = Math.min(this.n - 1, Math.ceil(centre + range));
    let bi = lo;
    let best = Infinity;
    for (let i = lo; i <= hi; i += 4) {
      const v = this.dist2(i, x, z);
      if (v < best) {
        best = v;
        bi = i;
      }
    }
    return this.nearest(x, z, bi);
  }

  private project(i: number, x: number, z: number): NearestResult {
    const n = this.n;
    let a = i;
    let b = Math.min(i + 1, n - 1);
    let t = 0;
    const segT = (a: number, b: number) => {
      const ex = this.px[b] - this.px[a];
      const ez = this.pz[b] - this.pz[a];
      const l2 = ex * ex + ez * ez || 1;
      return ((x - this.px[a]) * ex + (z - this.pz[a]) * ez) / l2;
    };
    if (b !== a) t = segT(a, b);
    if (t < 0 && i > 0) {
      a = i - 1;
      b = i;
      t = segT(a, b);
    }
    t = clamp(t, 0, 1);
    const s = (a + t) * TRACK_STEP;
    const cx = lerp(this.px[a], this.px[b], t);
    const cz = lerp(this.pz[a], this.pz[b], t);
    const yw = lerp(this.yaw[a], this.yaw[b], t);
    let d = (x - cx) * Math.cos(yw) + (z - cz) * Math.sin(yw);
    // Before the start or after the end: lateral distance includes the overshoot.
    const along = (x - cx) * Math.sin(yw) - (z - cz) * Math.cos(yw);
    if ((a === 0 && along < 0) || (b === n - 1 && along > 0)) {
      d = Math.sign(d || 1) * Math.hypot(d, along);
    }
    return { idx: i, s, d };
  }

  // ---------------------------------------------------------------- heights

  /** Base height of the mountain at world z (follows the base profile, monotonic in z). */
  yAtZ(z: number): number {
    const { pz, baseY, n } = this;
    if (z >= pz[0]) return baseY[0] + (z - pz[0]) * 0.18;
    if (z <= pz[n - 1]) return baseY[n - 1] + (z - pz[n - 1]) * 0.18;
    // pz is strictly decreasing.
    let lo = 0;
    let hi = n - 1;
    while (hi - lo > 1) {
      const m = (lo + hi) >> 1;
      if (pz[m] > z) lo = m;
      else hi = m;
    }
    const t = (z - pz[lo]) / (pz[hi] - pz[lo]);
    return lerp(baseY[lo], baseY[hi], t);
  }

  /** Height given an already-computed nearest result. */
  heightFrom(x: number, z: number, nr: NearestResult, withKickers = true): SurfaceSample {
    const hw = this.halfWidthAt(nr.s);
    const ad = Math.abs(nr.d);
    let h: number;
    if (ad <= hw) {
      h = this.trackSurfaceY(nr.s, nr.d);
      if (withKickers) h += this.kickerHeight(nr.s, nr.d);
    } else {
      const edge = this.trackSurfaceY(nr.s, nr.d);
      const off = ad - hw;
      const t = smoothstep(0, 24, off);
      const far = this.yAtZ(z);
      h =
        lerp(edge, far, t) +
        off * 0.15 +
        16 * fbm2(x / 150, z / 150, this.seed + 7, 4) * smoothstep(2, 45, off) +
        0.3 * noise2(x / 7, z / 7, this.seed + 9) * smoothstep(0, 3, off);
    }
    return { ...nr, h, halfWidth: hw, onTrack: ad <= hw + 0.8 };
  }

  surface(x: number, z: number, hint: number, withKickers = true): SurfaceSample {
    return this.heightFrom(x, z, this.nearest(x, z, hint), withKickers);
  }

  // ---------------------------------------------------------------- obstacles

  private generateObstacles() {
    const rng = new Rng(this.seed ^ 0x51f00d);
    const obs: Obstacle[] = [];
    for (let i = 4; i < this.n - 2; i += 2) {
      const s = i * TRACK_STEP;
      const hw = this.halfWidth[i];
      for (const side of [-1, 1]) {
        const count = rng.int(0, 3);
        for (let k = 0; k < count; k++) {
          const d = side * (hw + 4 + 125 * Math.pow(rng.next(), 1.7));
          const p = this.pointXZ(s + rng.range(-2, 2), d);
          const nr = this.nearestScan(p.x, p.z, i, 140);
          if (Math.abs(nr.d) < this.halfWidthAt(nr.s) + 3.2) continue;
          const sc = rng.range(0.75, 1.5);
          const h = this.heightFrom(p.x, p.z, nr, false).h;
          obs.push({ x: p.x, y: h, z: p.z, r: 0.45 * sc, kind: 'tree', scale: sc, rot: rng.range(0, 6.28), variant: rng.int(0, 2) });
        }
      }
      // Rocks: some near the edges as hazards, the rest scattered.
      if (rng.chance(0.28)) {
        const side = rng.chance(0.5) ? -1 : 1;
        const near = rng.chance(0.45);
        const sc = rng.range(0.5, near ? 1.3 : 2.6);
        const d = side * (hw + 1.2 + 0.8 * sc + (near ? rng.range(0.5, 5) : rng.range(5, 80)));
        const p = this.pointXZ(s, d);
        const nr = this.nearestScan(p.x, p.z, i, 120);
        if (Math.abs(nr.d) < this.halfWidthAt(nr.s) + 1.2 + 0.8 * sc) continue;
        const h = this.heightFrom(p.x, p.z, nr, false).h;
        obs.push({ x: p.x, y: h, z: p.z, r: 0.8 * sc, kind: 'rock', scale: sc, rot: rng.range(0, 6.28), variant: rng.int(0, 2) });
      }
    }
    this.obstacles = obs;
    for (const o of obs) {
      const key = this.cellKey(o.x, o.z);
      let list = this.grid.get(key);
      if (!list) this.grid.set(key, (list = []));
      list.push(o);
    }
  }

  private cellKey(x: number, z: number) {
    const cx = Math.floor(x / this.cell) + 4096;
    const cz = Math.floor(z / this.cell) + 4096;
    return cx * 8192 + cz;
  }

  /** First obstacle overlapping a circle at (x, z), or null. */
  hitObstacle(x: number, z: number, radius: number): Obstacle | null {
    const c = this.cell;
    for (let ox = -1; ox <= 1; ox++) {
      for (let oz = -1; oz <= 1; oz++) {
        const list = this.grid.get(this.cellKey(x + ox * c, z + oz * c));
        if (!list) continue;
        for (const o of list) {
          const dx = o.x - x;
          const dz = o.z - z;
          const rr = o.r + radius;
          if (dx * dx + dz * dz < rr * rr) return o;
        }
      }
    }
    return null;
  }

  /** Next kicker or tabletop take-off ahead of s, as the lip distance and lateral centre. */
  nextJump(s: number): { lipS: number; d: number; width: number } | null {
    let best: { lipS: number; d: number; width: number } | null = null;
    for (const k of this.kickers) {
      const lip = k.s0 + k.len;
      if (lip > s && (!best || lip < best.lipS)) best = { lipS: lip, d: k.d, width: k.width };
    }
    for (const t of this.tabletops) {
      const lip = t.s0 + t.up;
      if (lip > s && (!best || lip < best.lipS)) best = { lipS: lip, d: 0, width: 8 };
    }
    return best;
  }
}
