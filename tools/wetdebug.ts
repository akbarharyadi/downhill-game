// Scratch: where do AI riders wash out in the wet? npx tsx tools/wetdebug.ts [setup]
import { Track } from '../src/track/track';
import { BikeSim } from '../src/physics/bike';
import { AiController, makeAiProfiles } from '../src/ai/ai';
import { parseSetupCode, DEFAULT_SETUP } from '../src/physics/setup';
const su = parseSetupCode(process.argv[2] ?? '') ?? DEFAULT_SETUP;
const byKind: Record<string, number> = {};
for (const seed of [12345, 777, 4242, 1, 2, 3]) {
  const tr = new Track(seed, 'wet');
  for (const p of makeAiProfiles(seed, 4)) {
    const sim = new BikeSim(tr, 'race');
    sim.setup = su;
    sim.placeAt(tr.startS, 0, 0);
    const ai = new AiController(tr, sim, p);
    let t = 0;
    let lastInp = { steer: 0, brake: 0 };
    while (t < 500 && !sim.finished) {
      const inp = ai.update(1 / 120);
      const pre = { s: sim.s, d: sim.d, v: sim.speed, surf: sim.surface, steer: inp.steer, brake: inp.brake };
      sim.step(inp, 1 / 120, false);
      for (const e of sim.events) if (e.type === 'crash') {
        const k = `${e.reason}|${tr.sectionAt(pre.s).kind}|${pre.surf}`;
        byKind[k] = (byKind[k] ?? 0) + 1;
        console.log(`seed ${seed} skill ${p.skill.toFixed(2)} ${e.reason} s=${pre.s.toFixed(0)} ${tr.sectionAt(pre.s).kind} surf=${pre.surf} v=${pre.v.toFixed(1)} steer=${pre.steer.toFixed(2)} brake=${pre.brake.toFixed(2)} k=${tr.curvatureAt(pre.s).toFixed(4)} bank=${tr.bankAt(pre.s).toFixed(2)} grip=${tr.gripAt(pre.s, pre.d).toFixed(2)} plan=${tr.plannedGrip(pre.s).toFixed(2)}`);
      }
      sim.events.length = 0;
      lastInp = inp;
      t += 1 / 120;
    }
    void lastInp;
  }
}
console.log(byKind);
