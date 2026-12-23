// Headless balance check: AI riders on several seeds.
// Race mode (the default game mode): a timed run each, the others are ghosts (no contact).
// Head-to-head: the mass start with rider contact, shoves, boost and tricks.
// Run: npx tsx tools/simcheck.ts [seed...] [--race | --h2h] [--nocontact] [--dry | --damp | --wet] [--wear W] [--setup CODE | --aisetup] [--realism] [--ab] [--sections] [--runs N]
//   --dry / --damp / --wet: force the condition (default: each seed's own).
//   --wear W: track wear 0..1 (a weekend's mud ruts; it acts in the wet only).
//   --setup CODE: every AI rider uses this bike setup (4 letters, e.g. MLSS; see src/physics/setup.ts).
//   --aisetup: every AI rider picks its own setup for the condition (as in the game).
//   --realism: flat tyres and arm pump on.
//   --ab: the best AI profile rides every fork on the A-line and then on the B-line; prints the time saved by the A-line.
//   --sections: print the per-section times of every seed.
//   --runs N: ride each seed N times with different AI seeds (for the flat-tyre rate with --realism).
import { Track } from '../src/track/track';
import { BikeSim, emptyPose } from '../src/physics/bike';
import { AiController, makeAiProfiles, type Neighbour } from '../src/ai/ai';
import { ContactSystem, type ContactRider } from '../src/physics/contact';
import { startSlot } from '../src/physics/grid';
import type { GameMode } from '../src/physics/tuning';
import type { Condition } from '../src/track/conditions';
import type { Line } from '../src/track/sections/types';
import { DEFAULT_SETUP, parseSetupCode, setupCode, type BikeSetup } from '../src/physics/setup';
import { aiSetup } from '../src/ai/ai';

const args = process.argv.slice(2);
const noContact = args.includes('--nocontact');
const modes: GameMode[] = args.includes('--race') ? ['race'] : args.includes('--h2h') ? ['h2h'] : ['race', 'h2h'];
const force: Condition | undefined = args.includes('--wet') ? 'wet' : args.includes('--damp') ? 'damp' : args.includes('--dry') ? 'dry' : undefined;
const argVal = (k: string) => (args.indexOf(k) >= 0 ? args[args.indexOf(k) + 1] : undefined);
const wear = Number(argVal('--wear') ?? 0);
const fixedSetup: BikeSetup | null = argVal('--setup') ? parseSetupCode(argVal('--setup')) : null;
if (argVal('--setup') && !fixedSetup) throw new Error(`bad setup code ${argVal('--setup')}`);
const aiPicks = args.includes('--aisetup');
const realism = args.includes('--realism');
const showSections = args.includes('--sections');
const runsArg = args.indexOf('--runs');
const runs = runsArg >= 0 ? Number(args[runsArg + 1]) : 1;
const seeds = args.filter((a, i) => !a.startsWith('--') && !['--runs', '--wear', '--setup'].includes(args[i - 1])).map(Number);
if (!seeds.length) seeds.push(12345, 777, 4242);

const kmh = (v: number) => (v * 3.6).toFixed(0);
const mean = (a: number[]) => a.reduce((x, y) => x + y, 0) / Math.max(1, a.length);

interface RiderRun {
  sim: BikeSim;
  ai: AiController;
  cr: ContactRider;
  crashes: number;
  takenDown: number;
  takedowns: number;
  air: number;
  maxAir: number;
  maxV: number;
  tricks: number;
  styles: number;
  finish: number;
  reasons: Record<string, number>;
  lastS: number;
  /** Time when each section was entered. */
  secIn: number[];
  /** Per fork: time in, time out, the line. */
  forkIn: number[];
  forkOut: number[];
  forkLine: (Line | null)[];
  maxPump: number;
  pumpTime: number;
}

/** One ride of the AI riders on a track. */
function ride(tr: Track, mode: GameMode, profiles: ReturnType<typeof makeAiProfiles>, opts: { forceLine?: Line; contact: boolean; realism: boolean; mechSeed: number }) {
  const contact = new ContactSystem();
  const riders: RiderRun[] = profiles.map((p, i) => {
    const sim = new BikeSim(tr, mode);
    sim.setup = fixedSetup ?? (aiPicks ? aiSetup(p, tr) : { ...DEFAULT_SETUP });
    sim.realism = opts.realism;
    sim.seedMechanicals(opts.mechSeed + i * 7919);
    const slot = mode === 'race' ? { s: tr.startS, d: 0 } : startSlot(tr, i);
    sim.lane = slot.d;
    sim.placeAt(slot.s, slot.d, 0);
    const ai = new AiController(tr, sim, p);
    ai.selfId = `ai-${i}`;
    if (opts.forceLine) ai.forceLine = opts.forceLine;
    const cr: ContactRider = { id: `ai-${i}`, name: `AI ${i}`, sim, pose: emptyPose(), vx: 0, vz: 0, active: true };
    return {
      sim, ai, cr, crashes: 0, takenDown: 0, takedowns: 0, air: 0, maxAir: 0, maxV: 0, tricks: 0, styles: 0, finish: -1, reasons: {}, lastS: tr.startS,
      secIn: tr.sections.map(() => NaN), forkIn: tr.forks.map(() => NaN), forkOut: tr.forks.map(() => NaN), forkLine: tr.forks.map(() => null), maxPump: 0, pumpTime: 0,
    };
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
    if (mode === 'h2h' && opts.contact) {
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
      if (++steps % 12 === 0) maxAfter = Math.max(maxAfter, contact.deepest(riders.map((r) => r.cr)).depth);
    }
    for (const r of riders) {
      if (r.finish < 0) {
        r.maxV = Math.max(r.maxV, r.sim.speed);
        const s = r.sim.s;
        const si = tr.sectionIndexAt(s);
        if (Number.isNaN(r.secIn[si]) && s >= tr.sections[si].s0) r.secIn[si] = t;
        tr.forks.forEach((f, fi) => {
          if (Number.isNaN(r.forkIn[fi]) && s >= f.s0) r.forkIn[fi] = t;
          if (Number.isNaN(r.forkOut[fi]) && s >= f.s1) r.forkOut[fi] = t;
          if (s > f.s0 + f.ramp + 2 && s < f.s1 - f.ramp - 2 && r.sim.forkLine && r.forkLine[fi] === null) r.forkLine[fi] = r.sim.forkLine;
        });
        r.maxPump = Math.max(r.maxPump, r.sim.armPump);
        if (r.sim.armPump > 0.5) r.pumpTime += dt;
        r.lastS = Math.max(r.lastS, s);
      }
      for (const e of r.sim.events) {
        if (e.type === 'crash') {
          r.crashes++;
          const why = e.reason.replace(/ by .*| into .*| with .*/, '');
          r.reasons[why] = (r.reasons[why] ?? 0) + 1;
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
  return { riders, contactStats: contact.stats, startDepth, maxAfter };
}

const secTimes: Record<string, { t: number[]; v: number[] }> = {};
const lineUse: Record<string, { A: number; B: number }> = {};
const lineTimes: Record<string, { A: number[]; B: number[] }> = {};

for (const mode of modes) {
  console.log(`\n=== ${mode === 'race' ? 'Race' : 'Head-to-head'}${mode === 'h2h' && noContact ? ' (no contact)' : ''}${force ? ` (forced ${force})` : ''}${wear ? ` (wear ${wear})` : ''}${fixedSetup ? ` (setup ${setupCode(fixedSetup)})` : aiPicks ? ' (AI setups)' : ''}${realism ? ' (realism on)' : ''} ===`);
  let allFinished = 0;
  let allRiders = 0;
  const avgs: number[] = [];
  const times: number[] = [];
  const tops: number[] = [];
  const crashTypes: Record<string, number> = {};
  let dabs = 0;
  let cased = 0;
  let flat = 0;
  let resets = 0;
  let tapes = 0;
  let flats = 0;
  let rockHits = 0;
  let rides = 0;
  const pumps: number[] = [];
  const t0all = performance.now();
  for (const seed of seeds) {
    for (let run = 0; run < runs; run++) {
      const t0 = performance.now();
      const tr = new Track(seed, force);
      tr.wear = wear;
      const build = performance.now() - t0;
      const profiles = makeAiProfiles(seed + run * 1013, 4);
      const res = ride(tr, mode, profiles, { contact: !noContact, realism, mechSeed: seed * 31 + run });
      const fin = res.riders.filter((r) => r.finish >= 0).length;
      allFinished += fin;
      allRiders += res.riders.length;
      const course = tr.finishS - tr.startS;
      if (run === 0 || runs <= 3)
        console.log(
          `seed ${seed}${runs > 1 ? ` run ${run}` : ''}: ${tr.condition}, build ${build.toFixed(0)} ms, course ${course.toFixed(0)} m, drop ${tr.drop.toFixed(0)} m, ${tr.sections.length} sections, ${tr.forks.length} forks (${tr.forks.map((f) => f.kind).join(', ')}), kickers ${tr.kickers.length}, tables ${tr.tabletops.length}, finished ${fin}/${res.riders.length}, sim ${((performance.now() - t0) / 1000).toFixed(1)} s`,
        );
      if (mode === 'h2h' && !noContact && run === 0) {
        const cs = res.contactStats;
        console.log(`  contact: start overlap ${res.startDepth.toFixed(3)} m, contact steps ${cs.contacts}, bumps ${cs.bumps}, takedowns ${cs.takedowns}, shoves ${cs.shoves} (${cs.shoveHits} in reach), deepest overlap before push ${cs.maxDepth.toFixed(3)} m, after push ${res.maxAfter.toFixed(3)} m`);
      }
      for (const r of res.riders) {
        rides++;
        const st = r.sim.stats;
        const time = r.finish >= 0 ? r.finish : NaN;
        const avg = course / time;
        if (r.finish >= 0) avgs.push(avg);
        if (r.finish >= 0) times.push(r.finish);
        tops.push(r.maxV);
        dabs += st.dabs;
        cased += st.cased;
        flat += st.flat;
        resets += st.resets;
        tapes += st.tapes;
        flats += st.flats;
        rockHits += st.rockHits;
        pumps.push(r.maxPump);
        for (const [k, v] of Object.entries(r.reasons)) crashTypes[k] = (crashTypes[k] ?? 0) + v;
        // Per-section times.
        tr.sections.forEach((sec, i) => {
          const a = r.secIn[i];
          const b = i + 1 < tr.sections.length ? r.secIn[i + 1] : r.finish >= 0 ? r.finish - r.sim.penalty : NaN;
          if (Number.isNaN(a) || Number.isNaN(b) || sec.kind === 'finishJump') return;
          const e = (secTimes[sec.kind] ??= { t: [], v: [] });
          e.t.push(b - a);
          e.v.push((sec.s1 - sec.s0) / (b - a));
        });
        tr.forks.forEach((f, fi) => {
          const l = r.forkLine[fi];
          if (!l) return;
          (lineUse[f.kind] ??= { A: 0, B: 0 })[l]++;
          const dtF = r.forkOut[fi] - r.forkIn[fi];
          if (Number.isFinite(dtF)) (lineTimes[f.kind] ??= { A: [], B: [] })[l].push(dtF);
        });
        if (run === 0 || runs <= 3 || r.finish < 0 || r.crashes > 4) {
          const pl = r.ai.stats;
          console.log(
            `  ${r.cr.id} skill ${r.ai.profile.skill.toFixed(2)} risk ${(r.ai.profile.risk ?? 0).toFixed(2)}: finish ${r.finish >= 0 ? r.finish.toFixed(1) + 's' : 'DNF'} avg ${kmh(avg)} km/h top ${kmh(r.maxV)} km/h ` +
              `crashes ${r.crashes} ${JSON.stringify(r.reasons)} dabs ${st.dabs} cased ${st.cased} flat ${st.flat} stagger ${st.staggers} slides ${st.slides} resets ${st.resets} tapes ${st.tapes} penalty ${r.sim.penalty}s ` +
              `airs ${r.air} maxAir ${r.maxAir.toFixed(2)}s ${mode === 'race' ? `styles ${r.styles}` : `tricks ${r.tricks} takedowns ${r.takedowns} takenDown ${r.takenDown}`} ` +
              `lines ${r.forkLine.map((l) => l ?? '-').join('')}${realism ? ` flats ${st.flats} armPump max ${r.maxPump.toFixed(2)} (${r.pumpTime.toFixed(0)} s over 0.5)` : ''} plans pop ${pl.pop} roll ${pl.roll} scrub ${pl.scrub} brake ${pl.brake} s=${r.sim.s.toFixed(0)}`,
          );
          if (showSections) {
            const parts = tr.sections.map((sec, i) => {
              const a = r.secIn[i];
              const b = i + 1 < tr.sections.length ? r.secIn[i + 1] : r.finish - r.sim.penalty;
              return `${sec.name} ${(b - a).toFixed(1)}s`;
            });
            console.log(`    ${parts.join(' | ')}`);
          }
        }
      }
    }
  }
  console.log(
    `${mode} summary: finished ${allFinished}/${allRiders}, average ${kmh(mean(avgs))} km/h (${kmh(Math.min(...avgs))}-${kmh(Math.max(...avgs))}), mean time ${mean(times).toFixed(2)} s, ` +
      `top ${kmh(mean(tops))} km/h (max ${kmh(Math.max(...tops))}), crashes ${JSON.stringify(crashTypes)}, dabs ${dabs}, cased ${cased}, flat ${flat}, resets ${resets}, tapes ${tapes}, ` +
      `rock hits ${(rockHits / Math.max(1, rides)).toFixed(1)}/run${realism ? `, flat tyres ${flats} in ${rides} runs (1 per ${(rides / Math.max(1, flats)).toFixed(1)}), arm pump max avg ${mean(pumps).toFixed(2)}` : ''}, ` +
      `${((performance.now() - t0all) / 1000).toFixed(1)} s`,
  );
  console.log('  sections (avg time, avg speed):');
  for (const [k, v] of Object.entries(secTimes)) console.log(`    ${k.padEnd(12)} ${mean(v.t).toFixed(1)} s, ${kmh(mean(v.v))} km/h (${v.t.length})`);
  console.log('  fork lines (use, avg time through the fork):');
  for (const [k, v] of Object.entries(lineUse)) {
    const tt = lineTimes[k] ?? { A: [], B: [] };
    console.log(`    ${k.padEnd(6)} A ${v.A} (${mean(tt.A).toFixed(2)} s)  B ${v.B} (${mean(tt.B).toFixed(2)} s)`);
  }
  for (const k of Object.keys(secTimes)) delete secTimes[k];
  for (const k of Object.keys(lineUse)) delete lineUse[k];
  for (const k of Object.keys(lineTimes)) delete lineTimes[k];
}

if (args.includes('--ab')) {
  // The best AI profile rides every fork on the A-line, then on the B-line (Race, no realism).
  console.log('\n=== A-line vs B-line (best AI profile, Race) ===');
  const saved: Record<string, number[]> = {};
  let crashA = 0;
  let crashB = 0;
  // Cased landings of all four AI profiles, riding every fork on one line: a road gap that the AI cannot clear shows here.
  let casedA = 0;
  let casedB = 0;
  for (const seed of seeds) {
    const tr = new Track(seed, force);
    const best = makeAiProfiles(seed, 4).reduce((a, b) => (b.skill > a.skill ? b : a));
    const a = ride(tr, 'race', [best], { forceLine: 'A', contact: false, realism: false, mechSeed: 1 }).riders[0];
    const b = ride(tr, 'race', [best], { forceLine: 'B', contact: false, realism: false, mechSeed: 1 }).riders[0];
    crashA += a.crashes;
    crashB += b.crashes;
    const all4 = makeAiProfiles(seed, 4);
    for (const r of ride(tr, 'race', all4, { forceLine: 'A', contact: false, realism: false, mechSeed: 1 }).riders) casedA += r.sim.stats.cased;
    for (const r of ride(tr, 'race', all4, { forceLine: 'B', contact: false, realism: false, mechSeed: 1 }).riders) casedB += r.sim.stats.cased;
    const parts: string[] = [];
    tr.forks.forEach((f, fi) => {
      // From the run-in before the split to the end of the fork.
      const ta = a.forkOut[fi] - a.forkIn[fi];
      const tb = b.forkOut[fi] - b.forkIn[fi];
      (saved[f.kind] ??= []).push(tb - ta);
      parts.push(`${f.kind} ${tr.sections[f.section].name}: A ${ta.toFixed(2)} s, B ${tb.toFixed(2)} s, saves ${(tb - ta).toFixed(2)} s`);
    });
    console.log(`seed ${seed} (${tr.condition}, skill ${best.skill.toFixed(2)}): finish A ${a.finish.toFixed(1)} s, B ${b.finish.toFixed(1)} s, crashes A ${JSON.stringify(a.reasons)} B ${JSON.stringify(b.reasons)}\n  ${parts.join('\n  ')}`);
  }
  const all = Object.values(saved).flat();
  console.log(`A-line saves: ${Object.entries(saved).map(([k, v]) => `${k} ${mean(v).toFixed(2)} s (${Math.min(...v).toFixed(2)}..${Math.max(...v).toFixed(2)})`).join(', ')}; all ${mean(all).toFixed(2)} s; ${all.filter((x) => x >= 1.5 && x <= 3).length}/${all.length} in 1.5..3 s; crashes A ${crashA}, B ${crashB}; cased landings (4 profiles) A ${casedA}, B ${casedB}`);
}
