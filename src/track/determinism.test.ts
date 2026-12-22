// Run: npx tsx src/track/determinism.test.ts
// Every machine must build the same track for a seed (rooms and challenge links depend on it).
// 1. The hash of the sampled track for many seeds is the same twice in one process and in a second process.
// 2. Math.sin and Math.cos one ULP off (another browser's maths library) give the same discrete track (sections,
//    features, counts) and surface heights within a micrometre.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Track } from './track';
import { trackHash } from './trackHash';

const SEEDS = [...new Set(Array.from({ length: 40 }, (_, i) => (i * 2654435761 + 99991) >>> 0).concat([12345, 777, 4242, 1, 2, 3]))];

const hashes = (seeds: number[]) => seeds.map((s) => trackHash(new Track(s)));

if (process.argv.includes('--child')) {
  process.stdout.write(JSON.stringify(hashes(SEEDS)));
  process.exit(0);
}

let fails = 0;
function check(name: string, ok: boolean, info = '') {
  if (!ok) fails++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`);
}

const t0 = performance.now();
const a = hashes(SEEDS);
const b = hashes(SEEDS);
check(`${SEEDS.length} seeds: the same hash twice in one process`, a.every((h, i) => h === b[i]), `${((performance.now() - t0) / 2 / SEEDS.length).toFixed(0)} ms a track`);
check('different seeds give different tracks', new Set(a).size === a.length);

const child = spawnSync(process.execPath, ['--import', 'tsx', fileURLToPath(import.meta.url), '--child'], { encoding: 'utf8', timeout: 120000 });
let other: string[] = [];
try {
  other = JSON.parse(child.stdout);
} catch {
  console.log(child.stderr.slice(0, 400));
}
check('the same hashes in a second process', other.length === a.length && other.every((h, i) => h === a[i]));

// Perturb sin and cos by one ULP (toward +infinity) and compare.
const f64 = new Float64Array(1);
const u64 = new BigUint64Array(f64.buffer);
const nextUp = (x: number) => {
  if (!Number.isFinite(x) || x === 0) return x === 0 ? Number.MIN_VALUE : x;
  f64[0] = x;
  u64[0] += x > 0 ? 1n : -1n;
  return f64[0];
};
const sin = Math.sin;
const cos = Math.cos;
const probeSeeds = SEEDS.slice(0, 16);
const base = probeSeeds.map((s) => new Track(s));
Math.sin = (x: number) => nextUp(sin(x));
Math.cos = (x: number) => nextUp(cos(x));
let pert: Track[];
let patched = false;
try {
  patched = Math.sin(0.5) !== sin(0.5) && Math.cos(0.5) !== cos(0.5);
  pert = probeSeeds.map((s) => new Track(s));
} finally {
  Math.sin = sin;
  Math.cos = cos;
}
check('the perturbation is on (sin and cos differ by one ULP)', patched);
let discrete = 0;
let maxDh = 0;
let sameHash = 0;
probeSeeds.forEach((_, i) => {
  const p = base[i];
  const q = pert[i];
  const shape = (t: Track) =>
    JSON.stringify({
      sec: t.sections.map((s) => [s.kind, s.name, s.s0, s.s1]),
      forks: t.forks.map((f) => [f.kind, f.s0, f.s1, f.aSide]),
      n: [t.kickers.length, t.tabletops.length, t.rollers.length, t.rockGardens.length, t.bridges.length, t.dips.length, t.roots.length, t.stones.length, t.obstacles.length],
      cps: t.checkpoints,
    });
  if (shape(p) !== shape(q)) discrete++;
  // On the bench and out on the hillside (the hillside noise reads world x/z, so the positions count there).
  for (let s = 0; s < p.length; s += 3.1) for (const d of [-1.2, 0, 1.2, -9, 14]) maxDh = Math.max(maxDh, Math.abs(p.heightSD(s, d) - q.heightSD(s, d)));
  if (trackHash(p) === trackHash(q)) sameHash++;
});
check(`sin/cos one ULP off: the same sections, features and counts on ${probeSeeds.length} seeds`, discrete === 0, `${discrete} differ`);
check('sin/cos one ULP off: heights within 1 micrometre', maxDh < 1e-6, `max ${maxDh.toExponential(2)} m`);
check('sin/cos one ULP off: the same hash (mm rounding)', sameHash === probeSeeds.length, `${sameHash}/${probeSeeds.length}`);

if (fails) {
  console.log(`\n${fails} FAILED`);
  process.exit(1);
}
console.log('\nall ok');
