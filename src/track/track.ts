import { Rng } from '../util/rng';
import { noise1, noise2, fbm2 } from '../util/noise';
import { clamp, lerp, smoothstep } from '../util/math';

/**
 * A kicker on the riding line. The lip is at s0 + len. A dirt kicker spans the bench and has a short back side;
 * a wooden kicker is a narrow plank ramp with vertical sides.
 */
export interface Kicker {
  s0: number;
  len: number;
  height: number;
  /** Lateral centre offset from the track centre line (m, right is positive). */
  d: number;
  width: number;
  kind: 'dirt' | 'wood';
  /** Length of the dirt back side after the lip (0 for wood). */
  back: number;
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

/** A tree root lying across the riding line (half buried). Angle `a` is measured from the perpendicular. */
export interface Root {
  s: number;
  d: number;
  a: number;
  /** Radius of the root (m); about 85 % of it sticks out of the ground. */
  r: number;
  len: number;
}

/** A stone set into the riding line. Only the top `h` metres stick out. */
export interface Stone {
  s: number;
  d: number;
  r: number;
  h: number;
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
  /** The part of h from small ground detail (ruts, braking bumps, roots, stones). */
  bump: number;
  halfWidth: number;
  onTrack: boolean;
}

export const TRACK_STEP = 2;
/** Riders farther than this from the edge of the trail are reset; trees past it have no collision. */
export const COLLISION_REACH = 40;

/**
 * Seeded downhill track: a narrow singletrack bench cut into a forested hillside. Everything here is deterministic
 * from the seed so all peers build the same course.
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
  /** Half width of the bench (the rideable surface). The packed riding line is the middle of it. */
  readonly halfWidth: Float32Array;
  /** Bank angle (rad). Positive means a right turn, left (outer) side higher. */
  readonly bank: Float32Array;
  readonly curvature: Float32Array;
  /** Signed cross slope of the hillside: positive when the ground rises to the right of travel. */
  readonly crossSlope: Float32Array;
  /** 0..1: braking bumps before corners and jumps. */
  readonly brakeW: Float32Array;
  /** 0..1: wider jump line around kickers and tabletops. */
  readonly jumpW: Float32Array;
  readonly kickers: Kicker[] = [];
  readonly tabletops: Tabletop[] = [];
  readonly rollers: { s0: number; s1: number }[] = [];
  readonly rockGardens: { s0: number; s1: number }[] = [];
  readonly roots: Root[] = [];
  readonly stones: Stone[] = [];
  readonly checkpoints: number[] = [];
  readonly startS = 14;
  readonly finishS: number;
  obstacles: Obstacle[] = [];
  private grid = new Map<number, Obstacle[]>();
  private readonly cell = 8;
  private rootCells: number[][] = [];
  private stoneCells: number[][] = [];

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
    this.crossSlope = new Float32Array(n);
    this.brakeW = new Float32Array(n);
    this.jumpW = new Float32Array(n);
    this.finishS = length - 60;
    this.generate();
    this.generateDetail();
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
    for (let i = 0; i < n; i++) this.bank[i] = clamp(this.curvature[i] * 19, -0.46, 0.46);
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
        // About a third are built wooden kickers, the rest dirt lips.
        const kind = rng.chance(0.35) ? 'wood' : 'dirt';
        this.kickers.push({ s0: s, len: kind === 'wood' ? 6 : 7, height, d: 0, width: 0, kind, back: kind === 'wood' ? 0 : 2.6 });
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
    // Jump lines: wider from the run-in to the landing.
    const zones: [number, number][] = [
      ...this.kickers.map((k) => [k.s0 - 30, k.s0 + k.len + 72] as [number, number]),
      ...this.tabletops.map((t) => [t.s0 - 30, t.s0 + t.up + t.top + t.down + 18] as [number, number]),
    ];
    for (let i = 0; i < n; i++) {
      const si = i * TRACK_STEP;
      let w = 0;
      for (const [a, b] of zones) w = Math.max(w, smoothstep(a - 12, a, si) * (1 - smoothstep(b, b + 12, si)));
      this.jumpW[i] = w;
    }
    // Width: a narrow bench, wider in berms and on jump lines; a wide start ramp and finish arena.
    for (let i = 0; i < n; i++) {
      const si = i * TRACK_STEP;
      const base = 1.3 + 0.22 * noise1(si / 70 + 0.7, seed + 41);
      let hw = base + 0.95 * (Math.abs(this.bank[i]) / 0.46) + 0.75 * this.jumpW[i];
      hw = Math.max(hw, 4.2 * (1 - smoothstep(60, 140, si)));
      hw = Math.max(hw, 4.6 * smoothstep(this.finishS - 120, this.finishS - 40, si));
      this.halfWidth[i] = hw;
    }
    for (const k of this.kickers) {
      const hw = this.halfWidth[Math.floor((k.s0 + k.len) / TRACK_STEP)];
      k.width = k.kind === 'dirt' ? 2 * hw - 0.2 : 1.9;
    }
    // Hillside: the side that rises changes slowly along the course.
    for (let i = 0; i < n; i++) {
      const si = i * TRACK_STEP;
      this.crossSlope[i] = 0.6 * clamp(1.7 * noise1(si / 380 + 0.3, seed + 51), -1, 1);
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
    // Braking bumps: on the run-in to tight corners and to jump lips.
    const lips = [...this.kickers.map((k) => k.s0), ...this.tabletops.map((t) => t.s0)];
    for (let i = 0; i < n; i++) {
      let k = 0;
      for (let j = i + 2; j < Math.min(n, i + 12); j++) k = Math.max(k, Math.abs(this.curvature[j]));
      let w = smoothstep(0.007, 0.018, k) * (1 - smoothstep(0.012, 0.02, Math.abs(this.curvature[i])) * 0.6);
      const si = i * TRACK_STEP;
      for (const l of lips) if (si > l - 28 && si < l - 6) w = Math.max(w, 0.55);
      this.brakeW[i] = w;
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

  /** True when s is on a jump run-in, a lip or a landing (no roots or rock gardens there). */
  inJumpZone(s: number): boolean {
    return this.sampleArr(this.jumpW, s) > 0.05;
  }

  /** True on a jump face: the run-up, the lip, a tabletop or a dirt back side (no roots or stones there). */
  onJumpFace(s: number): boolean {
    for (const k of this.kickers) if (s > k.s0 - 14 && s < k.s0 + k.len + k.back + 3) return true;
    for (const t of this.tabletops) if (s > t.s0 - 14 && s < t.s0 + t.up + t.top + t.down + 3) return true;
    return false;
  }

  /** Roots across the line, stones set into it and rock gardens. */
  private generateDetail() {
    const rng = new Rng(this.seed ^ 0x2007);
    const L = this.finishS - 60;
    const nearGate = (s: number) => [this.startS, ...this.checkpoints, this.finishS].some((c) => Math.abs(s - c) < 22);
    // Rock gardens: a few short sections of embedded rock.
    for (let s = 260; s < L; ) {
      const len = rng.range(16, 32);
      let ok = !nearGate(s) && !nearGate(s + len);
      for (let u = s - 10; u < s + len + 10 && ok; u += 4) if (this.onJumpFace(u)) ok = false;
      if (ok) {
        this.rockGardens.push({ s0: s, s1: s + len });
        s += len + rng.range(150, 280);
      } else s += 20;
    }
    const addStone = (s: number, d: number, r: number, h: number) =>
      this.stones.push({ s, d, r, h, rot: rng.range(0, 6.28), variant: rng.int(0, 7) });
    for (const g of this.rockGardens) {
      const area = (g.s1 - g.s0) * 2 * this.halfWidthAt((g.s0 + g.s1) / 2);
      const count = Math.floor(area * 0.75);
      for (let k = 0; k < count; k++) {
        const s = rng.range(g.s0, g.s1);
        const hw = this.halfWidthAt(s);
        const r = 0.12 + 0.28 * Math.pow(rng.next(), 1.6);
        addStone(s, rng.range(-hw + 0.1, hw - 0.1), r, r * rng.range(0.3, 0.55));
      }
    }
    // Loose embedded stones along the rest of the line.
    for (let s = 120; s < L; s += rng.range(5, 14)) {
      if (this.onJumpFace(s) || nearGate(s)) continue;
      const hw = this.halfWidthAt(s);
      const r = rng.range(0.07, 0.18);
      addStone(s, rng.range(-hw + 0.15, hw - 0.15), r, r * rng.range(0.25, 0.4));
    }
    // Roots: single roots and small groups crossing the line at an angle.
    for (let s = 140; s < L; s += rng.range(12, 34)) {
      if (this.onJumpFace(s) || nearGate(s)) continue;
      const count = rng.int(1, 3);
      let rs = s;
      for (let k = 0; k < count; k++) {
        const hw = this.halfWidthAt(rs);
        const a = rng.range(-0.75, 0.75);
        const r = rng.range(0.05, 0.085) * (rng.chance(0.15) ? 1.3 : 1);
        this.roots.push({ s: rs, d: rng.range(-0.4, 0.4), a, r, len: (2 * hw) / Math.cos(a) + 1.4 });
        rs += rng.range(0.6, 2.6);
      }
    }
    // Spatial buckets along s for the surface queries.
    const cells = Math.ceil(this.length / 2) + 2;
    this.rootCells = Array.from({ length: cells }, () => []);
    this.stoneCells = Array.from({ length: cells }, () => []);
    this.roots.forEach((r, i) => {
      // A root at an angle reaches about (len / 2) * sin(a) metres along s.
      const reach = Math.abs(Math.sin(r.a)) * r.len * 0.5 + r.r + 0.2;
      for (let c = Math.floor((r.s - reach) / 2); c <= Math.floor((r.s + reach) / 2); c++) if (c >= 0 && c < cells) this.rootCells[c].push(i);
    });
    this.stones.forEach((st, i) => {
      for (let c = Math.floor((st.s - st.r) / 2); c <= Math.floor((st.s + st.r) / 2); c++) if (c >= 0 && c < cells) this.stoneCells[c].push(i);
    });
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
  crossSlopeAt(s: number) {
    return this.sampleArr(this.crossSlope, s);
  }

  /** Lateral offset of the worn riding line (the rut) at s. */
  lineAt(s: number) {
    return 0.28 * noise1(s / 26 + 0.4, this.seed + 61) * Math.min(1, this.halfWidthAt(s) - 0.9);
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

  /**
   * Track surface height at (s, d) for |d| <= half width, without kickers and ground detail. A berm is banked and
   * curves up toward its outer edge (a concave wall of dirt).
   */
  trackSurfaceY(s: number, d: number): number {
    const hw = this.halfWidthAt(s);
    const dd = clamp(d, -hw, hw);
    const b = this.bankAt(s);
    let y = this.centreY(s) - dd * Math.tan(b);
    if (b !== 0 && Math.sign(dd) === -Math.sign(b)) {
      const u = Math.abs(dd) / hw;
      y += 0.45 * (Math.abs(b) / 0.46) * u * u;
    }
    return y;
  }

  /**
   * Ground detail of the bench that the mesh shows: the rut of the riding line, braking bumps and fine chatter.
   * It fades out at the bench edges.
   */
  groundDetail(s: number, d: number): number {
    const hw = this.halfWidthAt(s);
    const ad = Math.abs(d);
    if (ad > hw + 0.25) return 0;
    const mask = 1 - smoothstep(hw - 0.35, hw + 0.25, ad);
    const dl = d - this.lineAt(s);
    const rutDepth = 0.03 + 0.02 * noise1(s / 18, this.seed + 62);
    // The worn line: a wide, shallow dip where the wheels run, with a narrow rut in it.
    let h = -rutDepth * Math.exp(-(dl * dl) / 0.03) - 0.04 * Math.exp(-(dl * dl) / 0.35);
    const bw = this.sampleArr(this.brakeW, s);
    if (bw > 0.01) {
      const wave = 0.5 - 0.5 * Math.cos(((s + 0.35 * Math.sin(d * 1.7)) / 1.8) * Math.PI * 2);
      h += bw * 0.05 * wave * (1 - smoothstep(0.55, 1.1, Math.abs(dl)));
    }
    h += 0.012 * noise2(s / 0.7, d / 0.7, this.seed + 63);
    return h * mask;
  }

  /** Height of roots and stones sticking out of the bench at (s, d). */
  obstacleDetail(s: number, d: number): number {
    const c = Math.floor(s / 2);
    if (c < 0 || c >= this.rootCells.length) return 0;
    let h = 0;
    for (const i of this.rootCells[c]) {
      const r = this.roots[i];
      const ca = Math.cos(r.a);
      const sa = Math.sin(r.a);
      // Local frame of the root: u along it, v across it.
      const ds = s - r.s;
      const dd = d - r.d;
      const u = dd * ca + ds * sa;
      if (Math.abs(u) > r.len * 0.5) continue;
      const v = ds * ca - dd * sa;
      const q = Math.abs(v) / r.r;
      if (q < 1) h = Math.max(h, r.r * 0.85 * Math.sqrt(1 - q * q));
    }
    for (const i of this.stoneCells[c]) {
      const st = this.stones[i];
      const ds = s - st.s;
      const dd = d - st.d;
      const q = (ds * ds + dd * dd) / (st.r * st.r);
      if (q < 1) h = Math.max(h, st.h * Math.sqrt(1 - q));
    }
    return h;
  }

  /** Kicker height at (s, d). `onlyDirt` leaves out the wooden kickers (they are separate meshes). */
  kickerHeight(s: number, d: number, onlyDirt = false): number {
    for (const k of this.kickers) {
      if (s < k.s0 || s > k.s0 + k.len + k.back) continue;
      if (onlyDirt && k.kind === 'wood') continue;
      const half = k.width / 2;
      const ad = Math.abs(d - k.d);
      if (k.kind === 'wood') {
        if (ad > half || s > k.s0 + k.len) continue;
        return k.height * Math.pow((s - k.s0) / k.len, 1.7);
      }
      // Dirt: rounded shoulders on both sides and a short back side.
      const side = 1 - smoothstep(half - 0.55, half + 0.25, ad);
      if (side <= 0) continue;
      if (s <= k.s0 + k.len) return k.height * Math.pow((s - k.s0) / k.len, 1.7) * side;
      const v = (s - k.s0 - k.len) / k.back;
      return k.height * (1 - v) * (1 - v) * side;
    }
    return 0;
  }

  /** d(kicker height)/ds at (s, d); 0 when not on a kicker. */
  kickerSlope(s: number, d: number): number {
    for (const k of this.kickers) {
      if (s < k.s0 || s > k.s0 + k.len + k.back) continue;
      const half = k.width / 2;
      const ad = Math.abs(d - k.d);
      if (k.kind === 'wood') {
        if (ad > half || s > k.s0 + k.len) continue;
        const u = (s - k.s0) / k.len;
        return (k.height * 1.7 * Math.pow(Math.max(u, 0.001), 0.7)) / k.len;
      }
      const side = 1 - smoothstep(half - 0.55, half + 0.25, ad);
      if (side <= 0) continue;
      if (s <= k.s0 + k.len) {
        const u = (s - k.s0) / k.len;
        return ((k.height * 1.7 * Math.pow(Math.max(u, 0.001), 0.7)) / k.len) * side;
      }
      const v = (s - k.s0 - k.len) / k.back;
      return ((-2 * k.height * (1 - v)) / k.back) * side;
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

  /**
   * Height of the hillside beside the bench, `e` metres out from the bench edge on the side `sgn` (-1 left, 1 right).
   * Uphill there is a cut bank, downhill a raised lip of spoil, and on the outside of a corner a berm wall.
   */
  private sideHeight(s: number, sgn: number, e: number, x: number, z: number, edge: number): number {
    const cs = this.crossSlopeAt(s) * sgn;
    const up = Math.max(0, cs) / 0.6;
    const dn = Math.max(0, -cs) / 0.6;
    const bankN = 0.5 + 0.5 * noise1(s / 9 + 2.1, this.seed + 71);
    // Cut bank on the uphill side: a low, rounded bank of 0.2..0.6 m, worn soft by years of riding (not a wall).
    const cut = up * (0.2 + 0.4 * bankN) * smoothstep(0.0, 2.4, e);
    // A low, wide spoil lip on the downhill side (the outer edge of the bench).
    const lip = (0.05 + 0.08 * dn) * Math.sin(Math.PI * clamp(e / 2.2, 0, 1));
    // Berm wall on the outside of a corner.
    const bank = this.bankAt(s);
    const outer = Math.sign(bank) === -sgn ? Math.abs(bank) / 0.46 : 0;
    const berm = outer * (0.6 * smoothstep(0, 0.9, e) - 0.35 * dn * smoothstep(0.9, 2.2, e));
    // The hillside itself, saturating far out.
    const x0 = Math.max(0, e - 0.6);
    const slope = cs * 24 * Math.tanh(x0 / 24);
    const rough = 0.12 * noise2(x / 2.3, z / 2.3, this.seed + 9) * smoothstep(0.4, 2.5, e) + 1.6 * fbm2(x / 23, z / 23, this.seed + 8, 2) * smoothstep(3, 18, e);
    return edge + cut + lip + berm + slope + rough;
  }

  /** Height given an already-computed nearest result. */
  heightFrom(x: number, z: number, nr: NearestResult, withKickers = true, withDetail = true): SurfaceSample {
    const hw = this.halfWidthAt(nr.s);
    const ad = Math.abs(nr.d);
    let h: number;
    let bump = 0;
    if (ad <= hw) {
      h = this.trackSurfaceY(nr.s, nr.d);
      if (withKickers) h += this.kickerHeight(nr.s, nr.d);
      if (withDetail) {
        bump = this.groundDetail(nr.s, nr.d) + this.obstacleDetail(nr.s, nr.d);
        h += bump;
      }
    } else {
      const edge = this.trackSurfaceY(nr.s, nr.d);
      const off = ad - hw;
      const near = this.sideHeight(nr.s, nr.d < 0 ? -1 : 1, off, x, z, edge);
      const t = smoothstep(0, 24, off);
      const far =
        lerp(edge, this.yAtZ(z), t) +
        off * 0.15 +
        16 * fbm2(x / 150, z / 150, this.seed + 7, 4) * smoothstep(2, 45, off);
      h = lerp(near, far, smoothstep(22, 85, off));
      if (withDetail && off < 0.25) {
        bump = this.groundDetail(nr.s, nr.d);
        h += bump;
      }
    }
    return { ...nr, h, bump, halfWidth: hw, onTrack: ad <= hw + 0.6 };
  }

  surface(x: number, z: number, hint: number, withKickers = true, withDetail = true): SurfaceSample {
    return this.heightFrom(x, z, this.nearest(x, z, hint), withKickers, withDetail);
  }

  /** Wheelbase pitch over the root and stone detail at (s, d): front wheel 0.62 m ahead, rear wheel 0.62 m behind. */
  detailPitch(s: number, d: number): number {
    const hf = this.groundDetail(s + 0.62, d) + this.obstacleDetail(s + 0.62, d);
    const hr = this.groundDetail(s - 0.62, d) + this.obstacleDetail(s - 0.62, d);
    return Math.atan2(hf - hr, 1.24);
  }

  /** Height at track coordinates (s, d), as the physics sees it. */
  heightSD(s: number, d: number, withKickers = true, withDetail = true): number {
    const p = this.pointXZ(s, d);
    return this.heightFrom(p.x, p.z, { idx: Math.floor(s / TRACK_STEP), s, d }, withKickers, withDetail).h;
  }

  // ---------------------------------------------------------------- obstacles

  /** Open clearings in the forest (low forest noise). */
  isClearing(x: number, z: number): boolean {
    return fbm2(x * 0.0065, z * 0.0065, this.seed + 17, 3) < -0.38;
  }

  private generateObstacles() {
    const rng = new Rng(this.seed ^ 0x51f00d);
    const obs: Obstacle[] = [];
    const gates = [this.startS + 6, ...this.checkpoints, this.finishS];
    for (let i = 4; i < this.n - 2; i++) {
      const s = i * TRACK_STEP;
      const hw = this.halfWidth[i];
      const jump = this.jumpW[i] > 0.05;
      const nearGate = gates.some((g) => Math.abs(g - s) < 5);
      for (const side of [-1, 1]) {
        // Trees right at the trail edge and thinning out up the hillside.
        const count = rng.int(0, 2);
        const edge = rng.chance(0.4) ? 1 : 0;
        for (let k = 0; k < count + edge; k++) {
          const sc = rng.range(0.7, 1.4);
          const r = 0.3 * sc;
          // The extra tree stands within a few metres of the edge, so the forest frames the trail.
          let e = k >= count ? 1.35 + r + rng.range(0, 3.2) : 1.35 + r + COLLISION_REACH * Math.pow(rng.next(), 2.1);
          if (jump && e < 4.5) e += 3;
          if (nearGate && e < 3) e += 2.5;
          const p = this.pointXZ(s + rng.range(-1, 1), side * (hw + e));
          if (this.isClearing(p.x, p.z) && e > 3) continue;
          const nr = this.nearestScan(p.x, p.z, i, 140);
          if (Math.abs(nr.d) < this.halfWidthAt(nr.s) + 1.1 + r) continue;
          const h = this.heightFrom(p.x, p.z, nr, false, false).h;
          obs.push({ x: p.x, y: h, z: p.z, r, kind: 'tree', scale: sc, rot: rng.range(0, 6.28), variant: rng.int(0, 2) });
        }
      }
      // Boulders: some at the trail edge, the rest on the hillside.
      if (i % 2 === 0 && rng.chance(0.26)) {
        const side = rng.chance(0.5) ? -1 : 1;
        const near = rng.chance(0.55);
        const sc = rng.range(0.35, near ? 0.9 : 2.2);
        const r = 0.8 * sc;
        const d = side * (hw + 0.55 + r + (near ? rng.range(0, 2) : rng.range(4, 36)));
        const p = this.pointXZ(s, d);
        const nr = this.nearestScan(p.x, p.z, i, 120);
        if (Math.abs(nr.d) < this.halfWidthAt(nr.s) + 0.5 + r || (jump && near) || nearGate) continue;
        const h = this.heightFrom(p.x, p.z, nr, false, false).h;
        obs.push({ x: p.x, y: h, z: p.z, r, kind: 'rock', scale: sc, rot: rng.range(0, 6.28), variant: rng.int(0, 2) });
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
      if (lip > s && (!best || lip < best.lipS)) best = { lipS: lip, d: 0, width: 2 * this.halfWidthAt(lip) };
    }
    return best;
  }
}
