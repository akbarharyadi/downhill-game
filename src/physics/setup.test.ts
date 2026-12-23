// Run: npx tsx src/physics/setup.test.ts
// Bike setup: the codes, the default changes nothing, every effect is bounded, the effects show in a run (mud tyres
// help in the wet and cost on dry ground), and a wet run is deterministic.
import { Track } from '../track/track';
import { BikeSim } from './bike';
import { AiController, makeAiProfiles } from '../ai/ai';
import { CONDITIONS } from '../track/conditions';
import { DEFAULT_SETUP, GEARINGS, NO_EFFECTS, PRESSURES, SUSPENSIONS, TYRES, parseSetup, parseSetupCode, setupCode, setupEffects, setupShort, type BikeSetup } from './setup';

let fails = 0;
function check(name: string, ok: boolean, info = '') {
  if (!ok) fails++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`);
}

const all: BikeSetup[] = [];
for (const tyre of TYRES) for (const pressure of PRESSURES) for (const susp of SUSPENSIONS) for (const gear of GEARINGS) all.push({ tyre, pressure, susp, gear });
check('every setup round trips through its code', all.every((s) => JSON.stringify(parseSetupCode(setupCode(s))) === JSON.stringify(s)));
check('54 setups, 54 codes', all.length === 54 && new Set(all.map(setupCode)).size === 54);
check('the default code is DMBM', setupCode(DEFAULT_SETUP) === 'DMBM' && setupShort(DEFAULT_SETUP) === '');
check('bad codes are refused', [null, 7, '', 'dmbm', 'XMBM', 'DMBMM', 'DMB', 'D MB'].every((v) => parseSetupCode(v) === null));
check('a damaged saved setup takes the default per field', JSON.stringify(parseSetup({ tyre: 'mud', pressure: 'huge', susp: 5 })) === JSON.stringify({ ...DEFAULT_SETUP, tyre: 'mud' }) && JSON.stringify(parseSetup(null)) === JSON.stringify(DEFAULT_SETUP));
check('the default changes nothing on dry and damp ground', ['dry', 'damp'].every((c) => JSON.stringify(setupEffects(DEFAULT_SETUP, c as 'dry')) === JSON.stringify(NO_EFFECTS)));

// Bounds: every setup on every condition stays modest.
let worst = '';
const bounded = all.every((s) =>
  CONDITIONS.every((c) => {
    const f = setupEffects(s, c);
    const ok = f.grip >= 0.84 && f.grip <= 1.14 && f.roughGrip >= 0.88 && f.roughGrip <= 0.98 && Math.abs(f.rolling) <= 0.2 && f.roughRolling >= 0.75 && f.roughRolling <= 1.3 && f.pump >= 0.75 && f.pump <= 1.2 && f.pedalForce >= 0.6 && f.pedalForce <= 1.4 && f.pedalTop >= 0.9 && f.pedalTop <= 1.1 && f.flatChance >= 0.4 && f.flatChance <= 2.5;
    if (!ok) worst = `${setupCode(s)} ${c}`;
    return ok;
  }),
);
check('every effect is within its bounds', bounded, worst);
check('mud tyres grip more in the wet and less in the dry', setupEffects({ ...DEFAULT_SETUP, tyre: 'mud' }, 'wet').grip > setupEffects(DEFAULT_SETUP, 'wet').grip && setupEffects({ ...DEFAULT_SETUP, tyre: 'mud' }, 'dry').grip < 1);
check('low pressure grips more and flats more; high the other way', setupEffects({ ...DEFAULT_SETUP, pressure: 'low' }, 'dry').grip > 1 && setupEffects({ ...DEFAULT_SETUP, pressure: 'low' }, 'dry').flatChance > 1 && setupEffects({ ...DEFAULT_SETUP, pressure: 'high' }, 'dry').flatChance < 1);
check('soft suspension grips more on rough ground and pumps less', setupEffects({ ...DEFAULT_SETUP, susp: 'soft' }, 'dry').roughGrip > NO_EFFECTS.roughGrip && setupEffects({ ...DEFAULT_SETUP, susp: 'soft' }, 'dry').pump < 1);
check('short gearing pushes harder, tall reaches a higher pedal speed', setupEffects({ ...DEFAULT_SETUP, gear: 'short' }, 'dry').pedalForce > 1 && setupEffects({ ...DEFAULT_SETUP, gear: 'tall' }, 'dry').pedalTop > 1);

// Runs: the best AI profile of a seed, one change at a time.
function run(seed: number, cond: 'dry' | 'wet', s: BikeSetup): { time: number; trace: string } {
  const tr = new Track(seed, cond);
  const p = makeAiProfiles(seed, 4)[0];
  const sim = new BikeSim(tr, 'race');
  sim.setup = s;
  sim.placeAt(tr.startS, 0, 0);
  const ai = new AiController(tr, sim, p);
  let t = 0;
  let h = 0;
  let k = 0;
  while (t < 480 && !sim.finished) {
    sim.step(ai.update(1 / 120), 1 / 120, false);
    t += 1 / 120;
    sim.events.length = 0;
    if (++k % 60 === 0) h = (Math.imul(h ^ Math.round(sim.pos.x * 1000), 16777619) ^ Math.round(sim.pos.z * 1000)) >>> 0;
  }
  return { time: sim.finished ? t + sim.penalty : Infinity, trace: h.toString(16) };
}
const SEED = 4242;
const base = { dry: run(SEED, 'dry', DEFAULT_SETUP), wet: run(SEED, 'wet', DEFAULT_SETUP) };
check('the base runs finish', Number.isFinite(base.dry.time) && Number.isFinite(base.wet.time), `dry ${base.dry.time.toFixed(2)} s, wet ${base.wet.time.toFixed(2)} s`);
check('the wet is slower than the dry, but sensible (at most 20 % slower)', base.wet.time > base.dry.time + 5 && base.wet.time < base.dry.time * 1.2);
const wet2 = run(SEED, 'wet', DEFAULT_SETUP);
check('a wet run is deterministic (the same path twice)', wet2.trace === base.wet.trace && wet2.time === base.wet.time);
const changes: BikeSetup[] = [
  { ...DEFAULT_SETUP, tyre: 'mud' },
  { ...DEFAULT_SETUP, pressure: 'low' },
  { ...DEFAULT_SETUP, pressure: 'high' },
  { ...DEFAULT_SETUP, susp: 'soft' },
  { ...DEFAULT_SETUP, susp: 'firm' },
  { ...DEFAULT_SETUP, gear: 'short' },
  { ...DEFAULT_SETUP, gear: 'tall' },
];
const lines: string[] = [];
let allBounded = true;
let anyVisible = false;
for (const s of changes) {
  for (const c of ['dry', 'wet'] as const) {
    const r = run(SEED, c, s);
    const d = r.time - base[c].time;
    lines.push(`${setupCode(s)} ${c} ${d >= 0 ? '+' : ''}${d.toFixed(2)}`);
    if (!Number.isFinite(r.time) || Math.abs(d) > base[c].time * 0.045) allBounded = false;
    if (Math.abs(d) > 0.2) anyVisible = true;
  }
}
check('one change moves the time by at most 4.5 %', allBounded, lines.join(', '));
check('setup changes show in the times', anyVisible);
const mudWet = run(SEED, 'wet', { ...DEFAULT_SETUP, tyre: 'mud' }).time;
const mudDry = run(SEED, 'dry', { ...DEFAULT_SETUP, tyre: 'mud' }).time;
check('mud tyres are faster in the wet and slower in the dry', mudWet < base.wet.time - 1 && mudDry > base.dry.time + 1, `wet ${(mudWet - base.wet.time).toFixed(2)} s, dry ${(mudDry - base.dry.time).toFixed(2)} s`);

// Gearing sweep (bounds): the effect of the gearing on a run stays modest (at most 1.5 %), and no gearing wins on every
// seed: the best of short, medium and tall changes with the seed. (tools/gearscan.ts has the wider sweep.)
{
  const seeds = [12345, 777, 2, 99, 31337, 8080];
  let worstGear = 0;
  const best = new Set<string>();
  const rows: string[] = [];
  for (const seed of seeds) {
    const m = run(seed, 'dry', DEFAULT_SETUP).time;
    const t: Record<string, number> = { mid: m };
    for (const g of ['short', 'tall'] as const) {
      t[g] = run(seed, 'dry', { ...DEFAULT_SETUP, gear: g }).time;
      worstGear = Math.max(worstGear, (Math.abs(t[g] - m) / m) * 100);
    }
    const win = Object.entries(t).sort((a, b) => a[1] - b[1])[0][0];
    best.add(win);
    rows.push(`${seed}:${win} (short ${(((t.short - m) / m) * 100).toFixed(2)} %, tall ${(((t.tall - m) / m) * 100).toFixed(2)} %)`);
  }
  check('the gearing moves a run by at most 1.5 %', worstGear <= 1.5, `${worstGear.toFixed(2)} %`);
  check('no gearing wins on every seed', best.size >= 2, rows.join('; '));
}

if (fails) {
  console.log(`\n${fails} FAILED`);
  process.exit(1);
}
console.log('\nsetup: all passed');
