// Scan gearing values: for each candidate, the mean time change (%) of short and tall against medium over many seeds,
// for the slowest third and the fastest third (by average speed). A good setting: short wins on the slow, pedally third
// and tall on the fast third, each by a small amount. Run: npx tsx tools/gearscan.ts [nSeeds]
import { GEAR_FX } from '../src/physics/setup';
import { run } from './gearsweep';

const n = Number(process.argv[2] ?? 30);
const seeds = Array.from({ length: n }, (_, i) => 100 + i * 37);
const mid = seeds.map((s) => run(s, 'mid'));
const order = seeds.map((_, i) => i).sort((a, b) => mid[a].kmh - mid[b].kmh);
const third = Math.floor(n / 3);
const slow = order.slice(0, third);
const fast = order.slice(-third);
const mean = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length;
const cands: [number, number, number, number][] = [
  [1.3, 0.97, 0.72, 1.03],
  [1.3, 0.97, 0.74, 1.05],
  [1.25, 0.97, 0.76, 1.05],
  [1.3, 0.97, 0.7, 1.06],
  [1.3, 0.96, 0.76, 1.06],
];
console.log(`seeds ${n}; slow third avg ${mean(slow.map((i) => mid[i].kmh)).toFixed(1)} km/h, fast third ${mean(fast.map((i) => mid[i].kmh)).toFixed(1)} km/h`);
console.log('short(F:T)  tall(F:T)    short slow/fast %    tall slow/fast %    wins short/mid/tall   max%');
for (const [sf, st, tf, tt] of cands) {
  GEAR_FX.short = { force: sf, top: st };
  GEAR_FX.tall = { force: tf, top: tt };
  const sh = seeds.map((s) => run(s, 'short'));
  const ta = seeds.map((s) => run(s, 'tall'));
  const d = (r: { time: number }[], idx: number[]) => mean(idx.map((i) => ((r[i].time - mid[i].time) / mid[i].time) * 100));
  const wins = [0, 0, 0];
  let mx = 0;
  seeds.forEach((_, i) => {
    const ps = ((sh[i].time - mid[i].time) / mid[i].time) * 100;
    const pt = ((ta[i].time - mid[i].time) / mid[i].time) * 100;
    mx = Math.max(mx, Math.abs(ps), Math.abs(pt));
    wins[Math.min(ps, pt) < -0.05 ? (ps < pt ? 0 : 2) : 1]++;
  });
  console.log(`${sf}:${st}   ${tf}:${tt}     ${d(sh, slow).toFixed(2)} / ${d(sh, fast).toFixed(2)}        ${d(ta, slow).toFixed(2)} / ${d(ta, fast).toFixed(2)}      ${wins.join('/')}   ${mx.toFixed(2)}`);
}
