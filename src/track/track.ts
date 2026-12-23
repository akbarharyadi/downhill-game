import { Rng } from '../util/rng';
import { noise1, noise2, fbm2 } from '../util/noise';
import { clamp, lerp, smoothstep } from '../util/math';
import { planSections } from './sections/sequence';
import { SECTIONS } from './sections/library';
import { SectionNamer } from './sections/names';
import { dipDepth, placeFeatures } from './sections/features';
import type { Bridge, Dip, Fork, Line, Section, SurfaceKind } from './sections/types';
import { CONDITION_ROLLING, WEAR, seededCondition, surfaceGrip, type Condition } from './conditions';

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
  /** Index of the fork whose A-line has this kicker, or -1. */
  fork: number;
  /** A gap jump: the distance from the lip to the landing (m); a landing shorter than this is a case. 0 when none. */
  gap: number;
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
 * Seeded downhill track: a narrow singletrack bench cut into a forested hillside, built from named sections (see
 * sections/). Everything here is deterministic from the seed so all peers build the same course. Only `condition`
 * (dry, damp or wet) and `wear` can change after construction. The condition changes the grip, not the shape. Wear
 * (runs ridden in a weekend) deepens the rut of the riding line in the wet; it is 0 outside a weekend.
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
  /** Bank angle (rad). Positive means a right turn, left (outer) side higher. Off-camber turns have the opposite sign. */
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
  /** The named sections, in order, covering 0..length. */
  readonly sections: Section[] = [];
  /** A/B forks (the corridor splits into two lines). */
  readonly forks: Fork[] = [];
  readonly bridges: Bridge[] = [];
  /** Dips across the corridor: gullies under bridges and forest roads. */
  readonly dips: Dip[] = [];
  readonly compressions: { s0: number; s1: number }[] = [];
  /** Total drop of the base profile (m). */
  readonly drop: number;
  readonly startS = 14;
  readonly finishS: number;
  obstacles: Obstacle[] = [];
  private grid = new Map<number, Obstacle[]>();
  private readonly cell = 8;
  private rootCells: number[][] = [];
  private stoneCells: number[][] = [];
  /** Fork index per sample (-1 none). */
  private forkIdx: Int16Array;
  /** Section index per sample. */
  private secIdx: Int16Array;
  /** Expected grip factor of the conditions along the riding line (for the AI speed plan). */
  private gripPlan: Float32Array;
  /** The same plan along the A lane and the B lane inside a fork (equal to `gripPlan` elsewhere). */
  private gripPlanLane: Record<Line, Float32Array>;
  private cond: Condition;
  /** The condition the seed gives (the menu may choose another). */
  readonly seededCondition: Condition;

  constructor(seed: number, condition?: Condition) {
    this.seed = seed >>> 0;
    const plan = planSections(this.seed);
    this.length = plan.length;
    this.n = Math.floor(this.length / TRACK_STEP) + 1;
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
    this.forkIdx = new Int16Array(n).fill(-1);
    this.secIdx = new Int16Array(n);
    this.gripPlan = new Float32Array(n).fill(1);
    this.gripPlanLane = { A: new Float32Array(n).fill(1), B: new Float32Array(n).fill(1) };
    this.finishS = this.length - 60;
    // Sections in order, with names.
    const namer = new SectionNamer(this.seed);
    let s = 0;
    for (const p of plan.sections) {
      this.sections.push({ kind: p.kind, name: namer.name(p.kind), s0: s, s1: s + p.len, grad: p.grad, pace: SECTIONS[p.kind].pace, fork: -1 });
      s += p.len;
    }
    this.sections[this.sections.length - 1].s1 = this.length;
    this.drop = this.generate(plan.drop, plan.sections);
    this.generateDetail();
    this.generateObstacles();
    this.seededCondition = seededCondition(this.seed);
    this.cond = condition ?? this.seededCondition;
    this.planGrip();
  }

  /** Track condition (dry, damp or wet): it changes the grip of each surface. */
  get condition(): Condition {
    return this.cond;
  }
  set condition(c: Condition) {
    if (c === this.cond) return;
    this.cond = c;
    this.planGrip();
  }

  private wearV = 0;
  /**
   * Track wear 0..1: the runs ridden in a race weekend. It counts only in the wet: the riding line turns into mud
   * ruts (deeper, less grip on the loam, more rolling resistance). 0 outside a weekend, so a seed builds the same track.
   */
  get wear(): number {
    return this.wearV;
  }
  set wear(w: number) {
    const v = Math.max(0, Math.min(1, Number.isFinite(w) ? w : 0));
    if (v === this.wearV) return;
    this.wearV = v;
    this.planGrip();
  }

  private rainV = 1;
  private rainK = 1;
  /**
   * Rain strength 0..1 (only in the wet): 1 is a downpour (the wet grip and rolling of conditions.ts), less is a shower
   * between damp and wet. 1 outside a weekend, so the wet of a room or a challenge link does not change.
   */
  get rain(): number {
    return this.rainV;
  }
  set rain(r: number) {
    const v = Math.max(0, Math.min(1, Number.isFinite(r) ? r : 1));
    if (v === this.rainV) return;
    this.rainV = v;
    // A shower acts less than its number says: the effect grows faster than the strength.
    this.rainK = v >= 1 ? 1 : v ** 2.5;
    if (this.cond === 'wet') this.planGrip();
  }

  /** How much of the wet acts now (0 is a damp track, 1 the full wet): the strength of the rain, curved. */
  get wetK(): number {
    return this.cond === 'wet' ? this.rainK : 0;
  }

  /** The wear that acts now: only in the wet. */
  get mud(): number {
    return this.cond === 'wet' ? this.wearV : 0;
  }

  private generate(dropTarget: number, plans: { amp: number; wave: number; noise: boolean }[]): number {
    const { n, seed } = this;
    const L = this.length;
    const secs = this.sections;
    for (let i = 0; i < n; i++) {
      const si = i * TRACK_STEP;
      let k = 0;
      while (k < secs.length - 1 && si >= secs[k].s1) k++;
      this.secIdx[i] = k;
    }

    // Heading: a slow wander across the mountain plus the turns of each section, faded to straight at start and finish.
    for (let i = 0; i < n; i++) {
      const s = i * TRACK_STEP;
      const fade = smoothstep(40, 140, s) * (1 - smoothstep(L - 200, L - 90, s));
      let y = 0.42 * noise1(s / 300 + 3.1, seed + 11) + 0.16 * noise1(s / 120 + 7.7, seed + 12);
      const k = this.secIdx[i];
      for (let j = Math.max(0, k - 1); j <= Math.min(secs.length - 1, k + 1); j++) {
        const sec = secs[j];
        const w = smoothstep(sec.s0 - 12, sec.s0 + 12, s) * (1 - smoothstep(sec.s1 - 12, sec.s1 + 12, s));
        if (w <= 0) continue;
        const p = plans[j];
        const u = s - sec.s0;
        const turn = p.noise ? p.amp * clamp(1.6 * noise1(u / (p.wave / 2) + 0.37 * j, seed + 100 + j), -1, 1) : p.amp * Math.sin((2 * Math.PI * u) / p.wave);
        y += turn * w;
      }
      this.yaw[i] = clamp(y, -1.15, 1.15) * fade;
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
      for (let k = -5; k <= 5; k++) {
        const j = i + k;
        if (j < 0 || j >= n) continue;
        sum += raw[j];
        c++;
      }
      this.curvature[i] = sum / c;
    }

    // Features of the sections.
    placeFeatures(seed, secs, {
      kickers: this.kickers,
      tabletops: this.tabletops,
      rollers: this.rollers,
      rockGardens: this.rockGardens,
      forks: this.forks,
      bridges: this.bridges,
      dips: this.dips,
      compressions: this.compressions,
      curvature: (s) => this.sampleArr(this.curvature, s),
    });
    this.forks.forEach((f, fi) => {
      secs[f.section].fork = fi;
      for (let i = Math.max(0, Math.floor(f.s0 / TRACK_STEP)); i <= Math.min(n - 1, Math.ceil(f.s1 / TRACK_STEP)); i++) this.forkIdx[i] = fi;
    });
    // The road-gap kicker stands on the A-lane.
    for (const k of this.kickers) if (k.fork >= 0) k.d = this.laneD(this.forks[k.fork], 'A', k.s0 + k.len);

    // Bank: berms from the curvature, scaled by the section (flat turns, off-camber in the woods), none in a fork.
    for (let i = 0; i < n; i++) {
      const si = i * TRACK_STEP;
      let f = 0;
      let wsum = 0;
      for (let j = Math.max(0, this.secIdx[i] - 1); j <= Math.min(secs.length - 1, this.secIdx[i] + 1); j++) {
        const sec = secs[j];
        const w = smoothstep(sec.s0 - 10, sec.s0 + 10, si) * (1 - smoothstep(sec.s1 - 10, sec.s1 + 10, si));
        f += SECTIONS[sec.kind].bank * w;
        wsum += w;
      }
      f = wsum > 0 ? f / wsum : 1;
      const fk = this.forkIdx[i] >= 0 ? this.forkW(this.forks[this.forkIdx[i]], si) : 0;
      this.bank[i] = clamp(this.curvature[i] * 19, -0.46, 0.46) * f * (1 - fk);
    }

    // Checkpoints every 330 m, clear of forks, bridges and roads.
    for (let c = 330; c < this.finishS - 120; c += 330) {
      let s = c;
      for (let k = 0; k < 80 && this.inSpecial(s, 12); k++) s += 4;
      this.checkpoints.push(s);
    }
    // Jump lines: wider from the run-in to the landing (not the A-line kicker of a fork: the fork is wide already).
    const zones: [number, number][] = [
      ...this.kickers.filter((k) => k.fork < 0).map((k) => [k.s0 - 30, k.s0 + k.len + 72] as [number, number]),
      ...this.tabletops.map((t) => [t.s0 - 30, t.s0 + t.up + t.top + t.down + 18] as [number, number]),
    ];
    for (let i = 0; i < n; i++) {
      const si = i * TRACK_STEP;
      let w = 0;
      for (const [a, b] of zones) w = Math.max(w, smoothstep(a - 12, a, si) * (1 - smoothstep(b, b + 12, si)));
      this.jumpW[i] = w;
    }
    // Width: a narrow bench, wider in berms and on jump lines; a wide start ramp and finish arena; both lanes in a fork.
    for (let i = 0; i < n; i++) {
      const si = i * TRACK_STEP;
      const base = 1.3 + 0.22 * noise1(si / 70 + 0.7, seed + 41);
      let hw = base + 0.95 * (Math.abs(this.bank[i]) / 0.46) + 0.75 * this.jumpW[i];
      hw = Math.max(hw, 4.2 * (1 - smoothstep(60, 140, si)));
      hw = Math.max(hw, 4.6 * smoothstep(this.finishS - 120, this.finishS - 40, si));
      const fi = this.forkIdx[i];
      if (fi >= 0) {
        const f = this.forks[fi];
        const w = this.forkW(f, si);
        if (w > 0) hw = Math.max(hw, (f.sep + f.bWiggle) * w + f.lane + 0.35);
      }
      this.halfWidth[i] = hw;
    }
    for (const k of this.kickers) {
      if (k.fork >= 0) continue;
      const hw = this.halfWidth[Math.floor((k.s0 + k.len) / TRACK_STEP)];
      k.width = k.kind === 'dirt' ? 2 * hw - 0.2 : 1.9;
    }
    // Hillside: the side that rises changes slowly along the course.
    for (let i = 0; i < n; i++) {
      const si = i * TRACK_STEP;
      this.crossSlope[i] = 0.6 * clamp(1.7 * noise1(si / 380 + 0.3, seed + 51), -1, 1);
    }
    // Slope profile: the section gradients (blended at the joins), steeper landing zones after each kicker, the
    // compressions, a flat start and a flat finish. The section part is scaled so the total drop hits the target.
    const secG = new Float32Array(n);
    for (let i = 0; i < n; i++) secG[i] = secs[this.secIdx[i]].grad;
    const blended = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      let sum = 0;
      let c = 0;
      for (let k = -8; k <= 8; k++) {
        const j = i + k;
        if (j < 0 || j >= n) continue;
        sum += secG[j];
        c++;
      }
      blended[i] = sum / c;
    }
    const extra = new Float32Array(n);
    const fixed = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      const s = i * TRACK_STEP;
      let g = 0.025 * noise1(s / 55, seed + 22);
      for (const k of this.kickers) {
        if (k.fork >= 0) continue;
        const u = (s - (k.s0 + k.len + 2)) / 44;
        if (u > 0 && u < 1) g += 0.27 * Math.sin(Math.PI * u);
      }
      for (const c of this.compressions) {
        // Steep into the compression, flat out of it: the bottom is the G-out.
        const u = (s - c.s0) / (c.s1 - c.s0);
        if (u > 0 && u < 1) g += u < 0.55 ? 0.17 * Math.sin((Math.PI * u) / 0.55) : -0.15 * Math.sin((Math.PI * (u - 0.55)) / 0.45);
      }
      extra[i] = g;
      if (s < 40 || s > L - 70) fixed[i] = 1;
    }
    let secDrop = 0;
    let rest = 0;
    for (let i = 0; i < n; i++) {
      const s = i * TRACK_STEP;
      if (fixed[i]) rest += (s < 40 ? 0.03 : 0.05) * TRACK_STEP;
      else {
        secDrop += blended[i] * TRACK_STEP;
        rest += extra[i] * TRACK_STEP;
      }
    }
    const scale = clamp((dropTarget - rest) / Math.max(1, secDrop), 0.75, 1.3);
    let y = dropTarget + 140;
    for (let i = 0; i < n; i++) {
      const s = i * TRACK_STEP;
      let g = fixed[i] ? (s < 40 ? 0.03 : 0.05) : Math.max(0.035, blended[i] * scale + extra[i]);
      if (fixed[i]) g = s < 40 ? 0.03 : 0.05;
      this.baseY[i] = y;
      y -= g * TRACK_STEP;
    }
    for (let i = 0; i < n; i++) this.profileY[i] = this.baseY[i] + this.featureHeight(i * TRACK_STEP);
    // Braking bumps: on the run-in to tight corners and to jump lips.
    const lips = [...this.kickers.filter((k) => k.fork < 0).map((k) => k.s0), ...this.tabletops.map((t) => t.s0)];
    for (let i = 0; i < n; i++) {
      let k = 0;
      for (let j = i + 2; j < Math.min(n, i + 12); j++) k = Math.max(k, Math.abs(this.curvature[j]));
      let w = smoothstep(0.007, 0.018, k) * (1 - smoothstep(0.012, 0.02, Math.abs(this.curvature[i])) * 0.6);
      const si = i * TRACK_STEP;
      for (const l of lips) if (si > l - 28 && si < l - 6) w = Math.max(w, 0.55);
      // Rock gardens are rough all through; the fork run-ins get braking bumps.
      for (const g of this.rockGardens) if (si > g.s0 && si < g.s1) w = Math.max(w, 0.35);
      for (const f of this.forks) if (si > f.s0 - 26 && si < f.s0 - 4) w = Math.max(w, 0.5);
      this.brakeW[i] = w;
    }
    return this.baseY[0] - this.baseY[n - 1];
  }

  /** True near a fork, a bridge or a road (no gates or splits there). */
  inSpecial(s: number, pad = 0): boolean {
    for (const f of this.forks) if (s > f.s0 - pad && s < f.s1 + pad) return true;
    for (const b of this.bridges) if (s > b.s0 - 8 - pad && s < b.s1 + 8 + pad) return true;
    for (const d of this.dips) if (s > d.s0 - pad && s < d.s3 + pad) return true;
    return false;
  }

  /** Dirt features (tabletops, rollers) and dips (gullies, roads) added to the base profile. */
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
    for (const d of this.dips) h -= dipDepth(d, s);
    return h;
  }

  /** Depth of the dips at s (>= 0). */
  dipAt(s: number): number {
    let h = 0;
    for (const d of this.dips) h += dipDepth(d, s);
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

  /** True on an A-line feature (drop edge and landing, road gap) or a bridge: no roots or stones, no remount there. */
  onFeature(s: number): boolean {
    for (const f of this.forks) {
      if (f.kind === 'drop' && s > f.featS - 8 && s < f.featS + 14) return true;
      if (f.kind === 'road' && s > f.featS - 10 && s < f.roadS + f.roadW / 2 + 16) return true;
    }
    for (const b of this.bridges) if (s > b.s0 - 3 && s < b.s1 + 8) return true;
    return false;
  }

  // ---------------------------------------------------------------- sections and forks

  /** Index of the section at s. */
  sectionIndexAt(s: number): number {
    const i = clamp(Math.round(s / TRACK_STEP), 0, this.n - 1);
    return this.secIdx[i];
  }

  sectionAt(s: number): Section {
    return this.sections[this.sectionIndexAt(s)];
  }

  /** The fork at s, or null. */
  forkAt(s: number): Fork | null {
    const i = clamp(Math.round(s / TRACK_STEP), 0, this.n - 1);
    const fi = this.forkIdx[i];
    if (fi < 0) return null;
    const f = this.forks[fi];
    return s >= f.s0 && s <= f.s1 ? f : null;
  }

  /** 0..1: how far the corridor is split at s (0 before the split, 1 between the ramps). */
  forkW(f: Fork, s: number): number {
    return smoothstep(f.s0, f.s0 + f.ramp, s) * (1 - smoothstep(f.s1 - f.ramp, f.s1, s));
  }

  /** 0..1 progress through the full split. */
  private forkU(f: Fork, s: number): number {
    return clamp((s - f.s0 - f.ramp) / Math.max(1, f.s1 - f.s0 - 2 * f.ramp), 0, 1);
  }

  /** Lateral centre of a line of a fork at s. The B-line swings out to the side a few times (the ride-around). */
  laneD(f: Fork, line: Line, s: number): number {
    const w = this.forkW(f, s);
    if (line === 'A') return f.aSide * f.sep * w;
    const u = this.forkU(f, s);
    const swing = f.bWiggle * (0.5 - 0.5 * Math.cos(2 * Math.PI * f.bSwings * u)) * w;
    return -f.aSide * (f.sep * w + swing);
  }

  /** The line of a fork that lateral offset d is on (the nearer lane). */
  lineOf(f: Fork, s: number, d: number): Line {
    const dc = (this.laneD(f, 'A', s) + this.laneD(f, 'B', s)) / 2;
    return (d - dc) * f.aSide >= 0 ? 'A' : 'B';
  }

  /** The divider between the lines at s: its centre and half width (0 when the lines touch). */
  divider(f: Fork, s: number): { c: number; half: number } {
    const a = this.laneD(f, 'A', s);
    const b = this.laneD(f, 'B', s);
    const ia = a - f.aSide * f.lane;
    const ib = b + f.aSide * f.lane;
    return { c: (ia + ib) / 2, half: Math.max(0, ((ia - ib) * f.aSide) / 2) };
  }

  /** A-line height relative to the base at s: the drop, the chute or the road-gap landing. */
  aHeight(f: Fork, s: number): number {
    const end = f.s1 - f.ramp;
    if (f.kind === 'drop') {
      const x = s - f.featS;
      if (x < -3) return 0;
      // A small lip at the edge, a steep rock face (45 % of the drop), then a steep landing ramp.
      if (x < 0) return 0.12 * smoothstep(-3, 0, x);
      const cliff = 0.45 * f.aDrop;
      const h = cliff * smoothstep(0, 1.1, x) + (f.aDrop - cliff) * smoothstep(1.1, 10, x);
      return -h * (1 - smoothstep(f.featS + 12, end, s));
    }
    if (f.kind === 'chute') {
      return -f.aDrop * smoothstep(f.featS, f.featS + f.chuteLen, s) * (1 - smoothstep(f.featS + f.chuteLen + 3, end, s));
    }
    // Road gap: a steep landing past the road.
    const land = f.roadS + f.roadW / 2 + 2.4;
    return -f.aDrop * smoothstep(land - 1, land + 9, s) * (1 - smoothstep(land + 12, end, s));
  }

  /** B-line height relative to the base at s: it traverses higher and drops back at the end. */
  bHeight(f: Fork, s: number): number {
    if (f.bRise === 0) return 0;
    const a = f.s0 + f.ramp;
    const b = f.s1 - f.ramp;
    return f.bRise * smoothstep(a, a + 22, s) * (1 - smoothstep(b - 22, b, s));
  }

  /** Height offset of the fork lanes at (s, d): each lane is level across, the divider between them is a bank. */
  forkOffset(s: number, d: number): number {
    const f = this.forkAt(s);
    if (!f) return 0;
    const hA = this.aHeight(f, s);
    const hB = this.bHeight(f, s);
    if (hA === 0 && hB === 0) return 0;
    const dv = this.divider(f, s);
    const half = Math.max(0.35, dv.half);
    const t = smoothstep(-half, half, (d - dv.c) * f.aSide);
    return hB + (hA - hB) * t;
  }

  /** True when (s, d) is on a lane of the fork at s, or on the bench outside a fork. */
  onLine(s: number, d: number, margin = 0.3): boolean {
    const f = this.forkAt(s);
    if (!f || this.forkW(f, s) < 0.3) return Math.abs(d) <= this.halfWidthAt(s) + 0.6;
    return Math.abs(d - this.laneD(f, 'A', s)) <= f.lane + margin || Math.abs(d - this.laneD(f, 'B', s)) <= f.lane + margin;
  }

  /** The riding line nearest to lateral offset d at s: the lane centre in a fork, else the worn line. */
  lineNear(s: number, d: number): number {
    const f = this.forkAt(s);
    if (!f || this.forkW(f, s) < 0.05) return this.lineAt(s);
    return this.laneD(f, this.lineOf(f, s, d), s);
  }

  /** A safe lateral place to put a rider back at s near d: inside a lane in a fork, inside the bench elsewhere. */
  safeD(s: number, d: number): number {
    const f = this.forkAt(s);
    if (f && this.forkW(f, s) > 0.05) {
      const c = this.laneD(f, this.lineOf(f, s, d), s);
      return clamp(d, c - (f.lane - 0.4), c + (f.lane - 0.4));
    }
    const hw = this.halfWidthAt(s);
    return clamp(d, -(hw - 0.45), hw - 0.45);
  }

  /** Curvature of a line at s (centre line curvature plus the lateral swing of the lane). */
  lineCurvature(s: number, line: Line | null): number {
    const k = this.curvatureAt(s);
    const f = line ? this.forkAt(s) : null;
    if (!f || !line) return k;
    const h = 2;
    const dd = (this.laneD(f, line, s + h) - 2 * this.laneD(f, line, s) + this.laneD(f, line, s - h)) / (h * h);
    return k + dd;
  }

  // ---------------------------------------------------------------- surface and grip

  /** Ground under (s, d): wood on a bridge deck, gravel on a road, rock and roots, the loose B-line, or loam. */
  surfaceAt(s: number, d: number): SurfaceKind {
    for (const b of this.bridges) if (s >= b.s0 && s <= b.s1 && Math.abs(d - b.d) <= b.width / 2) return 'wood';
    for (const dp of this.dips) if (dp.kind === 'road' && s > dp.s0 + 0.5 && s < dp.s3 - 0.5) return 'gravel';
    const c = Math.floor(s / 2);
    if (c >= 0 && c < this.rootCells.length) {
      for (const i of this.stoneCells[c]) {
        const st = this.stones[i];
        const ds = s - st.s;
        const dd = d - st.d;
        const rr = st.r + 0.15;
        if (ds * ds + dd * dd < rr * rr) return 'rock';
      }
      // A root under either wheel (0.6 m around the bike centre).
      for (const i of this.rootCells[c]) {
        const r = this.roots[i];
        const ca = Math.cos(r.a);
        const sa = Math.sin(r.a);
        const ds = s - r.s;
        const dd = d - r.d;
        const u = dd * ca + ds * sa;
        if (Math.abs(u) > r.len * 0.5) continue;
        const v = ds * ca - dd * sa;
        if (Math.abs(v) < r.r + 0.6) return 'roots';
      }
    }
    for (const g of this.rockGardens) if (s >= g.s0 && s <= g.s1) return 'rock';
    const f = this.forkAt(s);
    if (f && this.forkW(f, s) > 0.5 && this.lineOf(f, s, d) === 'B') return 'loose';
    return 'loam';
  }

  /** Grip factor of the condition (and the mud of the wear) for a surface. */
  gripFor(kind: SurfaceKind): number {
    let g = surfaceGrip(this.cond, kind);
    if (this.cond === 'wet' && this.rainK < 1) {
      const d = surfaceGrip('damp', kind);
      g = d + (g - d) * this.rainK;
    }
    return kind === 'loam' || kind === 'loose' ? g * (1 - WEAR.grip * this.mud) : g;
  }

  /** Grip factor of the condition and the surface at (s, d). */
  gripAt(s: number, d: number): number {
    return this.gripFor(this.surfaceAt(s, d));
  }

  /** Extra rolling resistance (m/s²) of the condition and the wear for a surface. */
  rollingFor(kind: SurfaceKind): number {
    const r = CONDITION_ROLLING[this.cond][kind] * (this.cond === 'wet' ? this.rainK : 1);
    return kind === 'loam' || kind === 'loose' ? r + WEAR.rolling * this.mud : r;
  }

  /**
   * Expected grip factor along the riding line around s (for the AI speed plan). In a fork, pass the line the rider
   * chose: the B-line is loose and rough, so its plan differs from the plan of the centre line.
   */
  plannedGrip(s: number, line?: Line | null): number {
    return this.sampleArr(line ? this.gripPlanLane[line] : this.gripPlan, s);
  }

  private planGrip() {
    const plan = (out: Float32Array, i: number, d: (ss: number) => number) => {
      const s = i * TRACK_STEP;
      let sum = 0;
      let min = 2;
      let c = 0;
      for (let k = -6; k <= 6; k++) {
        const ss = s + k * 0.5;
        const g = this.gripFor(this.surfaceAt(ss, d(ss)));
        sum += g;
        min = Math.min(min, g);
        c++;
      }
      out[i] = 0.5 * (sum / c + min);
    };
    for (let i = 0; i < this.n; i++) {
      plan(this.gripPlan, i, (ss) => this.lineAt(ss));
      // Inside a fork, a rider is on the lane of its line; outside it is on the worn line.
      for (const line of ['A', 'B'] as const) {
        plan(this.gripPlanLane[line], i, (ss) => {
          const f = this.forkAt(ss);
          return f && this.forkW(f, ss) > 0.02 ? this.laneD(f, line, ss) : this.lineAt(ss);
        });
      }
    }
  }

  // ---------------------------------------------------------------- detail

  /** Roots across the line, stones set into it and rock gardens. */
  private generateDetail() {
    const rng = new Rng(this.seed ^ 0x2007);
    const L = this.finishS - 60;
    const nearGate = (s: number) => [this.startS, ...this.checkpoints, this.finishS].some((c) => Math.abs(s - c) < 22);
    const density = (s: number, which: 'roots' | 'stones') => SECTIONS[this.sectionAt(s).kind][which];
    const addStone = (s: number, d: number, r: number, h: number) =>
      this.stones.push({ s, d, r, h, rot: rng.range(0, 6.28), variant: rng.int(0, 7) });
    // Lateral range for detail at s: the lanes in a fork, the bench elsewhere.
    const lateral = (s: number): number => {
      const f = this.forkAt(s);
      if (f && this.forkW(f, s) > 0.4) {
        const line: Line = rng.chance(0.5) ? 'A' : 'B';
        return this.laneD(f, line, s) + rng.range(-(f.lane - 0.15), f.lane - 0.15);
      }
      const hw = this.halfWidthAt(s);
      return rng.range(-hw + 0.15, hw - 0.15);
    };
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
    // Loose embedded stones along the rest of the line (more on the B-lines: they are loose and rough).
    for (let s = 120; s < L; s += rng.range(5, 14) / Math.max(0.3, density(s, 'stones'))) {
      if (this.onJumpFace(s) || nearGate(s) || this.onFeature(s)) continue;
      const r = rng.range(0.07, 0.18);
      addStone(s, lateral(s), r, r * rng.range(0.25, 0.4));
    }
    for (const f of this.forks) {
      for (let s = f.s0 + f.ramp + 4; s < f.s1 - f.ramp - 4; s += rng.range(1.5, 3.5)) {
        if (this.onFeature(s)) continue;
        const c = this.laneD(f, 'B', s);
        const r = rng.range(0.08, 0.16);
        addStone(s, c + rng.range(-(f.lane - 0.2), f.lane - 0.2), r, r * rng.range(0.25, 0.4));
      }
    }
    // Roots: single roots and small groups crossing the line at an angle (dense in the woods).
    for (let s = 140; s < L; s += rng.range(12, 34) / Math.max(0.25, density(s, 'roots'))) {
      if (this.onJumpFace(s) || nearGate(s) || this.onFeature(s)) continue;
      const count = rng.int(1, 3);
      let rs = s;
      for (let k = 0; k < count; k++) {
        const a = rng.range(-0.75, 0.75);
        const r = rng.range(0.05, 0.085) * (rng.chance(0.15) ? 1.3 : 1);
        const f = this.forkAt(rs);
        if (f && this.forkW(f, rs) > 0.2) {
          // In a fork a root crosses one lane only.
          const line: Line = rng.chance(0.5) ? 'A' : 'B';
          const c = this.laneD(f, line, rs);
          this.roots.push({ s: rs, d: c + rng.range(-0.3, 0.3), a: a * 0.6, r, len: (2 * f.lane) / Math.cos(a * 0.6) + 0.8 });
        } else {
          const hw = this.halfWidthAt(rs);
          this.roots.push({ s: rs, d: rng.range(-0.4, 0.4), a, r, len: (2 * hw) / Math.cos(a) + 1.4 });
        }
        rs += rng.range(0.6, 2.6);
      }
    }
    // Spatial buckets along s for the surface queries.
    const cells = Math.ceil(this.length / 2) + 2;
    this.rootCells = Array.from({ length: cells }, () => []);
    this.stoneCells = Array.from({ length: cells }, () => []);
    this.roots.forEach((r, i) => {
      // A root at an angle reaches about (len / 2) * sin(a) metres along s; the surface query looks 0.6 m around it.
      const reach = Math.abs(Math.sin(r.a)) * r.len * 0.5 + r.r + 0.8;
      for (let c = Math.floor((r.s - reach) / 2); c <= Math.floor((r.s + reach) / 2); c++) if (c >= 0 && c < cells) this.rootCells[c].push(i);
    });
    this.stones.forEach((st, i) => {
      for (let c = Math.floor((st.s - st.r - 0.2) / 2); c <= Math.floor((st.s + st.r + 0.2) / 2); c++) if (c >= 0 && c < cells) this.stoneCells[c].push(i);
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

  /** True when the bank at s is a berm (it leans into the turn), not an off-camber. */
  isBerm(s: number): boolean {
    return this.bankAt(s) * this.curvatureAt(s) > 0;
  }

  /** Lateral offset of the worn riding line (the rut) at s. On a bridge the line is the middle of the deck. */
  lineAt(s: number) {
    let k = 1;
    for (const b of this.bridges) k = Math.min(k, 1 - smoothstep(b.s0 - 14, b.s0 - 4, s) * (1 - smoothstep(b.s1, b.s1 + 6, s)));
    return 0.28 * noise1(s / 26 + 0.4, this.seed + 61) * Math.min(1, this.halfWidthAt(s) - 0.9) * k;
  }

  /** The rut centre for the ground detail: the nearer lane in a fork. */
  private rutAt(s: number, d: number): number {
    const f = this.forkAt(s);
    if (!f || this.forkW(f, s) < 0.05) return this.lineAt(s);
    return this.laneD(f, this.lineOf(f, s, d), s);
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
   * curves up toward its outer edge (a concave wall of dirt). In a fork each lane has its own height.
   */
  trackSurfaceY(s: number, d: number): number {
    const hw = this.halfWidthAt(s);
    const dd = clamp(d, -hw, hw);
    const b = this.bankAt(s);
    let y = this.centreY(s) - dd * Math.tan(b);
    if (b !== 0 && Math.sign(dd) === -Math.sign(b) && this.isBerm(s)) {
      const u = Math.abs(dd) / hw;
      y += 0.45 * (Math.abs(b) / 0.46) * u * u;
    }
    return y + this.forkOffset(s, dd);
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
    const dl = d - this.rutAt(s, d);
    const rutDepth = 0.03 + 0.02 * noise1(s / 18, this.seed + 62);
    // The worn line: a wide, shallow dip where the wheels run, with a narrow rut in it.
    let h = -rutDepth * Math.exp(-(dl * dl) / 0.03) - 0.04 * Math.exp(-(dl * dl) / 0.35);
    // Mud ruts of a wet weekend: the narrow rut gets deeper and a little wider, in patches along the line.
    const mud = this.mud;
    if (mud > 0) h -= WEAR.rutDepth * mud * (0.65 + 0.35 * noise1(s / 9, this.seed + 64)) * Math.exp(-(dl * dl) / 0.045);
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

  /** Height of a bridge deck above the ground at (s, d), or 0. The first 2.5 m are a plank ramp up to the deck. */
  private bridgeHeight(s: number, d: number): number {
    for (const b of this.bridges) {
      if (s < b.s0 || s > b.s1 || Math.abs(d - b.d) > b.width / 2) continue;
      const deck = this.centreY(s) + this.dipAt(s) + b.deck;
      const ground = this.trackSurfaceY(s, d);
      const ramp = smoothstep(b.s0, b.s0 + 2.5, s);
      return Math.max(0, (deck - ground) * ramp);
    }
    return 0;
  }

  /** Kicker (and bridge deck) height at (s, d). `onlyDirt` leaves out the wooden kickers and bridges (they are separate meshes). */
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
    if (!onlyDirt && this.bridges.length) return this.bridgeHeight(s, d);
    return 0;
  }

  /** d(kicker or deck height)/ds at (s, d); 0 when not on a kicker or a deck. */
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
    for (const b of this.bridges) {
      if (s < b.s0 || s > b.s1 || Math.abs(d - b.d) > b.width / 2) continue;
      const e = 0.25;
      const a = Math.max(b.s0, s - e);
      const c = Math.min(b.s1, s + e);
      return (this.bridgeHeight(c, d) - this.bridgeHeight(a, d)) / Math.max(0.05, c - a);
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
    // Berm wall on the outside of a corner (not on an off-camber).
    const bank = this.bankAt(s);
    const outer = Math.sign(bank) === -sgn && this.isBerm(s) ? Math.abs(bank) / 0.46 : 0;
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
    let onTrack: boolean;
    if (ad <= hw) {
      h = this.trackSurfaceY(nr.s, nr.d);
      if (withKickers) h += this.kickerHeight(nr.s, nr.d);
      if (withDetail) {
        bump = this.groundDetail(nr.s, nr.d) + this.obstacleDetail(nr.s, nr.d);
        h += bump;
      }
      onTrack = this.forks.length ? this.onLine(nr.s, nr.d) : true;
    } else {
      const edge = this.trackSurfaceY(nr.s, nr.d);
      const off = ad - hw;
      const near = this.sideHeight(nr.s, nr.d < 0 ? -1 : 1, off, x, z, edge);
      const t = smoothstep(0, 24, off);
      const far =
        lerp(edge, this.yAtZ(z) - this.dipAt(nr.s) * (1 - smoothstep(10, 40, off)), t) +
        off * 0.15 +
        16 * fbm2(x / 150, z / 150, this.seed + 7, 4) * smoothstep(2, 45, off);
      h = lerp(near, far, smoothstep(22, 85, off));
      if (withDetail && off < 0.25) {
        bump = this.groundDetail(nr.s, nr.d);
        h += bump;
      }
      onTrack = ad <= hw + 0.6 && (this.forks.length ? this.onLine(nr.s, nr.d) : true);
    }
    return { ...nr, h, bump, halfWidth: hw, onTrack };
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
      // The road: no trees on it.
      const road = this.dips.some((dp) => dp.kind === 'road' && s > dp.s0 - 3 && s < dp.s3 + 3);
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
          if (road) continue;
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
        if (Math.abs(nr.d) < this.halfWidthAt(nr.s) + 0.5 + r || (jump && near) || nearGate || road) continue;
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

  /**
   * Next kicker or tabletop take-off ahead of s, as the lip distance and lateral centre. With `d`, an A-line kicker
   * counts only for a rider on the A-line (near its lane).
   */
  nextJump(s: number, d?: number): { lipS: number; d: number; width: number } | null {
    let best: { lipS: number; d: number; width: number } | null = null;
    for (const k of this.kickers) {
      const lip = k.s0 + k.len;
      if (k.fork >= 0 && d !== undefined && Math.abs(d - k.d) > k.width / 2 + 1.2) continue;
      if (lip > s && (!best || lip < best.lipS)) best = { lipS: lip, d: k.d, width: k.width };
    }
    for (const t of this.tabletops) {
      const lip = t.s0 + t.up;
      if (lip > s && (!best || lip < best.lipS)) best = { lipS: lip, d: 0, width: 2 * this.halfWidthAt(lip) };
    }
    return best;
  }
}
