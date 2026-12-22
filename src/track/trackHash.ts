import type { Track } from './track';

/**
 * A hash of everything a peer's physics and course depend on: the sections, the features, the forks, the sampled
 * surface (heights in millimetres on a grid of track coordinates), the line positions and the obstacles. Two machines
 * that build the same track for a seed get the same hash. Values are rounded before they are hashed, so the hash
 * is about the shape, not the last bit of a float.
 */
export function trackHash(tr: Track): string {
  let h = 0x811c9dc5 >>> 0;
  const add = (v: number) => {
    // FNV-1a over the 32-bit integer.
    let x = v | 0;
    for (let k = 0; k < 4; k++) {
      h ^= x & 0xff;
      h = Math.imul(h, 16777619) >>> 0;
      x >>>= 8;
    }
  };
  const mm = (v: number) => add(Math.round(v * 1000));
  const str = (s: string) => {
    for (let i = 0; i < s.length; i++) add(s.charCodeAt(i));
  };
  add(tr.seed);
  add(tr.length);
  for (const s of tr.sections) {
    str(s.kind);
    str(s.name);
    mm(s.s0);
    mm(s.s1);
    add(s.fork);
  }
  for (const f of tr.forks) {
    str(f.kind);
    for (const v of [f.s0, f.s1, f.ramp, f.aSide, f.sep, f.lane, f.featS, f.aDrop, f.chuteLen, f.bRise, f.bWiggle, f.bSwings, f.roadS, f.roadW]) mm(v);
  }
  for (const k of tr.kickers) for (const v of [k.s0, k.len, k.height, k.d, k.width, k.back, k.fork, k.gap]) mm(v);
  for (const t of tr.tabletops) for (const v of [t.s0, t.up, t.top, t.down, t.height]) mm(v);
  for (const r of tr.rollers) for (const v of [r.s0, r.s1]) mm(v);
  for (const g of tr.rockGardens) for (const v of [g.s0, g.s1]) mm(v);
  for (const b of tr.bridges) for (const v of [b.s0, b.s1, b.d, b.width, b.deck]) mm(v);
  for (const d of tr.dips) for (const v of [d.s0, d.s1, d.s2, d.s3, d.depth]) mm(v);
  for (const c of tr.checkpoints) mm(c);
  add(tr.roots.length);
  add(tr.stones.length);
  add(tr.obstacles.length);
  for (const r of tr.roots) for (const v of [r.s, r.d, r.a, r.r, r.len]) mm(v);
  for (const st of tr.stones) for (const v of [st.s, st.d, st.r, st.h]) mm(v);
  for (const o of tr.obstacles) for (const v of [o.x, o.z, o.r]) mm(v);
  // The sampled surface: centre line, heights across the bench and the lanes, every 1.7 m.
  for (let s = 0; s < tr.length; s += 1.7) {
    const p = tr.pointXZ(s, 0);
    mm(p.x);
    mm(p.z);
    const hw = tr.halfWidthAt(s);
    for (const f of [-1, -0.5, 0, 0.5, 1]) mm(tr.heightSD(s, f * hw));
    mm(tr.bankAt(s) * 1000);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}
