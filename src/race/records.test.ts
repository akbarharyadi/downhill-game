// Run: npx tsx src/race/records.test.ts
export {};
// Records in localStorage: damaged and forged values are rejected and removed.
const store = new Map<string, string>();
(globalThis as unknown as { localStorage: Storage }).localStorage = {
  getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
  setItem: (k: string, v: string) => void store.set(k, String(v)),
  removeItem: (k: string) => void store.delete(k),
  clear: () => store.clear(),
  key: (i: number) => [...store.keys()][i] ?? null,
  get length() {
    return store.size;
  },
} as Storage;

const { isGhostRun, GhostPlayer, GhostRecorder } = await import('./ghost');
const { loadHotSeat, loadPb, offerHotSeat, savePbIfBetter, discardRecord } = await import('./records');
const { emptyPose } = await import('../physics/bike');
const { TRACK_GEN } = await import('../track/version');

let fails = 0;
function check(name: string, ok: boolean) {
  if (!ok) fails++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`);
}

const SEED = 4242;
function run(time: number, seed = SEED) {
  const rec = new GhostRecorder(10);
  const p = emptyPose();
  for (let i = 0; i < 40; i++) {
    p.x = i;
    rec.push(i / 10, p);
  }
  return rec.finish({ seed, name: 'Me', time, splits: [50, 100], trap: 20, ai: false });
}

const good = run(205);
check('a good record is a ghost run', isGhostRun(good, SEED));
check('a good record plays', new GhostPlayer(good).length > 2);
check('base64 with bad characters is not a ghost run', !isGhostRun({ ...good, data: '!!!!' + good.data.slice(4) }, SEED));
check('base64 with a bad length is not a ghost run', !isGhostRun({ ...good, data: good.data.slice(1) }, SEED));
check('data much shorter than n is not a ghost run', !isGhostRun({ ...good, data: good.data.slice(0, 8) }, SEED));
check('a huge n is not a ghost run', !isGhostRun({ ...good, n: 1e9 }, SEED));

// A damaged PB: removed, and no throw.
store.set(`downhill.pb.g${TRACK_GEN}.${SEED}`, JSON.stringify({ ...good, data: '@@@@' }));
check('a damaged PB loads as none', loadPb(SEED) === null);
check('a damaged PB is removed', !store.has(`downhill.pb.g${TRACK_GEN}.${SEED}`));
store.set(`downhill.pb.g${TRACK_GEN}.${SEED}`, '{not json');
check('a PB that is not JSON loads as none and is removed', loadPb(SEED) === null && !store.has(`downhill.pb.g${TRACK_GEN}.${SEED}`));

// PB and hot seat times.
check('a PB with time 0 is not stored', !savePbIfBetter(run(0)) && loadPb(SEED) === null);
check('a good PB is stored', savePbIfBetter(run(205)) && loadPb(SEED)?.time === 205);
check('a slower PB is not stored', !savePbIfBetter(run(210)));
check('a hot seat with time 0 is refused', !offerHotSeat(SEED, { name: 'X', time: 0, splits: [1], ai: false, ghost: null }));
check('a hot seat with a negative time is refused', !offerHotSeat(SEED, { name: 'X', time: -5, splits: [], ai: false, ghost: null }) && loadHotSeat(SEED) === null);
check('a good hot seat is stored', offerHotSeat(SEED, { name: 'Y', time: 200, splits: [50, 100], ai: false, ghost: null }) && loadHotSeat(SEED)?.time === 200);
store.set(`downhill.hotseat.g${TRACK_GEN}.${SEED}`, JSON.stringify({ name: 'Z', time: 0, splits: [], ai: false, ghost: null }));
check('a stored hot seat with time 0 loads as none and is removed', loadHotSeat(SEED) === null && !store.has(`downhill.hotseat.g${TRACK_GEN}.${SEED}`));
store.set(`downhill.hotseat.g${TRACK_GEN}.${SEED}`, JSON.stringify({ name: 'Z', time: 200, splits: [50, 'x', 150], ai: true, ghost: { ...good, data: '@@@@' } }));
const hs = loadHotSeat(SEED);
check('a hot seat with a bad split keeps the split indices', hs?.splits.length === 3 && hs.splits[1] === -1 && hs.splits[2] === 150);
check('a hot seat with a damaged ghost loads without the ghost', hs !== null && hs.ghost === null);

// Remove a damaged ghost that was found when it was played.
store.set(`downhill.pb.g${TRACK_GEN}.${SEED}`, JSON.stringify(good));
discardRecord(SEED, good);
check('discardRecord removes the PB with that ghost', !store.has(`downhill.pb.g${TRACK_GEN}.${SEED}`));

// Generator version: records and ghosts of an older version are never used.
check('a ghost carries the generator version', good.g === TRACK_GEN);
check('a ghost of another generator version is not a ghost run', !isGhostRun({ ...good, g: TRACK_GEN - 1 }, SEED) && !isGhostRun({ ...good, g: undefined }, SEED));
store.clear();
store.set(`downhill.pb.${SEED}`, JSON.stringify({ ...good, g: undefined }));
store.set(`downhill.pba.${SEED}`, JSON.stringify({ ...good, g: undefined }));
store.set(`downhill.hotseat.${SEED}`, JSON.stringify({ name: 'Old', time: 150, splits: [], ai: false, ghost: null }));
store.set('downhill.ghostSeeds', JSON.stringify([SEED]));
check('an old-format PB is not loaded', loadPb(SEED) === null && loadPb(SEED, true) === null);
check('an old-format hot seat is not loaded', loadHotSeat(SEED) === null);
check('a PB of the old format is not "beaten": the first new run is a new best', savePbIfBetter(run(300)) && loadPb(SEED)?.time === 300);
check('the old keys are removed on the first save', !store.has(`downhill.pb.${SEED}`) && !store.has(`downhill.pba.${SEED}`) && !store.has(`downhill.hotseat.${SEED}`) && !store.has('downhill.ghostSeeds'));
check('new keys have the version', store.has(`downhill.pb.g${TRACK_GEN}.${SEED}`));
store.set(`downhill.hotseat.g${TRACK_GEN}.${SEED}`, JSON.stringify({ name: 'New', time: 250, splits: [], ai: false, ghost: { ...good, g: TRACK_GEN - 1 } }));
check('a hot seat ghost of an older version is dropped', loadHotSeat(SEED)?.ghost === null && loadHotSeat(SEED)?.time === 250);

console.log(fails ? `${fails} FAILED` : 'all passed');
process.exit(fails ? 1 : 0);
