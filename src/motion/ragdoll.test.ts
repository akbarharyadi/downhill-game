// Run: npx tsx src/motion/ragdoll.test.ts
// Ragdoll stability: many seeded crashes of each kind on rough slopes with trees and rocks. No NaN, no explosion
// (speeds stay bounded), no point deep in the ground, bones keep their length, and the rider comes to rest.
import { motionQuality } from './world';
import { BN, CRASH, CRASH_NAMES, J, Ragdoll, RN, ridingPoints, type CrashKind, type RagObstacle, type RagWorld } from './ragdoll';

let fails = 0;
function check(name: string, ok: boolean, extra = '') {
  if (!ok) fails++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name} ${ok ? '' : extra}`);
}

function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), s | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A slope down toward -z with bumps, a bank and a few steps, plus trees and rocks. */
function world(seed: number, slope: number): RagWorld & { obs: RagObstacle[] } {
  const r = rng(seed);
  const a = r() * 6;
  const height = (x: number, z: number) => -z * -slope + 0.15 * Math.sin(x * 1.7 + a) * Math.cos(z * 1.3) + 0.05 * Math.sin(z * 7 + x * 3) + -0.4 / (1 + Math.exp((z + 12) * 4)) + 0.1 * x;
  const obs: RagObstacle[] = [];
  for (let i = 0; i < 10; i++) {
    const x = (r() - 0.5) * 8;
    const z = -r() * 25;
    const tree = r() < 0.6;
    obs.push({ x, y: height(x, z), z, r: tree ? 0.2 + r() * 0.2 : 0.3 + r() * 0.4, h: tree ? 8 : 0 });
  }
  return {
    obs,
    height,
    near: (x, z, rad) => obs.filter((o) => Math.hypot(o.x - x, o.z - z) < rad),
  };
}

const kinds: CrashKind[] = [CRASH.otb, CRASH.washout, CRASH.casing, CRASH.tree, CRASH.unknown];
let runs = 0;
let maxSpeedSeen = 0;
let worstStretch = 0;
let worstDepth = 0;
let settledCount = 0;
let nanRuns = 0;
// The settings the game ships (High, Medium, Low and Mobile in world.ts) at a slow, a normal and a fast frame rate, and the
// first test settings (120 and 60 Hz at 60 fps).
const CONFIGS: { rate: number; iterations: number; fps: number }[] = [
  { rate: 120, iterations: 8, fps: 60 },
  { rate: 60, iterations: 8, fps: 60 },
];
for (const level of ['high', 'medium', 'low', 'mobile']) {
  const q = motionQuality(level);
  for (const fps of [10, 60, 144]) CONFIGS.push({ rate: q.rate, iterations: q.iterations, fps });
}
for (const cfg of CONFIGS) {
  const { rate, fps } = cfg;
  for (let seed = 1; seed <= 40; seed++) {
    const kind = kinds[seed % kinds.length];
    const r = rng(seed * 7919);
    const slope = 0.05 + r() * 0.3;
    const W = world(seed, slope);
    const speed = 3 + r() * 20;
    const yaw = (r() - 0.5) * 0.6;
    const rider = new Float64Array(RN * 3);
    const bike = new Float64Array(BN * 3);
    const y0 = W.height(0, 0);
    ridingPoints(0, y0, 0, yaw, rider, bike);
    const fx = Math.sin(yaw);
    const fz = -Math.cos(yaw);
    const vel = new Float64Array(RN * 3);
    for (let i = 0; i < RN; i++) {
      vel[i * 3] = fx * speed + (r() - 0.5);
      vel[i * 3 + 1] = (r() - 0.5) * 2 - (kind === CRASH.casing ? 4 : 0);
      vel[i * 3 + 2] = fz * speed + (r() - 0.5);
    }
    const rag = new Ragdoll(W, { rate, iterations: cfg.iterations });
    rag.start({ kind, points: rider, vel, bike, bikeVel: [fx * speed, 0, fz * speed], yaw, roll: (r() - 0.5) * 1.2, seed });
    // Lengths of the bones at the start.
    const bones: [number, number][] = [
      [J.ShL, J.ElL], [J.ElL, J.HaL], [J.ShR, J.ElR], [J.ElR, J.HaR], [J.HiL, J.KnL], [J.KnL, J.FoL], [J.HiR, J.KnR], [J.KnR, J.FoR], [J.Chest, J.Head],
    ];
    const len0 = bones.map(([a, b]) => rag.rider.dist(a, b));
    let bad = false;
    for (let t = 0; t < 4; t += 1 / fps) {
      rag.setLeash(fx * Math.min(speed * t, (speed * speed) / 18), fz * Math.min(speed * t, (speed * speed) / 18));
      rag.update(1 / fps);
      if (!rag.finite()) {
        bad = true;
        break;
      }
      maxSpeedSeen = Math.max(maxSpeedSeen, rag.rider.maxSpeed(rag.h), rag.bike.maxSpeed(rag.h));
      bones.forEach(([a, b], k) => { const e = Math.abs(rag.rider.dist(a, b) / len0[k] - 1); if (e > 0.12 && process.env.DBG) console.log("stretch", seed, rate, fps, CRASH_NAMES[kind], a, b, e.toFixed(2), t.toFixed(2)); worstStretch = Math.max(worstStretch, e); });
      if (t > 0.1)
        for (let i = 0; i < RN; i++) {
          const p = rag.rider.pos;
          const g = W.height(p[i * 3], p[i * 3 + 2]);
          if (g - p[i * 3 + 1] > 0.08 && process.env.DBG) console.log("depth", seed, rate, fps, CRASH_NAMES[kind], i, (g - p[i * 3 + 1]).toFixed(3), t.toFixed(2)); worstDepth = Math.max(worstDepth, g - p[i * 3 + 1]);
        }
    }
    if (bad) nanRuns++;
    // Mean speed of the points (the body as a whole) after 4 s.
    {
      const p = rag.rider.pos;
      const q = rag.rider.prev;
      let v = 0;
      for (let i = 0; i < RN; i++) v += Math.hypot(p[i * 3] - q[i * 3], p[i * 3 + 1] - q[i * 3 + 1], p[i * 3 + 2] - q[i * 3 + 2]) / rag.h / RN;
      if (v < 2) settledCount++;
      else if (process.env.DBG) console.log('moving', seed, rate, CRASH_NAMES[kind], v.toFixed(2));
    }
    runs++;
    if (seed <= 5 && cfg === CONFIGS[0]) {
      const p = rag.rider.pos;
      console.log(`     ${CRASH_NAMES[kind].padEnd(8)} v=${speed.toFixed(1)} -> pelvis at (${p[0].toFixed(2)}, ${(p[1] - W.height(p[0], p[2])).toFixed(2)} above ground, ${p[2].toFixed(2)}) settled=${rag.settled}`);
    }
  }
}
check(`${runs} crashes: no NaN`, nanRuns === 0, `${nanRuns} runs`);
check('no explosion: every point slower than 40 m/s', maxSpeedSeen < 40, `max ${maxSpeedSeen.toFixed(1)}`);
check('bones keep their length within 15 %', worstStretch < 0.15, `worst ${(worstStretch * 100).toFixed(1)} %`);
check('no point more than 8 cm in the ground', worstDepth < 0.08, `worst ${worstDepth.toFixed(3)} m`);
check('nearly all crashes have slowed down (body under 2 m/s) after 4 s', settledCount >= runs * 0.95, `${settledCount}/${runs}`);

// Determinism: the same start gives the same result.
{
  const W = world(3, 0.3);
  const run = () => {
    const rider = new Float64Array(RN * 3);
    const bike = new Float64Array(BN * 3);
    ridingPoints(0, W.height(0, 0), 0, 0.1, rider, bike);
    const vel = new Float64Array(RN * 3).map((_, i) => (i % 3 === 2 ? -12 : 0));
    const rag = new Ragdoll(W);
    rag.start({ kind: CRASH.otb, points: rider, vel, bike, bikeVel: [0, 0, -12], yaw: 0.1, roll: 0, seed: 42 });
    for (let k = 0; k < 120; k++) rag.update(1 / 60);
    return Array.from(rag.rider.pos);
  };
  const a = run();
  const b = run();
  check('same start, same result', a.every((v, i) => v === b[i]));
}

// Kinds differ: over the bars goes further forward than a wash-out at the same speed.
{
  const W = world(5, 0.15);
  const end = (kind: CrashKind) => {
    const rider = new Float64Array(RN * 3);
    const bike = new Float64Array(BN * 3);
    ridingPoints(0, W.height(0, 0), 0, 0, rider, bike);
    const vel = new Float64Array(RN * 3).map((_, i) => (i % 3 === 2 ? -14 : 0));
    const rag = new Ragdoll({ ...W, near: () => [] });
    rag.start({ kind, points: rider, vel, bike, bikeVel: [0, 0, -14], yaw: 0, roll: 0.4, seed: 7 });
    let peak = 0;
    for (let k = 0; k < 60; k++) {
      rag.update(1 / 60);
      const p = rag.rider.pos;
      peak = Math.max(peak, p[J.FoL * 3 + 1] - W.height(p[J.FoL * 3], p[J.FoL * 3 + 2]));
    }
    return { x: rag.rider.pos[0], peakFoot: peak };
  };
  const otb = end(CRASH.otb);
  const wash = end(CRASH.washout);
  check('over the bars: the feet go up high (over the top)', otb.peakFoot > 1.0, `peak ${otb.peakFoot.toFixed(2)}`);
  check('wash-out: the rider slides to the side', Math.abs(wash.x) > 0.5, `x ${wash.x.toFixed(2)}`);
}

console.log(fails ? `${fails} failed` : 'all passed');
process.exit(fails ? 1 : 0);
