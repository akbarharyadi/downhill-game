// Run: npx tsx src/race/assist.test.ts
export {};
const store = new Map<string, string>();
(globalThis as unknown as { localStorage: Storage }).localStorage = {
  getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
  setItem: (k: string, v: string) => void store.set(k, String(v)),
  removeItem: (k: string) => void store.delete(k),
  clear: () => store.clear(),
  key: () => null,
  length: 0,
} as Storage;

const A = await import('./assist');
const { GhostRecorder, isGhostRun } = await import('./ghost');
const R = await import('./records');
const { emptyPose, BikeSim } = await import('../physics/bike');
const { Track } = await import('../track/track');
const { emptyInput } = await import('../input/types');

let fails = 0;
function check(name: string, ok: boolean) {
  if (!ok) fails++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`);
}

// Presets and flags.
check('Pro has no assists, Easy has all', !A.isAssisted(A.PRESETS.pro) && A.isAssisted(A.PRESETS.easy) && A.assistCode(A.PRESETS.easy) === 'BPS');
check('Normal only warns: the run is not assisted', !A.isAssisted(A.PRESETS.normal) && A.PRESETS.normal.warn);
check('the wash-out warning alone never marks a run', !A.isAssisted({ brake: false, warn: true, pump: false, steer: false }));
check('presetOf finds presets and custom mixes', A.presetOf(A.PRESETS.easy) === 'easy' && A.presetOf({ ...A.PRESETS.pro, pump: true }) === null);
check('parseAssists ignores junk', JSON.stringify(A.parseAssists({ brake: 'yes', pump: 1, steer: true })) === JSON.stringify({ brake: false, warn: true, pump: false, steer: true }) && !A.parseAssists(null).steer);

// Records: separate ladders.
function run(time: number, as?: string, seed = 99) {
  const rec = new GhostRecorder(10);
  const p = emptyPose();
  for (let i = 0; i < 40; i++) {
    p.x = i;
    rec.push(i / 10, p);
  }
  return rec.finish({ seed, name: 'T', time, splits: [10, 20], trap: 10, ai: false, ...(as ? { as } : {}) });
}
check('an unassisted PB is saved', R.savePbIfBetter(run(200)) && R.loadPb(99)!.time === 200);
check('a faster assisted run does not replace it', R.savePbIfBetter(run(150, 'BPS')) && R.loadPb(99)!.time === 200 && R.loadPb(99, true)!.time === 150);
check('the assisted record keeps the flag', R.loadPb(99, true)!.as === 'BPS' && R.loadPb(99)!.as === undefined);
check('a slower assisted run does not replace the assisted record', !R.savePbIfBetter(run(170, 'S')) && R.loadPb(99, true)!.time === 150);
check('a faster unassisted run replaces only the unassisted PB', R.savePbIfBetter(run(190)) && R.loadPb(99)!.time === 190 && R.loadPb(99, true)!.time === 150);
check('the assist code is checked when a record is read', !isGhostRun({ ...run(100), as: 'XYZ' }, 99) && isGhostRun({ ...run(100), as: 'BP' }, 99));

// The assists on a real track: they change the controls and keep the rider on the trail.
const tr = new Track(12345);
function ride(a: ReturnType<typeof A.parseAssists>, seconds = 60) {
  const sim = new BikeSim(tr, 'race');
  sim.placeAt(tr.startS, 0, 0);
  let crashes = 0;
  let over = 0;
  for (let i = 0; i < seconds * 120; i++) {
    const inp = emptyInput();
    inp.pedal = 1;
    const out = A.applyAssists(a, inp, sim, tr);
    sim.step(out, 1 / 120, false);
    for (const e of sim.events) if (e.type === 'crash') crashes++;
    sim.events.length = 0;
    over = Math.max(over, Math.abs(sim.d));
    if (sim.finished) break;
  }
  return { s: sim.s - tr.startS, crashes, over, resets: sim.stats.resets };
}
const none = ride(A.PRESETS.pro);
const easy = ride(A.PRESETS.easy);
console.log(`     no assists: ${JSON.stringify(none)}\n     easy:       ${JSON.stringify(easy)}`);
check('with all assists a pedal-only rider goes further, with fewer crashes or resets', easy.s > none.s && easy.crashes + easy.resets <= none.crashes + none.resets);
const inp = emptyInput();
const sim = new BikeSim(tr, 'race');
sim.placeAt(tr.startS, 0, 5);
check('no assist leaves the input untouched', A.applyAssists(A.PRESETS.pro, inp, sim, tr) === inp);

// Auto-pump holds from the same slope the sim counts as a pump, and a release never causes a take-off.
check('the auto-pump slope is the sim slope', A.PUMP_SLOPE === 0.05);
for (const seed of [12345, 777, 4242]) {
  const t2 = new Track(seed);
  const sim2 = new BikeSim(t2, 'race');
  const probe = new BikeSim(t2, 'race');
  sim2.placeAt(t2.startS, 0, 0);
  const pumpOnly = { brake: false, warn: false, pump: true, steer: false };
  let prev = false;
  let caused = 0;
  for (let i = 0; i < 200 * 120 && !sim2.finished; i++) {
    const inp2 = emptyInput();
    inp2.pedal = 1;
    const out = A.applyAssists(pumpOnly, inp2, sim2, t2);
    const releasing = prev && !out.jump && sim2.grounded;
    if (releasing) {
      probe.copyFrom(sim2);
      probe.step({ ...out, jump: true }, 1 / 120, false);
    }
    sim2.step(out, 1 / 120, false);
    if (releasing && !sim2.grounded && probe.grounded) caused++;
    sim2.events.length = 0;
    prev = out.jump;
  }
  check(`seed ${seed}: no take-off is caused by an auto-pump release`, caused === 0);
}

if (fails) {
  console.log(`\n${fails} FAILED`);
  process.exit(1);
}
console.log('\nall ok');
