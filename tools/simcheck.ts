// Headless balance check: AI riders on several seeds. Run: npx tsx tools/simcheck.ts [seed...]
import { Track } from '../src/track/track';
import { BikeSim } from '../src/physics/bike';
import { AiController, makeAiProfiles } from '../src/ai/ai';

const seeds = process.argv.slice(2).map(Number);
if (!seeds.length) seeds.push(12345, 777, 4242);
for (const seed of seeds) {
  const t0 = performance.now();
  const tr = new Track(seed);
  const build = performance.now() - t0;
  const profiles = makeAiProfiles(seed, 4);
  const riders = profiles.map((p, i) => {
    const sim = new BikeSim(tr);
    sim.placeAt(tr.startS, [-3, -1, 1, 3][i], 0);
    return { sim, ai: new AiController(tr, sim, p), crashes: 0, resets: 0, air: 0, maxAir: 0, maxV: 0, tricks: 0, finish: -1, reasons: {} as Record<string, number> };
  });
  const dt = 1 / 120;
  let t = 0;
  while (t < 400 && riders.some((r) => r.finish < 0)) {
    for (const r of riders) {
      if (r.finish >= 0) continue;
      r.sim.step(r.ai.update(dt), dt, false);
      r.maxV = Math.max(r.maxV, r.sim.speed);
      for (const e of r.sim.events) {
        if (e.type === 'crash') { r.crashes++; r.reasons[e.reason] = (r.reasons[e.reason] ?? 0) + 1; }
        if (e.type === 'respawn' && e.reason === 'offtrack') r.resets++;
        if (e.type === 'land') { r.maxAir = Math.max(r.maxAir, r.sim.airTime); if (r.sim.airTime > 0.5) r.air++; if (e.trick) r.tricks++; }
        if (e.type === 'finish') r.finish = t;
      }
      r.sim.events.length = 0;
    }
    t += dt;
  }
  console.log(`seed ${seed}: build ${build.toFixed(0)} ms, kickers ${tr.kickers.length}, tables ${tr.tabletops.length}, rollers ${tr.rollers.length}, trees+rocks ${tr.obstacles.length}`);
  for (const r of riders)
    console.log(`  finish ${r.finish.toFixed(1)}s avg ${(tr.finishS / r.finish * 3.6).toFixed(0)} km/h max ${(r.maxV * 3.6).toFixed(0)} km/h crashes ${r.crashes} ${JSON.stringify(r.reasons)} resets ${r.resets} airs ${r.air} maxAir ${r.maxAir.toFixed(2)}s tricks ${r.tricks} s=${r.sim.s.toFixed(0)}`);
}
