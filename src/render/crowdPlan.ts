import type { Track } from '../track/track';
import type { RaceCourse } from '../race/course';
import { Rng } from '../util/rng';
import { ARENA, CROWD_OFFSET } from './venueLayout';

/**
 * Where the spectators stand. Pure data (no three.js): the crowd renderer draws it, the audio reads the loudness from it,
 * and a test checks it. The plan is seeded from the track, so every machine gets the same crowd.
 *
 * Spectators stand behind the fence or tape: at the start, at each split, at the speed trap, at rock gardens and jumps,
 * at the A-line feature of each fork (on the A-line side, outside the whole fork corridor, so they never stand between
 * the lines), and densely along the barriers at the finish.
 */

/** The ten bodies of crowd_spectators.glb, in the row order of the impostor atlas (crowd_impostor.json, top to bottom). */
export const BODY_ORDER = [6, 1, 2, 3, 4, 5, 7, 8, 9, 10] as const;

export type SpotKind = 'start' | 'split' | 'trap' | 'rock' | 'jump' | 'fork' | 'finish';

export interface CrowdSpot {
  kind: SpotKind;
  /** Track s of the centre. */
  s: number;
  /** Spectators at this spot. */
  count: number;
  /** 0..1: how loud this spot is. */
  loud: number;
  /** Reach of the noise along the track (m). */
  reach: number;
}

export interface Spectator {
  x: number;
  y: number;
  z: number;
  /** Rotation about Y so that the spectator (who faces +Z at rest) looks at the track. */
  yaw: number;
  scale: number;
  /** Index 0..9 into BODY_ORDER (the glTF mesh spectator_NN). */
  body: number;
  /** The default clip (with its prop) instead of Idle_Sway. */
  active: boolean;
  /** Start phase 0..1. */
  phase: number;
  /** Track s, and the index of the spot. */
  s: number;
  spot: number;
}

export interface CrowdPlan {
  spots: CrowdSpot[];
  spectators: Spectator[];
  /** Debug: places left out and why. */
  skipped: { clear: number; blocked: number; steep: number };
}

export interface PlanDeps {
  track: Track;
  course: RaceCourse;
  /** Visible ground height at (s, d). */
  ground(s: number, d: number): number;
  /** True when a tree, rock or prop is within `r` metres of the world point. */
  blocked(x: number, z: number, r: number): boolean;
  /** True when a spectator may not stand at the world point (the venue structures). */
  keepClear?(s: number, d: number): boolean;
}

export function planCrowd(deps: PlanDeps): CrowdPlan {
  const { track: tr, course } = deps;
  const rng = new Rng(tr.seed ^ 0x5bd1e995);
  const spots: CrowdSpot[] = [];
  const spectators: Spectator[] = [];
  const skipped = { clear: 0, blocked: 0, steep: 0 };

  /** One row of spectators along the track on one side, starting `d0` metres outside the bench. */
  const row = (spot: number, s0: number, s1: number, d0: number, side: number, spacing: number, abs = false) => {
    for (let s = s0 + rng.range(0, spacing); s <= s1; s += spacing * rng.range(0.85, 1.3)) {
      const off = d0 + rng.range(-0.12, 0.18);
      const d = side * (abs ? off : tr.halfWidthAt(s) + off);
      if (deps.keepClear?.(s, d)) {
        skipped.clear++;
        continue;
      }
      const p = tr.pointXZ(s, d);
      if (deps.blocked(p.x, p.z, 0.45)) {
        skipped.blocked++;
        continue;
      }
      // Not on a very steep bank (over about 40 degrees): the feet would float or sink.
      const g0 = deps.ground(s, d - 0.5);
      const g1 = deps.ground(s, d + 0.5);
      if (Math.abs(g1 - g0) > 0.85) {
        skipped.steep++;
        continue;
      }
      const y = deps.ground(s, d);
      // Look at the track a few metres up the course: toward the oncoming rider.
      const t = tr.pointXZ(s - 5 - rng.range(0, 3), tr.lineAt(s));
      const yaw = Math.atan2(t.x - p.x, t.z - p.z) + rng.range(-0.25, 0.25);
      spectators.push({
        x: p.x,
        y,
        z: p.z,
        yaw,
        scale: rng.range(0.92, 1.06),
        body: rng.int(0, 9),
        active: rng.chance(0.78),
        phase: rng.next(),
        s,
        spot,
      });
    }
  };

  const addSpot = (kind: SpotKind, s: number, loud: number, reach: number, build: (i: number) => void) => {
    const i = spots.length;
    const before = spectators.length;
    spots.push({ kind, s, count: 0, loud, reach });
    build(i);
    spots[i].count = spectators.length - before;
  };

  const sides = [-1, 1];
  // Start: behind the fence on both sides of the hut.
  addSpot('start', tr.startS, 0.7, 70, (i) => {
    for (const side of sides) for (let r = 0; r < 5; r++) row(i, tr.startS - 11, tr.startS + 12, CROWD_OFFSET + r * 0.95, side, 0.95);
  });
  // Splits.
  for (const s of course.splits) {
    addSpot('split', s, 0.75, 75, (i) => {
      for (const side of sides) for (let r = 0; r < 5; r++) row(i, s - 13, s + 11, CROWD_OFFSET + r * 0.95, side, 0.95);
    });
  }
  // Speed trap.
  addSpot('trap', course.trap, 0.55, 60, (i) => {
    for (const side of sides) for (let r = 0; r < 2; r++) row(i, course.trap - 9, course.trap + 9, CROWD_OFFSET + r * 1, side, 1.05);
  });
  // Hard sections: rock gardens (one side, longer) and the landings of tabletops.
  tr.rockGardens.forEach((g, k) => {
    const mid = (g.s0 + g.s1) / 2;
    addSpot('rock', mid, 0.5, 55, (i) => {
      const side = k % 2 === 0 ? -1 : 1;
      const a = Math.max(g.s0, mid - 22);
      const b = Math.min(g.s1, mid + 22);
      for (let r = 0; r < 2; r++) row(i, a, b, CROWD_OFFSET + 0.3 + r * 1, side, 1.15);
    });
  });
  tr.tabletops.forEach((t, k) => {
    const mid = t.s0 + t.up + t.top;
    // One in two jumps has spectators.
    if (k % 2 === 1) return;
    addSpot('jump', mid, 0.45, 50, (i) => {
      const side = k % 4 === 0 ? 1 : -1;
      for (let r = 0; r < 2; r++) row(i, mid - 9, mid + 9, CROWD_OFFSET + 0.4 + r * 1, side, 1.1);
    });
  });
  // Forks: the drop, the chute top and the road gap draw a crowd on the A-line side, outside both lines.
  tr.forks.forEach((f) => {
    const mid = f.kind === 'road' ? f.roadS : f.featS + 4;
    addSpot('fork', mid, 0.6, 60, (i) => {
      for (let r = 0; r < 3; r++) row(i, mid - 10, mid + 12, CROWD_OFFSET + 0.4 + r * 1, f.aSide, 1.0);
    });
  });
  // Finish arena: five rows behind the barriers along the run-out, and rows across the end.
  const f = tr.finishS;
  addSpot('finish', f, 1, 110, (i) => {
    for (const side of sides) for (let r = 0; r < 8; r++) row(i, f - ARENA.back + 1, f + ARENA.front - 1, ARENA.halfWidth + 0.8 + r * 0.9, side, 0.8, true);
    // Across the end of the run-out, behind the crash pads.
    for (let r = 0; r < 3; r++) {
      const sEnd = f + 21.6 + r * 0.95;
      for (let d = -ARENA.halfWidth; d <= ARENA.halfWidth; d += 0.85 * rng.range(0.9, 1.25)) {
        if (deps.keepClear?.(sEnd, d)) continue;
        const p = tr.pointXZ(sEnd, d);
        if (deps.blocked(p.x, p.z, 0.45)) continue;
        spectators.push({
          x: p.x,
          y: deps.ground(sEnd, d),
          z: p.z,
          yaw: Math.atan2(tr.pointXZ(sEnd - 6, d * 0.5).x - p.x, tr.pointXZ(sEnd - 6, d * 0.5).z - p.z) + rng.range(-0.2, 0.2),
          scale: rng.range(0.92, 1.06),
          body: rng.int(0, 9),
          active: rng.chance(0.78),
          phase: rng.next(),
          s: sEnd,
          spot: i,
        });
      }
    }
  });
  return { spots, spectators, skipped };
}

/** 0..1: how loud the crowd is where the rider is (s). The loudest spot in reach counts. */
export function crowdLevel(spots: CrowdSpot[], s: number): number {
  let best = 0;
  for (const c of spots) {
    const k = c.loud * Math.max(0, 1 - Math.abs(s - c.s) / c.reach);
    if (k > best) best = k;
  }
  return best;
}

/** Row of the impostor atlas for a body (0..9) and the clip choice: even rows are Idle_Sway, odd rows the default clip. */
export function impostorRow(body: number, active: boolean): number {
  return body * 2 + (active ? 1 : 0);
}

/** The default clip of each body (BODY_ORDER) as the atlas shows it (row 2k + 1). It is also what the skinned character plays. */
export const ACTIVE_CLIPS: readonly string[] = ['Wave_Flag', 'Ring_Cowbell', 'Film_Phone', 'Cheer_ArmsUp', 'Clap', 'Clap', 'Ring_Cowbell', 'Film_Phone', 'Clap', 'Cheer_ArmsUp'];

/** Clip length in seconds of each atlas row (crowd_impostor.json). */
export const ROW_SECONDS: readonly number[] = [1.6, 1.6, 1.6, 0.64, 1.6, 1.6, 1.6, 0.96, 1.6, 0.8, 1.6, 0.8, 1.6, 0.64, 1.6, 1.6, 1.6, 0.8, 1.6, 0.96];
