// Print the section plan of seeds. Run: npx tsx tools/trackinfo.ts [seed...]
import { Track } from '../src/track/track';
const seeds = process.argv.slice(2).map(Number);
if (!seeds.length) seeds.push(12345, 777, 4242, 1, 2, 3, 4, 5, 6, 7);
for (const seed of seeds) {
  const t0 = performance.now();
  const tr = new Track(seed);
  const ms = performance.now() - t0;
  let maxK = 0;
  for (let i = 0; i < tr.n; i++) maxK = Math.max(maxK, Math.abs(tr.curvature[i]));
  console.log(`seed ${seed}: ${tr.length} m, drop ${tr.drop.toFixed(0)} m, ${tr.condition}, ${ms.toFixed(0)} ms, maxK ${maxK.toFixed(3)}, kickers ${tr.kickers.length} tables ${tr.tabletops.length} rollers ${tr.rollers.length} gardens ${tr.rockGardens.length} roots ${tr.roots.length} stones ${tr.stones.length} trees ${tr.obstacles.length}`);
  console.log('  ' + tr.sections.map((s) => `${s.kind}(${s.s0.toFixed(0)}-${s.s1.toFixed(0)} g${s.grad.toFixed(2)}${s.fork >= 0 ? ' F' : ''}) "${s.name}"`).join('\n  '));
}
