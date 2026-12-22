import { Rng } from '../../util/rng';
import type { Kicker, Tabletop } from '../track';
import type { Bridge, Dip, Fork, Section } from './types';

/** Where the feature placement writes (the Track's arrays) and what it may read. */
export interface FeatureSink {
  kickers: Kicker[];
  tabletops: Tabletop[];
  rollers: { s0: number; s1: number }[];
  rockGardens: { s0: number; s1: number }[];
  forks: Fork[];
  bridges: Bridge[];
  dips: Dip[];
  compressions: { s0: number; s1: number }[];
  /** Smoothed curvature of the centre line at s. */
  curvature(s: number): number;
}

/**
 * Places the features of every section: jumps, rollers, rock gardens, forks with their A-line feature, the bridge
 * and the road. One Rng stream of its own (the same seed gives the same features on every machine).
 */
export function placeFeatures(seed: number, sections: Section[], sink: FeatureSink) {
  const rng = new Rng((seed ^ 0xfea7c0de) >>> 0);
  sections.forEach((sec, idx) => {
    switch (sec.kind) {
      case 'fastOpen':
        jumpLine(rng, sec, sink, true);
        break;
      case 'bermSeries':
        // A small table between two berms now and then.
        if (rng.chance(0.4)) jumpLine(rng, sec, sink, false, 1);
        break;
      case 'woodsTech': {
        // One short rock garden in the woods.
        const len = rng.range(12, 20);
        const s = rng.range(sec.s0 + 30, Math.max(sec.s0 + 31, sec.s1 - 30 - len));
        sink.rockGardens.push({ s0: s, s1: s + len });
        break;
      }
      case 'rockGarden':
        sink.rockGardens.push({ s0: sec.s0 + 8, s1: sec.s1 - 8 });
        break;
      case 'compression': {
        const mid = (sec.s0 + sec.s1) / 2 + rng.range(-8, 8);
        sink.compressions.push({ s0: mid - 34, s1: mid + 24 });
        break;
      }
      case 'woodFeature':
        bridge(rng, sec, sink);
        break;
      case 'finishJump': {
        // The finish jump: a big table 50 m into the section, the finish line 140 m in.
        const t: Tabletop = { s0: sec.s0 + 42, up: 10, top: rng.range(7, 9), down: 13, height: rng.range(2.1, 2.5) };
        sink.tabletops.push(t);
        break;
      }
      case 'chute':
      case 'drop':
      case 'roadGap':
        fork(rng, sec, idx, sink);
        break;
      default:
        break;
    }
  });
}

/** Jumps and rollers on the straight parts of a section (doubles, tables, kickers). */
function jumpLine(rng: Rng, sec: Section, sink: FeatureSink, rollers: boolean, max = 4) {
  let s = sec.s0 + 25;
  let rollerDone = !rollers;
  let count = 0;
  while (s < sec.s1 - 45 && count < max) {
    let maxK = 0;
    for (let k = 0; k < 60; k += 2) maxK = Math.max(maxK, Math.abs(sink.curvature(s + k)));
    if (maxK > 0.016) {
      s += 12;
      continue;
    }
    const r = rng.next();
    if (!rollerDone && r < 0.3) {
      sink.rollers.push({ s0: s, s1: s + 72 });
      rollerDone = true;
      s += 72 + rng.range(30, 60);
    } else if (r < 0.62) {
      const t: Tabletop = { s0: s, up: 10, top: rng.range(6, 9), down: 13, height: rng.range(1.9, 2.6) };
      if (t.s0 + t.up + t.top + t.down > sec.s1 - 15) break;
      sink.tabletops.push(t);
      s += t.up + t.top + t.down + rng.range(45, 80);
    } else {
      const kind = rng.chance(0.35) ? 'wood' : 'dirt';
      sink.kickers.push({ s0: s, len: kind === 'wood' ? 6 : 7, height: rng.range(1.1, 1.5), d: 0, width: 0, kind, back: kind === 'wood' ? 0 : 2.6, fork: -1, gap: 0 });
      s += rng.range(70, 110);
    }
    count++;
  }
}

/** A wooden bridge over a gully with a ladder drop off its end. */
function bridge(rng: Rng, sec: Section, sink: FeatureSink) {
  const g0 = sec.s0 + 26 + rng.range(0, 8);
  const depth = rng.range(1.7, 2.0);
  const dip: Dip = { s0: g0, s1: g0 + 8, s2: g0 + 13, s3: g0 + 36, depth, kind: 'gully' };
  sink.dips.push(dip);
  // The deck ends where the gully is still about 0.9 m deep: a ladder drop of about 1.2 m.
  let end = dip.s2;
  while (end < dip.s3 && dipDepth(dip, end) > 0.9) end += 0.5;
  sink.bridges.push({ s0: g0 - 4, s1: end, d: 0, width: 1.8, deck: 0.3 });
}

/** Depth of a dip at s (>= 0). */
export function dipDepth(d: Dip, s: number): number {
  if (s <= d.s0 || s >= d.s3) return 0;
  const ss = (a: number, b: number, x: number) => {
    const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
  };
  if (s < d.s1) return d.depth * ss(d.s0, d.s1, s);
  if (s <= d.s2) return d.depth;
  return d.depth * (1 - ss(d.s2, d.s3, s));
}

/** An A/B fork in a chute, drop or road-gap section. */
function fork(rng: Rng, sec: Section, idx: number, sink: FeatureSink) {
  const kind = sec.kind === 'chute' ? 'chute' : sec.kind === 'drop' ? 'drop' : 'road';
  const s0 = sec.s0 + 8;
  const s1 = sec.s1 - 6;
  const ramp = 26;
  const f: Fork = {
    kind,
    s0,
    s1,
    ramp,
    aSide: rng.chance(0.5) ? -1 : 1,
    sep: 3.4,
    lane: 1.35,
    featS: 0,
    aDrop: 0,
    chuteLen: 0,
    bRise: 0,
    bWiggle: rng.range(1.5, 2.0),
    bSwings: 3,
    roadS: 0,
    roadW: 0,
    section: idx,
    kicker: -1,
  };
  const full0 = s0 + ramp;
  if (kind === 'drop') {
    f.featS = full0 + rng.range(8, 12);
    f.aDrop = rng.range(2.6, 3.1);
    f.bRise = rng.range(1.0, 1.4);
  } else if (kind === 'chute') {
    f.featS = full0 + rng.range(3, 6);
    f.chuteLen = rng.range(30, 38);
    f.aDrop = rng.range(4, 5);
    f.bRise = rng.range(1.2, 1.5);
  } else {
    // Road gap: a kicker on the A-line at the near edge of the road, a landing past its far edge.
    f.roadW = rng.range(4.5, 5.5);
    f.roadS = full0 + 22 + rng.range(0, 6);
    const bank = 2.4;
    const near = f.roadS - f.roadW / 2 - bank;
    const far = f.roadS + f.roadW / 2 + bank;
    sink.dips.push({ s0: near, s1: near + bank, s2: far - bank, s3: far, depth: rng.range(1.0, 1.2), kind: 'road' });
    f.featS = near;
    f.aDrop = rng.range(2.4, 2.8);
    // The road is level across both lines: the B-line has no rise here; it swings wider instead.
    f.bRise = 0;
    f.bWiggle = rng.range(1.7, 2.0);
    const height = rng.range(1.3, 1.45);
    const len = 5.5;
    f.kicker = sink.kickers.length;
    // The lateral centre is set by the Track once the lanes exist (the A-lane centre at the lip).
    sink.kickers.push({ s0: near - len, len, height, d: 0, width: 2 * f.lane, kind: 'dirt', back: 1.6, fork: sink.forks.length, gap: far - near + 1.5 });
  }
  sink.forks.push(f);
}
