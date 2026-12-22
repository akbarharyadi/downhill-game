// Headless balance check: AI riders on several seeds, with rider contact.
// Run: npx tsx tools/simcheck.ts [seed...] [--nocontact]
import { Track } from '../src/track/track';
import { BikeSim, emptyPose } from '../src/physics/bike';
import { AiController, makeAiProfiles, type Neighbour } from '../src/ai/ai';
import { ContactSystem, type ContactRider } from '../src/physics/contact';
import { startSlot } from '../src/physics/grid';

const args = process.argv.slice(2);
const noContact = args.includes('--nocontact');
const seeds = args.filter((a) => !a.startsWith('--')).map(Number);
if (!seeds.length) seeds.push(12345, 777, 4242);
let allFinished = 0;
let allRiders = 0;
for (const seed of seeds) {
  const t0 = performance.now();
  const tr = new Track(seed);
  const build = performance.now() - t0;
  const profiles = makeAiProfiles(seed, 4);
  const contact = new ContactSystem();
  const riders = profiles.map((p, i) => {
    const sim = new BikeSim(tr);
    const slot = startSlot(tr, i);
    sim.lane = slot.d;
    sim.placeAt(slot.s, slot.d, 0);
    const ai = new AiController(tr, sim, p);
    ai.selfId = `ai-${i}`;
    const cr: ContactRider = { id: `ai-${i}`, name: `AI ${i}`, sim, pose: emptyPose(), vx: 0, vz: 0, active: true };
    return { sim, ai, cr, crashes: 0, takenDown: 0, takedowns: 0, resets: 0, air: 0, maxAir: 0, maxV: 0, tricks: 0, finish: -1, reasons: {} as Record<string, number> };
  });
  const startDepth = contact.deepest(riders.map((r) => r.cr)).depth;
  const neighbours: Neighbour[] = riders.map((r) => ({ id: r.cr.id, s: 0, d: 0, x: 0, z: 0, speed: 0, active: true }));
  for (const r of riders) r.ai.others = neighbours;
  const dt = 1 / 120;
  let t = 0;
  let maxAfter = 0;
  let steps = 0;
  while (t < 400 && riders.some((r) => r.finish < 0)) {
    riders.forEach((r, i) => {
      const n = neighbours[i];
      n.s = r.sim.s;
      n.d = r.sim.d;
      n.x = r.sim.pos.x;
      n.z = r.sim.pos.z;
      n.speed = r.sim.speed;
      n.active = !r.sim.crashed && r.sim.ghostTimer <= 0 && !r.sim.finished;
    });
    for (const r of riders) {
      if (r.finish >= 0) continue;
      r.sim.step(r.ai.update(dt), dt, false);
    }
    if (!noContact) {
      contact.step(riders.map((r) => r.cr), dt);
      for (const e of contact.events) {
        if (e.type === 'takedown') {
          const v = riders.find((r) => r.cr === e.victim)!;
          const a = riders.find((r) => r.cr === e.attacker)!;
          v.takenDown++;
          a.takedowns++;
        }
        if (e.type === 'bump') {
          for (const [me, other] of [[e.a, e.b], [e.b, e.a]] as const) riders.find((r) => r.cr === me)!.ai.provoke(other.id);
        }
      }
      contact.events.length = 0;
      // After the contact pass no two active riders may overlap.
      if (++steps % 12 === 0) maxAfter = Math.max(maxAfter, contact.deepest(riders.map((r) => r.cr)).depth);
    }
    for (const r of riders) {
      r.maxV = Math.max(r.maxV, r.sim.speed);
      for (const e of r.sim.events) {
        if (e.type === 'crash') { r.crashes++; r.reasons[e.reason.replace(/ by .*| into .*| with .*/, '')] = (r.reasons[e.reason.replace(/ by .*| into .*| with .*/, '')] ?? 0) + 1; }
        if (e.type === 'respawn' && e.reason === 'offtrack') r.resets++;
        if (e.type === 'land') { r.maxAir = Math.max(r.maxAir, r.sim.airTime); if (r.sim.airTime > 0.5) r.air++; if (e.trick) r.tricks++; }
        if (e.type === 'finish') r.finish = t;
      }
      r.sim.events.length = 0;
    }
    t += dt;
  }
  const fin = riders.filter((r) => r.finish >= 0).length;
  allFinished += fin;
  allRiders += riders.length;
  const cs = contact.stats;
  console.log(`seed ${seed}: build ${build.toFixed(0)} ms, kickers ${tr.kickers.length}, tables ${tr.tabletops.length}, rollers ${tr.rollers.length}, trees+rocks ${tr.obstacles.length}`);
  console.log(`  contact: start overlap ${startDepth.toFixed(3)} m, contact steps ${cs.contacts}, bumps ${cs.bumps}, takedowns ${cs.takedowns}, shoves ${cs.shoves} (${cs.shoveHits} in reach), deepest overlap before push ${cs.maxDepth.toFixed(3)} m, after push ${maxAfter.toFixed(3)} m, finished ${fin}/${riders.length}`);
  for (const r of riders)
    console.log(`  finish ${r.finish.toFixed(1)}s avg ${(tr.finishS / r.finish * 3.6).toFixed(0)} km/h max ${(r.maxV * 3.6).toFixed(0)} km/h crashes ${r.crashes} ${JSON.stringify(r.reasons)} takedowns ${r.takedowns} takenDown ${r.takenDown} resets ${r.resets} airs ${r.air} maxAir ${r.maxAir.toFixed(2)}s tricks ${r.tricks} aggr ${(r.ai.profile.aggression ?? 0).toFixed(2)} s=${r.sim.s.toFixed(0)}`);
}
console.log(`finished ${allFinished}/${allRiders}`);
