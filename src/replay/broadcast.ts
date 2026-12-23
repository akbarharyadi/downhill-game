import type { Track } from '../track/track';
import { TRACK_STEP } from '../track/track';
import { Rng } from '../util/rng';

/** A trackside camera: where it stands, the stretch of track (s) it covers, and how it frames the rider. */
export interface CamSpot {
  x: number;
  y: number;
  z: number;
  /** The camera films the rider between s0 and s1 (track metres). */
  s0: number;
  s1: number;
  /** Where along the track the camera stands (s), and why (for the debug view). */
  s: number;
  kind: 'jump' | 'rocks' | 'turn' | 'split' | 'track';
  /** Height of the frame at the rider (m): smaller is a tighter shot (the camera zooms). */
  frame: number;
}

/** What the replay shows for a stretch: a trackside camera, or a cut to the chase or the rider's own camera. */
export interface Shot {
  kind: 'spot' | 'chase' | 'helmet';
  spot?: CamSpot;
  /** Track position where this shot ends. */
  until: number;
}

/**
 * Trackside cameras like a TV broadcast of a downhill race: one at each jump (from the side, looking at the landing),
 * at each rock garden and tight turn (on the outside), at the splits, and one about every 80 m between them. The places
 * come from the track only, so every replay of a seed uses the same cameras.
 */
export function planCameras(track: Track, blocked?: (x: number, z: number, r: number) => boolean): CamSpot[] {
  const tr = track;
  const rng = new Rng(tr.seed ^ 0xca3e7a);
  const want: { s: number; kind: CamSpot['kind'] }[] = [];
  for (const k of tr.kickers) want.push({ s: k.s0 + 6, kind: 'jump' });
  for (const t of tr.tabletops) want.push({ s: t.s0 + 6, kind: 'jump' });
  for (const g of tr.rockGardens) want.push({ s: (g.s0 + g.s1) / 2, kind: 'rocks' });
  for (const c of tr.checkpoints) want.push({ s: c, kind: 'split' });
  // Tight turns: high curvature.
  for (let s = tr.startS + 40; s < tr.finishS - 20; s += 6) {
    if (Math.abs(tr.curvatureAt(s)) > 0.06 && !want.some((w) => Math.abs(w.s - s) < 35)) want.push({ s, kind: 'turn' });
  }
  want.sort((a, b) => a.s - b.s);
  // Fill the gaps: a camera every 80 m or so.
  const all: { s: number; kind: CamSpot['kind'] }[] = [];
  let last = tr.startS;
  for (const w of [...want, { s: tr.finishS, kind: 'split' as const }]) {
    while (w.s - last > 110) {
      last += 70 + rng.next() * 25;
      all.push({ s: last, kind: 'track' });
    }
    if (w.s - last > 25 || all.length === 0) {
      all.push(w);
      last = w.s;
    }
  }
  // Where the rider can be at s: the worn line, or in a fork the centre of each lane (the rider takes either).
  const lanes = (s: number): number[] => {
    const f = tr.forkAt(s);
    if (f && tr.forkW(f, s) > 0.05) return [tr.laneD(f, 'A', s), tr.laneD(f, 'B', s)];
    return [tr.lineAt(s)];
  };
  // True when the ground (the divider bank, a drop edge, a rise) hides the rider's head from the lens.
  const hidden = (x: number, y: number, z: number, t: { x: number; z: number }, ty: number) => {
    const len = Math.hypot(t.x - x, t.z - z);
    const n = Math.floor(len / 1.5);
    for (let k = 1; k < n; k++) {
      const u = k / n;
      if (len * (1 - u) < 2) break;
      const h = tr.surface(x + (t.x - x) * u, z + (t.z - z) * u, 0, false, false).h;
      if (h > y + (ty - y) * u - 0.25) return true;
    }
    return false;
  };
  // Clear view: no trunk or ground on the line from the lens to the trail where the rider comes from and where it
  // passes, on each lane of a fork.
  const clear = (x: number, z: number, sc: number, eye: number) => {
    if (blocked && blocked(x, z, 0.5)) return false;
    for (const ds of [-16, -8, 0]) {
      const s2 = Math.max(tr.startS, sc + ds);
      for (const d of lanes(s2)) {
        const t = tr.pointXZ(s2, d);
        if (blocked) {
          const len = Math.hypot(t.x - x, t.z - z);
          const n = Math.floor(len / 0.7);
          for (let k = 1; k < n - 1; k++) {
            const u = k / n;
            if (blocked(x + (t.x - x) * u, z + (t.z - z) * u, 0.2)) return false;
          }
        }
        if (hidden(x, eye, z, t, tr.surface(t.x, t.z, 0, false, false).h + 1.1)) return false;
      }
    }
    return true;
  };
  const spots: CamSpot[] = [];
  for (let i = 0; i < all.length; i++) {
    const w = all[i];
    const s = Math.min(tr.finishS - 2, Math.max(tr.startS + 4, w.s));
    // The widest the corridor gets between the feature and the camera (the lanes of a fork are inside it).
    let hw = tr.halfWidthAt(s);
    for (let q = 0; q <= 14; q += 2) hw = Math.max(hw, tr.halfWidthAt(Math.min(tr.finishS, s + q)));
    // Stand on the outside of a turn (the rider comes toward the camera), else on a random side.
    const curv = tr.curvatureAt(s);
    const side = Math.abs(curv) > 0.02 ? (curv > 0 ? -1 : 1) : rng.next() < 0.5 ? -1 : 1;
    const h = w.kind === 'jump' ? 1.2 + rng.next() * 0.6 : 1.5 + rng.next() * 1.6;
    // Candidates: the outside first, near then further out, a little ahead of the feature (the rider comes toward the
    // lens and passes it); the first one with a clear view wins, else the first one, raised.
    const cands: { x: number; z: number; sc: number; up: number }[] = [];
    for (const sd of [side, -side])
      for (const extra of [0, 1.6, 3.4])
        for (const ah of w.kind === 'jump' ? [4, 8, 1] : [7, 11, 3]) {
          const off = hw + (w.kind === 'jump' ? 4.5 : 2.6) + extra;
          const sc = Math.min(tr.finishS, s + ah);
          const p = tr.pointXZ(sc, sd * off);
          cands.push({ x: p.x, z: p.z, sc, up: 0 });
        }
    const ground = (c: { x: number; z: number; sc: number }) => tr.surface(c.x, c.z, c.sc / TRACK_STEP, false).h;
    // Not on a bridge deck or its ramps.
    const onBridge = (c: { x: number; z: number; sc: number }) =>
      tr.bridges.some((b) => {
        if (c.sc < b.s0 - 4 || c.sc > b.s1 + 4) return false;
        const q = tr.pointXZ(c.sc, b.d);
        return Math.hypot(q.x - c.x, q.z - c.z) < b.width / 2 + 2.5;
      });
    const pick = cands.find((c) => !onBridge(c) && clear(c.x, c.z, c.sc, ground(c) + h)) ?? { ...(cands.find((c) => !onBridge(c)) ?? cands[0]), up: 2.5 };
    const g = ground(pick);
    spots.push({ x: pick.x, y: g + h + pick.up, z: pick.z, s: pick.sc, s0: 0, s1: 0, kind: w.kind, frame: w.kind === 'jump' ? 4.5 : 3.2 });
  }
  // Coverage: from halfway after the previous camera to a few metres past this one.
  for (let i = 0; i < spots.length; i++) {
    const prev = spots[i - 1]?.s ?? tr.startS - 20;
    // At most 32 m before the camera: further away the rider is too small even at the longest lens.
    spots[i].s0 = Math.max((prev + spots[i].s) / 2 - 6, spots[i].s - 32);
    spots[i].s1 = spots[i].s + 10;
  }
  return spots;
}

/**
 * The director: which shot to show for the rider at track position s. Like a TV edit it mostly cuts between the
 * trackside cameras, and every few cuts follows the rider for a while (chase camera) or shows the rider's helmet camera.
 * A shot lasts at least `minShot` seconds.
 */
export class Director {
  private shot: Shot | null = null;
  private shotTime = 0;
  private cuts = 0;
  constructor(
    private spots: CamSpot[],
    private minShot = 2.2,
  ) {}

  reset() {
    this.shot = null;
    this.shotTime = 0;
    this.cuts = 0;
  }

  /** The shot for the rider at s (track metres) after dt seconds. */
  update(s: number, dt: number, crashing: boolean): Shot {
    this.shotTime += dt;
    const cur = this.shot;
    // Stay on a crash (no cut in the middle of it).
    if (cur && (crashing || this.shotTime < this.minShot) && s < cur.until + 25) return cur;
    if (cur && s < cur.until && !(cur.kind === 'spot' && cur.spot && s > cur.spot.s1)) return cur;
    this.shotTime = 0;
    this.cuts++;
    const spot = this.spots.find((p) => s >= p.s0 && s < p.s1);
    // Between the cameras' stretches: follow the rider up to the next one.
    const next = this.spots.find((p) => p.s0 > s);
    // Every fifth cut follows the rider (chase), every seventh shows the helmet camera, for 30 to 45 m.
    if (this.cuts % 7 === 0) this.shot = { kind: 'helmet', until: s + 45 };
    else if (this.cuts % 5 === 0 || !spot) this.shot = { kind: 'chase', until: spot ? s + 35 : Math.min(s + 35, next?.s0 ?? s + 35) };
    else this.shot = { kind: 'spot', spot, until: spot.s1 };
    return this.shot;
  }
}
