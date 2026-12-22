import type { Track } from '../track/track';

/** Race timing points on a track. The same seed gives the same points on every machine. */
export interface RaceCourse {
  /** Split points (track s), 4 or 5, in order. */
  splits: number[];
  /** Speed trap (track s): the speed is taken where the rider crosses it. */
  trap: number;
  /** Spots where the crowd stands: splits, rock gardens, big jumps and the finish. */
  crowd: number[];
}

/** Largest number of split points (the network check uses it). */
export const MAX_SPLITS = 5;

export function raceCourse(tr: Track): RaceCourse {
  const a = tr.startS;
  const b = tr.finishS;
  const n = 4 + (tr.seed & 1);
  const splits: number[] = [];
  for (let i = 1; i <= n; i++) {
    let s = a + ((b - a) * i) / (n + 1);
    // Not on a jump (a rider in the air crosses it at an odd moment) and not on a sharp turn.
    for (let k = 0; k < 40 && (tr.onJumpFace(s) || tr.inJumpZone(s) || Math.abs(tr.curvatureAt(s)) > 0.015); k++) s += 3;
    splits.push(Math.round(s));
  }
  // Speed trap: the end of the steepest straight run in the second half, clear of jumps.
  let trap = a + (b - a) * 0.6;
  let best = -Infinity;
  for (let s = a + (b - a) * 0.35; s < b - 80; s += 4) {
    if (tr.onJumpFace(s)) continue;
    let k = 0;
    for (let u = -40; u <= 10; u += 5) k = Math.max(k, Math.abs(tr.curvatureAt(s + u)));
    if (k > 0.01) continue;
    // Drop over the 80 m before it: more drop on a straight run gives more speed.
    const drop = tr.sampleArr(tr.baseY, s - 80) - tr.sampleArr(tr.baseY, s);
    if (drop > best) {
      best = drop;
      trap = s;
    }
  }
  trap = Math.round(trap);
  const crowd = [...splits, trap, b];
  for (const g of tr.rockGardens) crowd.push((g.s0 + g.s1) / 2);
  for (const t of tr.tabletops) crowd.push(t.s0 + t.up + t.top);
  crowd.sort((x, y) => x - y);
  return { splits, trap, crowd };
}
