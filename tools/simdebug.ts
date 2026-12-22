// Where do long airs and crashes happen? Run: npx tsx tools/simdebug.ts <seed>
import { Track } from '../src/track/track';
import { BikeSim } from '../src/physics/bike';
import { AiController, makeAiProfiles } from '../src/ai/ai';
const seed = Number(process.argv[2] ?? 12345);
const tr = new Track(seed);
console.log('kickers', tr.kickers.map((k) => `${k.s0.toFixed(0)}(h${k.height.toFixed(1)} d${k.d.toFixed(1)})`).join(' '));
console.log('tables', tr.tabletops.map((t) => `${t.s0.toFixed(0)}(h${t.height.toFixed(1)})`).join(' '));
console.log('rollers', tr.rollers.map((r) => r.s0.toFixed(0)).join(' '));
const sim = new BikeSim(tr);
sim.placeAt(tr.startS, 0, 0);
const ai = new AiController(tr, sim, makeAiProfiles(seed, 1)[0]);
let takeoffS = 0, takeoffV = 0, takeoffVy = 0;
for (let t = 0; t < 300 && !sim.finished; t += 1 / 120) {
  sim.step(ai.update(1 / 120), 1 / 120, false);
  for (const e of sim.events) {
    if (e.type === 'takeoff') { takeoffS = sim.s; takeoffV = sim.speed; takeoffVy = sim.vel.y; }
    if (e.type === 'land' && sim.airTime > 1.2) console.log(`air ${sim.airTime.toFixed(2)}s from s=${takeoffS.toFixed(0)} v=${(takeoffV*3.6).toFixed(0)} vy=${takeoffVy.toFixed(1)} land s=${sim.s.toFixed(0)} impact=${e.impact.toFixed(1)}`);
    if (e.type === 'crash') console.log(`crash ${e.reason} at s=${sim.s.toFixed(0)} t=${t.toFixed(1)}`);
  }
  sim.events.length = 0;
  if (sim.speed > 33) console.log(`fast ${(sim.speed*3.6).toFixed(0)} at s=${sim.s.toFixed(0)} grounded=${sim.grounded} boost=${sim.boosting}`);
}
console.log('done', sim.finished, sim.s.toFixed(0));
