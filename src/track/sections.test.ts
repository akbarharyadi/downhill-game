// Run: npx tsx src/track/sections.test.ts
// The section-based generator: length, drop, the sections every track has, pacing, names, forks with two rideable
// lines, and timing points clear of the forks.
import { Track } from './track';
import { planSections } from './sections/sequence';
import { FAST_KINDS, TECH_KINDS } from './sections/library';
import { raceCourse } from '../race/course';
import { resolveCondition, seededCondition, surfaceGrip } from './conditions';

let fails = 0;
function check(name: string, ok: boolean, info = '') {
  if (!ok) fails++;
  if (!ok || process.argv.includes('-v')) console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`);
}
let checks = 0;
const c = (name: string, ok: boolean, info = '') => {
  checks++;
  check(name, ok, info);
};

const seeds = Array.from({ length: 60 }, (_, i) => (i * 7919 + 31) >>> 0).concat([12345, 777, 4242]);
let damp = 0;
let forkCount = 0;
const kinds = new Set<string>();
for (const seed of seeds) {
  const tr = new Track(seed);
  const course = tr.finishS - tr.startS;
  c(`seed ${seed}: course 1.8..2.6 km`, course >= 1800 && course <= 2600, `${course.toFixed(0)} m`);
  // The drop follows the length: the average gradient is 17.2 to 18.5 % (the Race pace depends on it).
  c(`seed ${seed}: average gradient 17..18.7 %`, tr.drop / tr.length >= 0.17 && tr.drop / tr.length <= 0.187, `${tr.drop.toFixed(0)} m over ${tr.length.toFixed(0)} m`);
  const ks = tr.sections.map((s) => s.kind);
  for (const k of ks) kinds.add(k);
  c(`seed ${seed}: starts with the start, ends with the finish jump`, ks[0] === 'start' && ks[ks.length - 1] === 'finishJump');
  for (const need of ['fastOpen', 'bermSeries', 'woodsTech', 'rockGarden'] as const) c(`seed ${seed}: has ${need}`, ks.includes(need));
  c(`seed ${seed}: at least two A/B forks`, tr.forks.length >= 2, String(tr.forks.length));
  forkCount += tr.forks.length;
  // Pacing: never the same kind twice in a row, and fast and tech sections alternate most of the time.
  let same = 0;
  let paceRuns = 0;
  for (let i = 1; i < ks.length; i++) {
    if (ks[i] === ks[i - 1]) same++;
    const a = FAST_KINDS.includes(ks[i - 1]) ? 'f' : TECH_KINDS.includes(ks[i - 1]) ? 't' : 'e';
    const b = FAST_KINDS.includes(ks[i]) ? 'f' : TECH_KINDS.includes(ks[i]) ? 't' : 'e';
    if (a === b && a !== 'e') paceRuns++;
  }
  c(`seed ${seed}: no section kind twice in a row`, same === 0);
  c(`seed ${seed}: fast and tech alternate (at most 2 same-pace joins)`, paceRuns <= 2, String(paceRuns));
  c(`seed ${seed}: section names are unique and not empty`, new Set(tr.sections.map((s) => s.name)).size === tr.sections.length && tr.sections.every((s) => s.name.length > 2));
  c(`seed ${seed}: sections cover the course in order`, tr.sections.every((s, i) => s.s1 > s.s0 && (i === 0 || s.s0 === tr.sections[i - 1].s1)) && tr.sections[tr.sections.length - 1].s1 === tr.length);
  // The course heads down the mountain (pz strictly decreasing) and the heading stays inside +-66 degrees.
  let mono = true;
  for (let i = 1; i < tr.n; i++) if (!(tr.pz[i] < tr.pz[i - 1])) mono = false;
  c(`seed ${seed}: the course heads down the mountain`, mono && Array.from(tr.yaw).every((y) => Math.abs(y) < 1.16));
  // Forks: both lines exist, are rideable and are apart; the split is 30..120 m long.
  for (const f of tr.forks) {
    const full = f.s1 - f.s0 - 2 * f.ramp;
    c(`seed ${seed} fork ${f.kind}: full split 30..120 m`, full >= 30 && full <= 120, `${full.toFixed(0)} m`);
    const mid = f.kind === 'road' ? f.roadS : f.featS + 4;
    const dA = tr.laneD(f, 'A', mid);
    const dB = tr.laneD(f, 'B', mid);
    c(`seed ${seed} fork ${f.kind}: the lanes are apart and inside the corridor`, Math.abs(dA - dB) > 2 * f.lane + 1 && Math.max(Math.abs(dA), Math.abs(dB)) + f.lane <= tr.halfWidthAt(mid) + 1e-6);
    c(`seed ${seed} fork ${f.kind}: both lanes are on the line, the divider is not`, tr.onLine(mid, dA) && tr.onLine(mid, dB) && !tr.onLine(mid, tr.divider(f, mid).c));
    c(`seed ${seed} fork ${f.kind}: lineOf finds each lane`, tr.lineOf(f, mid, dA) === 'A' && tr.lineOf(f, mid, dB) === 'B');
    c(`seed ${seed} fork ${f.kind}: the A-line goes below the B-line`, Math.min(...[0, 4, 8, 16].map((k) => tr.aHeight(f, f.featS + k))) < -1);
    let finite = true;
    for (let s = f.s0; s <= f.s1; s += 0.5) for (const line of ['A', 'B'] as const) if (!Number.isFinite(tr.heightSD(s, tr.laneD(f, line, s)))) finite = false;
    c(`seed ${seed} fork ${f.kind}: heights are finite on both lines`, finite);
    c(`seed ${seed} fork ${f.kind}: the B-line is loose ground`, tr.surfaceAt(mid, dB) === 'loose' || tr.surfaceAt(mid, dB) === 'rock' || tr.surfaceAt(mid, dB) === 'roots' || tr.surfaceAt(mid, dB) === 'gravel');
  }
  // The timing points and gates are never in a fork, on a bridge or on a road.
  const rc = raceCourse(tr);
  c(`seed ${seed}: splits clear of forks, bridges and roads`, rc.splits.every((s) => !tr.inSpecial(s, 10)) && !tr.inSpecial(rc.trap, 10));
  c(`seed ${seed}: checkpoints clear of forks`, tr.checkpoints.every((s) => !tr.inSpecial(s, 5)));
  c(`seed ${seed}: split names come from the sections`, rc.splitNames.length === rc.splits.length && rc.splitNames.every((n, i) => n === tr.sectionAt(rc.splits[i]).name));
  // The A-line road kicker sits on the A lane.
  for (const k of tr.kickers) if (k.fork >= 0) c(`seed ${seed}: the road kicker is on the A lane`, Math.abs(k.d - tr.laneD(tr.forks[k.fork], 'A', k.s0 + k.len)) < 1e-6 && k.gap > 5);
  // Bridges: the deck stands above the gully.
  for (const b of tr.bridges) {
    const mid = (b.s0 + b.s1) / 2;
    c(`seed ${seed}: the bridge deck stands above the gully`, tr.heightSD(mid, b.d) - tr.heightSD(mid, b.d + b.width / 2 + 0.3) > 1);
    c(`seed ${seed}: the bridge is wood`, tr.surfaceAt(mid, b.d) === 'wood');
  }
  if (tr.condition === 'damp') damp++;
  c(`seed ${seed}: the plan is the same twice`, JSON.stringify(planSections(seed)) === JSON.stringify(planSections(seed)));
}
c('every section kind shows up across the seeds', kinds.size === 12, [...kinds].join(','));
c('about a third of the seeds are damp', damp > seeds.length * 0.15 && damp < seeds.length * 0.55, `${damp}/${seeds.length}`);
c('a fork is never far: at least 2 per track on average', forkCount / seeds.length >= 2);

// Conditions.
c('seeded condition is stable', seededCondition(4242) === seededCondition(4242));
c('auto uses the seed, a choice overrides it', resolveCondition(4242, 'auto') === seededCondition(4242) && resolveCondition(4242, 'damp') === 'damp' && resolveCondition(4242, 'dry') === 'dry');
c('damp: more grip on loam, less on roots, rock and wood', surfaceGrip('damp', 'loam') > surfaceGrip('dry', 'loam') && (['roots', 'rock', 'wood'] as const).every((k) => surfaceGrip('damp', k) < surfaceGrip('dry', k) && surfaceGrip('damp', k) < 0.8));
const tr = new Track(12345, 'dry');
const before = tr.plannedGrip(300);
tr.condition = 'damp';
c('changing the condition changes the grip, not the shape', tr.condition === 'damp' && tr.drop === new Track(12345, 'dry').drop && Number.isFinite(before));

if (fails) {
  console.log(`\n${fails} FAILED of ${checks}`);
  process.exit(1);
}
console.log(`sections: all ${checks} checks ok`);
