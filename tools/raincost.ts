// The cost of rain: one AI rider on a seed in dry, damp and wet of several strengths. Run: npx tsx tools/raincost.ts [seed...]
import { Track } from '../src/track/track';
import { BikeSim } from '../src/physics/bike';
import { AiController, aiSetup, makeAiProfiles } from '../src/ai/ai';
import type { Condition } from '../src/track/conditions';

const seeds = process.argv.slice(2).map(Number);
if (!seeds.length) seeds.push(4242, 12345, 5, 99);
function ride(seed: number, c: Condition, rain: number): number {
  const tr = new Track(seed, c);
  tr.rain = rain;
  const p = makeAiProfiles(seed, 4)[1];
  const sim = new BikeSim(tr, 'race');
  sim.setup = aiSetup(p, tr);
  sim.lane = 0;
  sim.placeAt(tr.startS, 0, 0);
  const ai = new AiController(tr, sim, p);
  ai.selfId = 'r';
  ai.others = [];
  let t = 0;
  let finish = -1;
  while (t < 480 && finish < 0) {
    sim.step(ai.update(1 / 120), 1 / 120, false);
    t += 1 / 120;
    for (const e of sim.events) if (e.type === 'finish') finish = t + sim.penalty;
    sim.events.length = 0;
  }
  return finish;
}
console.log('seed   dry     damp    wet0.4  wet0.6  wet0.8  wet1.0   (seconds over dry)');
for (const s of seeds) {
  const d = ride(s, 'dry', 1);
  const row = [ride(s, 'damp', 1), ...[0.4, 0.6, 0.8, 1].map((r) => ride(s, 'wet', r))];
  console.log(`${String(s).padEnd(6)} ${d.toFixed(1)}  ${row.map((x) => `${(x - d >= 0 ? '+' : '') + (x - d).toFixed(1)}`.padStart(7)).join(' ')}`);
}
