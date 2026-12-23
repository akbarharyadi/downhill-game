// Run: npx tsx src/race/link.test.ts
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

const L = await import('./link');
const { GhostRecorder, GhostPlayer, toBase64 } = await import('./ghost');
const { emptyPose } = await import('../physics/bike');
const { TRACK_GEN } = await import('../track/version');

let fails = 0;
function check(name: string, ok: boolean) {
  if (!ok) fails++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`);
}
async function rejects(name: string, f: () => Promise<unknown>) {
  try {
    await f();
    check(name, false);
  } catch (e) {
    check(name, e instanceof L.ChallengeError && e.message.length > 10);
  }
}

// A 3.5 minute run with a wobbling path (the worst case for the compressor is noise, so some is added).
const SEED = 3814535543;
function makeRun(seconds = 210, noise = 1) {
  const rec = new GhostRecorder(10);
  const p = emptyPose();
  let seed = 7;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296 - 0.5);
  for (let i = 0; i < seconds * 10; i++) {
    const t = i / 10;
    p.x = 100 + Math.sin(t / 9) * 60 + t * 3 + rnd() * 0.1 * noise;
    p.z = -t * 14 + Math.cos(t / 5) * 8 + rnd() * 0.1 * noise;
    p.y = 400 - t * 2.3 + Math.sin(t * 3) * 0.2 * noise;
    p.yaw = Math.sin(t / 7) * 1.2;
    p.pitch = -0.2 + Math.sin(t * 2) * 0.05 + rnd() * 0.02 * noise;
    p.roll = Math.sin(t / 3) * 0.3;
    p.s = t * 14;
    p.speed = 12 + Math.sin(t / 4) * 4;
    p.grounded = Math.sin(t * 5) > -0.9;
    rec.push(t, p);
  }
  return rec.finish({ seed: SEED, name: 'Tester', time: seconds - 0.1, splits: [40.1, 80.2, 120.3, 160.4], trap: 17.4, ai: false });
}
const run = makeRun();
const { DEFAULT_SETUP, parseSetupCode, setupCode } = await import('../physics/setup');
const ch = { seed: SEED, mode: 'race' as const, day: '2026-12-23', condition: 'dry' as 'dry' | 'damp' | 'wet', assisted: false, setup: { ...DEFAULT_SETUP }, wear: 0, run };

const enc = await L.encodeChallenge(ch);
check('a 3.5 minute run fits a link of at most 8000 characters', !!enc && enc.fragment.length <= 8000);
console.log(`     link ${enc?.fragment.length} chars, every ${enc?.thin}th sample`);
const dec = await L.decodeChallenge(enc!.fragment);
check('round trip: seed, day, name, time, splits, trap', dec.seed === SEED && dec.day === '2026-12-23' && dec.run.name === 'Tester' && Math.abs(dec.run.time - run.time) < 0.01 && dec.run.splits.length === 4 && Math.abs(dec.run.splits[2] - 120.3) < 0.01 && Math.abs(dec.run.trap - 17.4) < 0.01);
check('round trip: not assisted', dec.assisted === false && !dec.run.as);
// The thinned ghost follows the original path.
const a = new GhostPlayer(run);
const b = new GhostPlayer(dec.run);
const pa = emptyPose();
const pb = emptyPose();
let worst = 0;
for (let t = 0; t < run.time; t += 0.37) {
  a.sample(t, pa);
  b.sample(t, pb);
  worst = Math.max(worst, Math.hypot(pa.x - pb.x, pa.z - pb.z));
}
console.log(`     worst path error ${worst.toFixed(2)} m`);
check('the thinned ghost stays within 6 m of the recorded path', worst < 6);
check('the thinned ghost lasts as long as the run', Math.abs(b.duration - a.duration) < 0.5);

// Assisted flag.
const encA = await L.encodeChallenge({ ...ch, assisted: true });
check('the assisted flag survives', (await L.decodeChallenge(encA!.fragment)).assisted === true);

// A run that cannot fit: a link is refused and the file keeps everything.
const long = makeRun(900, 40);
check('too long for a link gives null', (await L.encodeChallenge({ ...ch, run: long }, 1500)) === null);
const file = await L.encodeChallengeFile(ch);
const fromFile = await L.decodeChallengeFile(file);
check('file round trip keeps every sample', fromFile.run.n === run.n && fromFile.seed === SEED);

// Bad links are refused with a readable message.
const f = enc!.fragment;
await rejects('empty link', () => L.decodeChallenge(''));
await rejects('not base64url', () => L.decodeChallenge('!!!!' + f.slice(4)));
await rejects('base64 with + and /', () => L.decodeChallenge(f.slice(0, 20) + '+/+/' + f.slice(24)));
await rejects('truncated', () => L.decodeChallenge(f.slice(0, Math.floor(f.length / 2))));
await rejects('one character changed in the middle', () => L.decodeChallenge(f.slice(0, 200) + (f[200] === 'A' ? 'B' : 'A') + f.slice(201)));
await rejects('too long', () => L.decodeChallenge('A'.repeat(20000)));
await rejects('plain text', () => L.decodeChallenge('hello world this is not a link'));
// A valid gzip that is not ours, and a bomb.
const enc8 = new TextEncoder();
await rejects('gzip of text', async () => L.decodeChallenge(L.toBase64Url(await L.gzip(enc8.encode('just some words here, nothing else')))));
await rejects('gzip bomb', async () => L.decodeChallenge(L.toBase64Url(await L.gzip(new Uint8Array(5_000_000)))));
// Forged headers: build a container by hand.
async function forged(over: Record<string, unknown>, bodyN?: number, version = 3) {
  const meta = { g: TRACK_GEN, k: 'dry', ...(version >= 3 ? { su: 'DMBM' } : {}), s: 5, m: 'race', n: 'X', t: 200, sp: [50, 100], tr: 10, a: 0, r: 10, c: 2000, x: 0, y: 0, z: 0, ...over };
  const head = enc8.encode(JSON.stringify(meta));
  const body = new Uint8Array((bodyN ?? (meta.c as number)) * 17);
  const raw = new Uint8Array(5 + head.length + body.length);
  raw.set([0x44, 0x4c, version, head.length & 255, head.length >> 8], 0);
  raw.set(head, 5);
  raw.set(body, 5 + head.length);
  return L.toBase64Url(await L.gzip(raw));
}
check('the forged builder makes a good link when nothing is wrong', !!(await L.decodeChallenge(await forged({}))));
await rejects('seed is not an integer', async () => L.decodeChallenge(await forged({ s: 1.5 })));
await rejects('seed too large', async () => L.decodeChallenge(await forged({ s: 2 ** 33 })));
await rejects('time is NaN-like', async () => L.decodeChallenge(await forged({ t: 'fast' })));
await rejects('time too short', async () => L.decodeChallenge(await forged({ t: 3 })));
await rejects('time too long', async () => L.decodeChallenge(await forged({ t: 99999 })));
await rejects('too many splits', async () => L.decodeChallenge(await forged({ sp: new Array(40).fill(10) })));
await rejects('split is a string', async () => L.decodeChallenge(await forged({ sp: [1, 'x'] })));
await rejects('rate zero', async () => L.decodeChallenge(await forged({ r: 0 })));
await rejects('sample count does not match the data', async () => L.decodeChallenge(await forged({ c: 2000 }, 1999)));
await rejects('sample count huge', async () => L.decodeChallenge(await forged({ c: 10 ** 9 }, 10)));
await rejects('ghost shorter than the time', async () => L.decodeChallenge(await forged({ c: 100 })));
await rejects('position far outside the world', async () => L.decodeChallenge(await forged({ x: 1e9 })));
await rejects('unknown mode', async () => L.decodeChallenge(await forged({ m: 'jam' })));
await rejects('bad day', async () => L.decodeChallenge(await forged({ d: '2026-99-99' })));
await rejects('day does not match the seed', async () => L.decodeChallenge(await forged({ d: '2026-12-23' })));
check('day that matches the seed is accepted', (await L.decodeChallenge(await forged({ s: SEED, d: '2026-12-23' }))).day === '2026-12-23');
await rejects('splits not increasing', async () => L.decodeChallenge(await forged({ sp: [100, 50] })));
await rejects('splits equal', async () => L.decodeChallenge(await forged({ sp: [50, 50] })));
await rejects('split beyond the time', async () => L.decodeChallenge(await forged({ sp: [50, 250] })));
check('a missing split (-1) is allowed', (await L.decodeChallenge(await forged({ sp: [50, -1, 100] }))).run.splits.length === 3);
await rejects('bad assisted value', async () => L.decodeChallenge(await forged({ a: 'yes' })));
// Generator version, link version and condition.
const oldMsg = (e: unknown) => e instanceof L.ChallengeError && /older course/.test(e.message);
const failsWith = async (f: () => Promise<unknown>, test: (e: unknown) => boolean) => {
  try {
    await f();
    return false;
  } catch (e) {
    return test(e);
  }
};
check('a link of the first version gets the older-course message', await failsWith(async () => L.decodeChallenge(await forged({}, undefined, 1)), oldMsg));
check('a link of an older generator version gets the older-course message', await failsWith(async () => L.decodeChallenge(await forged({ g: TRACK_GEN - 1 })), oldMsg));
check('a link without a generator version gets the older-course message', await failsWith(async () => L.decodeChallenge(await forged({ g: undefined })), oldMsg));
check('a link of a newer generator version says so', await failsWith(async () => L.decodeChallenge(await forged({ g: TRACK_GEN + 1 })), (e) => e instanceof L.ChallengeError && /newer version/.test(e.message)));
check('a file of the first version gets the older-course message', await failsWith(async () => L.decodeChallengeFile(JSON.stringify({ app: 'downhill', kind: 'challenge', v: 1, c: await forged({}, undefined, 1) })), oldMsg));
check('the condition round trips (damp)', (await L.decodeChallenge((await L.encodeChallenge({ ...ch, condition: 'damp' }))!.fragment)).condition === 'damp');
check('the condition round trips (dry, file)', (await L.decodeChallengeFile(await L.encodeChallengeFile(ch))).condition === 'dry');
await rejects('a bad condition', async () => L.decodeChallenge(await forged({ k: 'snow' })));
check('the condition round trips (wet)', (await L.decodeChallenge((await L.encodeChallenge({ ...ch, condition: 'wet' }))!.fragment)).condition === 'wet');
await rejects('wet in a version 2 link (version 2 had no wet)', async () => L.decodeChallenge(await forged({ k: 'wet' }, undefined, 2)));
// Bike setup and wear (version 3).
{
  const mud = parseSetupCode('MLSS')!;
  const d1 = await L.decodeChallenge((await L.encodeChallenge({ ...ch, setup: mud, wear: 0.437 }))!.fragment);
  check('the setup round trips', setupCode(d1.setup) === 'MLSS' && d1.run.su === 'MLSS');
  check('the wear round trips (2 decimals)', Math.abs(d1.wear - 0.44) < 1e-9);
  const d2 = await L.decodeChallengeFile(await L.encodeChallengeFile({ ...ch, setup: parseSetupCode('DHFT')! }));
  check('the setup round trips in a file', setupCode(d2.setup) === 'DHFT' && d2.wear === 0);
  const v2 = await L.decodeChallenge(await forged({}, undefined, 2));
  check('a version 2 link opens with the default setup and no wear', setupCode(v2.setup) === 'DMBM' && v2.wear === 0);
  await rejects('version 3 without a setup', async () => L.decodeChallenge(await forged({ su: undefined })));
  await rejects('a bad setup code', async () => L.decodeChallenge(await forged({ su: 'XXXX' })));
  await rejects('a setup code with extra letters', async () => L.decodeChallenge(await forged({ su: 'DMBMM' })));
  await rejects('a setup that is not a string', async () => L.decodeChallenge(await forged({ su: 7 })));
  await rejects('wear above 1', async () => L.decodeChallenge(await forged({ w: 1.5 })));
  await rejects('wear not a number', async () => L.decodeChallenge(await forged({ w: 'deep' })));
  await rejects('a version 2 link with a setup field', async () => L.decodeChallenge(await forged({ su: 'DMBM' }, undefined, 2)));
  const nv = (e: unknown) => e instanceof L.ChallengeError && /newer version/.test(e.message);
  check('a link of version 4 says to reload', await failsWith(async () => L.decodeChallenge(await forged({}, undefined, 4)), nv));
}
await rejects('a missing condition', async () => L.decodeChallenge(await forged({ k: undefined })));
check('the decoded ghost has the generator version', dec.run.g === TRACK_GEN);
// A name with markup or control characters is cleaned.
const nm = await L.decodeChallenge(await forged({ n: '<i>\u0007"Bob&' }));
check('the name is cleaned and cut to 16 characters', !/[<>&"'\u0007]/.test(nm.run.name) && nm.run.name.length <= 16 && nm.run.name.includes('Bob'));
const nm2 = await L.decodeChallenge(await forged({ n: 'Bo\u200bb\u00adby\u202e\u2060\ufeff\u0085' }));
check('zero-width, soft hyphen, direction and control characters are stripped', nm2.run.name === 'Bobby');
// Result line: a tie is a tie when the shown times are the same.
check('win', L.challengeResultLine(199.5, 200, 'Ann') === 'You beat Ann by 0.50 s.');
check('lose', L.challengeResultLine(201.25, 200, 'Ann') === 'Ann is 1.25 s faster.');
check('same time is a tie', L.challengeResultLine(200, 200, 'Ann') === 'A tie with Ann.');
check('a tie within the shown rounding (0.004 s) is a tie', L.challengeResultLine(199.996, 200, 'Ann') === 'A tie with Ann.' && L.challengeResultLine(200.004, 200, 'Ann') === 'A tie with Ann.');
check('0.01 s is not a tie', L.challengeResultLine(199.99, 200, 'Ann') === 'You beat Ann by 0.01 s.');
// Files.
await rejects('file: not JSON', () => L.decodeChallengeFile('not json'));
await rejects('file: wrong kind', () => L.decodeChallengeFile('{"app":"other"}'));
await rejects('file: huge', () => L.decodeChallengeFile('x'.repeat(500000)));
check('hash parsing', L.challengeFromHash('#c=abc') === 'abc' && L.challengeFromHash('#x=1') === null && L.challengeFromHash('') === null);
check('url keeps the page and replaces the old fragment', L.challengeUrl('https://a.b/c/?x=1#old', 'zzz') === 'https://a.b/c/?x=1#c=zzz');
void toBase64;

if (fails) {
  console.log(`\n${fails} FAILED`);
  process.exit(1);
}
console.log('\nall ok');
