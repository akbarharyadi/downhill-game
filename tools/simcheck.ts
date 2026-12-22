// Headless balance check: AI riders on several seeds.
// Race mode (the default game mode): a timed run each, the others are ghosts (no contact).
// Head-to-head: the mass start with rider contact, shoves, boost and tricks.
// Run: npx tsx tools/simcheck.ts [seed...] [--race | --h2h] [--nocontact]
import { Track } from '../src/track/track';
import { BikeSim, emptyPose } from '../src/physics/bike';
import { AiController, makeAiProfiles, type Neighbour } from '../src/ai/ai';
import { ContactSystem, type ContactRider } from '../src/physics/contact';
import { startSlot } from '../src/physics/grid';
import type { GameMode } from '../src/physics/tuning';

const args = process.argv.slice(2);
const noContact = args.includes('--nocontact');
const modes: GameMode[] = args.includes('--race') ? ['race'] : args.includes('--h2h') ? ['h2h'] : ['race', 'h2h'];
const seeds = args.filter((a) => !a.startsWith('--')).map(Number);
if (!seeds.length) seeds.push(12345, 777, 4242);

const kmh = (v: number) => (v * 3.6).toFixed(0);

for (const mode of modes) {
  console.log(`\n=== ${mode === 'race' ? 'Race' : 'Head-to-head'}${mode === 'h2h' && noContact ? ' (no contact)' : ''} ===`);
  let allFinished = 0;
  let allRiders = 0;
  const avgs: number[] = [];
  const tops: number[] = [];
  const crashTypes: Record<string, number> = {};
  let dabs = 0;
  let cased = 0;
  let flat = 0;
  let resets = 0;
  const t0all = performance.now();
  for (const seed of seeds) {
    const t0 = performance.now();
    const tr = new Track(seed);
    const build = performance.now() - t0;
    const profiles = makeAiProfiles(seed, 4);
    const contact = new ContactSystem();
    const riders = profiles.map((p, i) => {
      const sim = new BikeSim(tr, mode);
      // Race: every rider leaves the start hut on the line; Head-to-head: the start grid.
      const slot = mode === 'race' ? { s: tr.startS, d: 0 } : startSlot(tr, i);
      sim.lane = slot.d;
      sim.placeAt(slot.s, slot.d, 0);
      const ai = new AiController(tr, sim, p);
      ai.selfId = `ai-${i}`;
      const cr: ContactRider = { id: `ai-${i}`, name: `AI ${i}`, sim, pose: emptyPose(), vx: 0, vz: 0, active: true };
      return { sim, ai, cr, crashes: 0, takenDown: 0, takedowns: 0, air: 0, maxAir: 0, maxV: 0, tricks: 0, styles: 0, finish: -1, distAt: 0, reasons: {} as Record<string, number>, dist: 0, lastS: tr.startS };
    });
    const startDepth = mode === 'h2h' ? contact.deepest(riders.map((r) => r.cr)).depth : 0;
    const neighbours: Neighbour[] = riders.map((r) => ({ id: r.cr.id, s: 0, d: 0, x: 0, z: 0, speed: 0, active: true }));
    for (const r of riders) r.ai.others = mode === 'h2h' ? neighbours : [];
    const dt = 1 / 120;
    let t = 0;
    let maxAfter = 0;
    let steps = 0;
    while (t < 600 && riders.some((r) => r.finish < 0)) {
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
      if (mode === 'h2h' && !noContact) {
        contact.step(riders.map((r) => r.cr), dt);
        for (const e of contact.events) {
          if (e.type === 'takedown') {
            riders.find((r) => r.cr === e.victim)!.takenDown++;
            riders.find((r) => r.cr === e.attacker)!.takedowns++;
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
        if (r.finish < 0) {
          r.maxV = Math.max(r.maxV, r.sim.speed);
          // Distance ridden along the course (forward progress only).
          if (r.sim.s > r.lastS) r.dist += r.sim.s - r.lastS;
          r.lastS = Math.max(r.lastS, r.sim.s);
        }
        for (const e of r.sim.events) {
          if (e.type === 'crash') {
            r.crashes++;
            const why = e.reason.replace(/ by .*| into .*| with .*/, '');
            r.reasons[why] = (r.reasons[why] ?? 0) + 1;
            crashTypes[why] = (crashTypes[why] ?? 0) + 1;
          }
          if (e.type === 'land') {
            r.maxAir = Math.max(r.maxAir, r.sim.airTime);
            if (r.sim.airTime > 0.5) r.air++;
            if (e.trick) r.tricks++;
          }
          if (e.type === 'style') r.styles++;
          if (e.type === 'finish') r.finish = t + r.sim.penalty;
        }
        r.sim.events.length = 0;
      }
      t += dt;
    }
    const fin = riders.filter((r) => r.finish >= 0).length;
    allFinished += fin;
    allRiders += riders.length;
    const course = tr.finishS - tr.startS;
    console.log(`seed ${seed}: build ${build.toFixed(0)} ms, course ${course.toFixed(0)} m, kickers ${tr.kickers.length}, tables ${tr.tabletops.length}, rollers ${tr.rollers.length}, finished ${fin}/${riders.length}, sim ${((performance.now() - t0) / 1000).toFixed(1)} s`);
    if (mode === 'h2h' && !noContact) {
      const cs = contact.stats;
      console.log(`  contact: start overlap ${startDepth.toFixed(3)} m, contact steps ${cs.contacts}, bumps ${cs.bumps}, takedowns ${cs.takedowns}, shoves ${cs.shoves} (${cs.shoveHits} in reach), deepest overlap before push ${cs.maxDepth.toFixed(3)} m, after push ${maxAfter.toFixed(3)} m`);
    }
    for (const r of riders) {
      const st = r.sim.stats;
      const time = r.finish >= 0 ? r.finish : NaN;
      const avg = course / time;
      if (r.finish >= 0) avgs.push(avg);
      tops.push(r.maxV);
      dabs += st.dabs;
      cased += st.cased;
      flat += st.flat;
      resets += st.resets;
      const pl = r.ai.stats;
      console.log(
        `  ${r.cr.id} skill ${r.ai.profile.skill.toFixed(2)}: finish ${r.finish >= 0 ? r.finish.toFixed(1) + 's' : 'DNF'} avg ${kmh(avg)} km/h top ${kmh(r.maxV)} km/h ` +
          `crashes ${r.crashes} ${JSON.stringify(r.reasons)} dabs ${st.dabs} cased ${st.cased} flat ${st.flat} stagger ${st.staggers} slides ${st.slides} resets ${st.resets} penalty ${r.sim.penalty}s ` +
          `airs ${r.air} maxAir ${r.maxAir.toFixed(2)}s scrubs ${st.scrubs} ${mode === 'race' ? `styles ${r.styles}` : `tricks ${r.tricks} takedowns ${r.takedowns} takenDown ${r.takenDown}`} ` +
          `plans pop ${pl.pop} roll ${pl.roll} scrub ${pl.scrub} brake ${pl.brake} s=${r.sim.s.toFixed(0)}`,
      );
    }
  }
  const mean = (a: number[]) => a.reduce((x, y) => x + y, 0) / Math.max(1, a.length);
  console.log(
    `${mode} summary: finished ${allFinished}/${allRiders}, average ${kmh(mean(avgs))} km/h (${kmh(Math.min(...avgs))}-${kmh(Math.max(...avgs))}), ` +
      `top ${kmh(mean(tops))} km/h (max ${kmh(Math.max(...tops))}), crashes ${JSON.stringify(crashTypes)}, dabs ${dabs}, cased ${cased}, flat ${flat}, resets ${resets}, ` +
      `${((performance.now() - t0all) / 1000).toFixed(1)} s`,
  );
}
