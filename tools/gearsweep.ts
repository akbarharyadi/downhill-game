// Gearing sweep: one AI rider on several seeds with short, medium and tall gearing, dry. Prints the times and the
// difference to medium (%), per seed and the average speed of the run, so a gearing that wins on slow, pedally tracks
// and loses on fast ones can be checked. Run: npx tsx tools/gearsweep.ts [seed...] [--force S:T] ...
//   --short F:T and --tall F:T override the pedal force and top factors of a gearing (to try values).
import { Track } from '../src/track/track';
import { BikeSim, emptyPose } from '../src/physics/bike';
import { AiController, aiSetup, makeAiProfiles } from '../src/ai/ai';
import { GEAR_FX } from '../src/physics/setup';
import type { Gearing } from '../src/physics/setup';
import { raceCourse } from '../src/race/course';
import type { Condition } from '../src/track/conditions';

const args = process.argv.slice(2);
const val = (k: string) => (args.indexOf(k) >= 0 ? args[args.indexOf(k) + 1] : undefined);
for (const g of ['short', 'tall'] as const) {
  const v = val(`--${g}`);
  if (v) {
    const [f, t] = v.split(':').map(Number);
    GEAR_FX[g] = { force: f, top: t };
  }
}
const cond = (val('--cond') ?? 'dry') as Condition;
const profileIdx = Number(val('--profile') ?? 1);
const seeds = args.filter((a, i) => /^\d+$/.test(a) && !args[i - 1]?.startsWith('--')).map(Number);
if (!seeds.length) seeds.push(12345, 777, 4242, 1, 2, 3, 4, 5, 99, 2024, 31337, 8080);

export function run(seed: number, gear: Gearing, c: Condition = cond): { time: number; kmh: number } {
  const tr = new Track(seed, c);
  const course = raceCourse(tr);
  void course;
  const profile = makeAiProfiles(seed, 4)[profileIdx];
  const sim = new BikeSim(tr, 'race');
  sim.setup = { ...aiSetup(profile, tr), gear };
  sim.lane = 0;
  sim.placeAt(tr.startS, 0, 0);
  const ai = new AiController(tr, sim, profile);
  ai.selfId = 'g';
  ai.others = [];
  const dt = 1 / 120;
  let t = 0;
  let finish = -1;
  while (t < 480 && finish < 0) {
    sim.step(ai.update(dt), dt, false);
    t += dt;
    for (const e of sim.events) if (e.type === 'finish') finish = t + sim.penalty;
    sim.events.length = 0;
  }
  void emptyPose;
  const len = tr.finishS - tr.startS;
  return { time: finish, kmh: finish > 0 ? (len / finish) * 3.6 : 0 };
}

if (process.argv[1]?.includes('gearsweep')) {
  console.log(`gearing sweep, ${cond}, profile ${profileIdx}: short ${JSON.stringify(GEAR_FX.short)} tall ${JSON.stringify(GEAR_FX.tall)}`);
  console.log('seed   km/h   short(s)  mid(s)   tall(s)   short%   tall%   best');
  let maxAbs = 0;
  let shortWins = 0;
  let tallWins = 0;
  for (const seed of seeds) {
    const m = run(seed, 'mid');
    const s = run(seed, 'short');
    const t = run(seed, 'tall');
    const ps = ((s.time - m.time) / m.time) * 100;
    const pt = ((t.time - m.time) / m.time) * 100;
    maxAbs = Math.max(maxAbs, Math.abs(ps), Math.abs(pt));
    const best = ps < Math.min(0, pt) ? 'short' : pt < Math.min(0, ps) ? 'tall' : 'mid';
    if (best === 'short') shortWins++;
    if (best === 'tall') tallWins++;
    console.log(`${String(seed).padEnd(6)} ${m.kmh.toFixed(1).padStart(5)}  ${s.time.toFixed(1).padStart(7)}  ${m.time.toFixed(1).padStart(7)}  ${t.time.toFixed(1).padStart(7)}  ${ps.toFixed(2).padStart(7)}  ${pt.toFixed(2).padStart(6)}   ${best}`);
  }
  console.log(`short best on ${shortWins}, tall best on ${tallWins} of ${seeds.length}; largest effect ${maxAbs.toFixed(2)} %`);
}
