// Run: npx tsx src/replay/buffer.test.ts
// Replay buffer: encode, decode and read back a recorded run (poses, bike parts, crash frames), the size per minute,
// the limit, and rejection of damaged bytes.
import { emptyPose, type RiderPose } from '../physics/bike';
import { emptyBikeState } from '../render/bikeRig';
import { emptyCrashFrame } from '../motion/crash';
import { BN, CRASH, RN } from '../motion/ragdoll';
import { decodeReplay, emptyReplayFrame, encodeReplay, MAX_SECONDS, RATE, ReplayRecorder, RiderTrackReader, SAMPLE, VERSION } from './buffer';

let fails = 0;
function check(name: string, ok: boolean, extra = '') {
  if (!ok) fails++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name} ${ok ? '' : extra}`);
}

/** A made-up run: down a slope, a jump at 20 s, a crash at 40 s (2 s). */
function poseAt(t: number, out: RiderPose): RiderPose {
  out.x = 100 + Math.sin(t * 0.2) * 30;
  out.y = 500 - t * 2.1;
  out.z = -t * 12;
  out.yaw = (t * 0.37) % (Math.PI * 2) - Math.PI;
  out.pitch = -0.2 + 0.05 * Math.sin(t * 3);
  out.roll = 0.3 * Math.sin(t);
  out.flip = 0;
  out.spin = t > 20 && t < 21 ? 0.4 * Math.sin((t - 20) * Math.PI) : 0;
  out.speed = 12 + 3 * Math.sin(t * 0.5);
  out.s = t * 12.1;
  out.grounded = !(t > 20 && t < 21);
  out.crash = t >= 40 && t < 42 ? t - 40 + 0.001 : 0;
  out.crashKind = out.crash > 0 ? CRASH.otb : 0;
  out.foot = t > 30 && t < 30.4 ? (t - 30) / 0.4 : 0;
  out.ghost = t >= 42 && t < 43.6;
  return out;
}

const rec = new ReplayRecorder(4242, 'race');
const info = { id: 'me', name: 'Tester', slot: 0, ghost: false, local: true };
const p = emptyPose();
const bike = emptyBikeState();
const crash = emptyCrashFrame();
const duration = 60;
for (let t = 0; t <= duration + 1e-9; t += 1 / 120) {
  if (!rec.due(t)) continue;
  poseAt(t, p);
  bike.travelF = 0.05 + 0.03 * Math.sin(t * 7);
  bike.travelR = 0.06 + 0.04 * Math.sin(t * 5);
  bike.crank = -t * 4;
  bike.chain = t * 0.3;
  bike.squashF = 0.008;
  bike.squashR = 0.01;
  bike.cage = 0.1 * Math.sin(t * 9);
  let cf = null;
  if (p.crash > 0) {
    for (let i = 0; i < RN * 3; i++) crash.rider[i] = [p.x, p.y, p.z][i % 3] + Math.sin(i + t) * 0.8;
    for (let i = 0; i < BN * 3; i++) crash.bike[i] = [p.x, p.y, p.z][i % 3] + Math.cos(i + t) * 0.7;
    crash.getup = Math.max(0, (p.crash - 1.2) / 0.8);
    crash.kind = CRASH.otb;
    cf = crash;
  }
  rec.add(info, p, bike, cf, t < 30 ? 'helmet' : 'chase');
  rec.done();
}
check('30 samples a second', rec.samples === duration * RATE + 1, `${rec.samples}`);
const perMinute = rec.bytes;
check('one rider is under 100 KB a minute', perMinute < 100 * 1024, `${(perMinute / 1024).toFixed(0)} KB`);
console.log(`     ${(perMinute / 1024).toFixed(0)} KB a minute (${SAMPLE} bytes a sample + crash frames); a 3.5 minute run with 4 riders: ${((perMinute * 3.5 * 4) / 1024 / 1024).toFixed(2)} MB`);

const data = rec.finish();
const bytes = encodeReplay(data);
const back = decodeReplay(bytes);
check('encode/decode keeps the riders and sizes', back.riders.length === 1 && back.riders[0].samples.byteLength === data.riders[0].samples.byteLength && back.riders[0].crashes.byteLength === data.riders[0].crashes.byteLength);
check('encode/decode keeps the header', back.seed === 4242 && back.mode === 'race' && back.version === VERSION);

const rd = new RiderTrackReader(back.riders[0].info, back.riders[0].samples, back.riders[0].crashes);
check('duration', Math.abs(rd.duration - duration) < 0.05, `${rd.duration}`);
const f = emptyReplayFrame();
const want = emptyPose();
let worstPos = 0;
let worstAng = 0;
for (let t = 0.013; t < duration; t += 0.37) {
  rd.sample(t, f);
  poseAt(t, want);
  // Between samples the reader interpolates: compare with the true path at sample times only for exactness.
  const ts = Math.round(t * RATE) / RATE;
  rd.sample(ts, f);
  poseAt(ts, want);
  worstPos = Math.max(worstPos, Math.hypot(f.pose.x - want.x, f.pose.y - want.y, f.pose.z - want.z));
  const dy = Math.abs(Math.atan2(Math.sin(f.pose.yaw - want.yaw), Math.cos(f.pose.yaw - want.yaw)));
  worstAng = Math.max(worstAng, dy, Math.abs(f.pose.pitch - want.pitch), Math.abs(f.pose.roll - want.roll));
}
check('positions within 1 cm at the samples (times are whole ms)', worstPos < 0.01, `${worstPos}`);
check('angles within 0.001 rad', worstAng < 0.001, `${worstAng}`);
rd.sample(20.5, f);
check('in the air at 20.5 s', !f.pose.grounded);
rd.sample(25, f);
check('bike state comes back', !!f.bike && Math.abs(f.bike.travelF - (0.05 + 0.03 * Math.sin(25 * 7))) < 0.002 && Math.abs(f.bike.cage - 0.1 * Math.sin(25 * 9)) < 0.01, JSON.stringify(f.bike));
check('camera of the local rider', f.camera === 'helmet');
rd.sample(35, f);
check('camera changes', f.camera === 'chase');
rd.sample(39.5, f);
check('no crash frame before the crash', f.crash === null && f.pose.crash === 0);
rd.sample(41, f);
poseAt(41, want);
const expect = want.x + Math.sin(0 + 41) * 0.8;
check('crash frame comes back (cm)', !!f.crash && Math.abs(f.crash.rider[0] - expect) < 0.011 && f.crash.kind === CRASH.otb, `${f.crash?.rider[0]} vs ${expect}`);
check('crash time and kind', Math.abs(f.pose.crash - 1.001) < 0.03 && f.pose.crashKind === CRASH.otb, `${f.pose.crash}`);
rd.sample(41.9, f);
check('get-up progress', !!f.crash && Math.abs(f.crash.getup - (41.9 - 40 + 0.001 - 1.2) / 0.8) < 0.02, `${f.crash?.getup}`);
rd.sample(42.5, f);
check('crash over, ghost flag', f.crash === null && f.pose.crash === 0 && f.pose.ghost);
rd.sample(-5, f);
check('before the start: first sample', Math.abs(f.pose.z) < 1e-3);
rd.sample(1e6, f);
check('after the end: last sample', Math.abs(f.pose.z + duration * 12) < 0.01);

// Damaged bytes are refused.
const bad = bytes.slice();
bad[0] ^= 0xff;
let threw = false;
try {
  decodeReplay(bad);
} catch {
  threw = true;
}
check('bad magic is refused', threw);
threw = false;
try {
  decodeReplay(bytes.slice(0, bytes.length - 10));
} catch {
  threw = true;
}
check('truncated bytes are refused', threw);

// The limit: a recorder stops at MAX_SECONDS and says so.
{
  const r = new ReplayRecorder(1, 'race');
  const q = emptyPose();
  let n = 0;
  for (let t = 0; t < MAX_SECONDS + 5; t += 1 / RATE) {
    if (!r.due(t)) continue;
    r.add(info, q, null, null, null);
    r.done();
    n++;
  }
  check('the recorder stops at its limit', r.full && r.bytes <= MAX_SECONDS * RATE * SAMPLE, `${r.bytes}`);
  void n;
}

// A rider that joins late gets padding, so all riders share the sample times.
{
  const r = new ReplayRecorder(1, 'race');
  const q = emptyPose();
  for (let k = 0; k < 10; k++) {
    r.due(k / RATE);
    r.add(info, q, null, null, null);
    if (k >= 5) r.add({ ...info, id: 'late' }, q, null, null, null);
    r.done();
  }
  const d = r.finish();
  check('late rider padded to the same length', d.riders.length === 2 && d.riders[0].samples.byteLength === d.riders[1].samples.byteLength, `${d.riders.map((x) => x.samples.byteLength)}`);
}

// Low frame rates: the replay lasts as long as the run, whatever the frame rate of the recording.
for (const fps of [20, 24, 29, 60, 144]) {
  const run = 180;
  const r = new ReplayRecorder(1, 'race');
  const q = emptyPose();
  const frames = Math.round(run * fps);
  let first = NaN;
  let last = 0;
  for (let i = 0; i <= frames; i++) {
    // A little frame time jitter, as in a browser.
    const t = 5 + i / fps + (i % 3) * 0.0004;
    if (Number.isNaN(first)) first = t;
    last = t;
    if (!r.due(t)) continue;
    q.z = -12 * t;
    q.x = Math.sin(t);
    r.add(info, q, null, null, null);
    r.done();
  }
  const d = decodeReplay(encodeReplay(r.finish()));
  const rd = new RiderTrackReader(info, d.riders[0].samples, d.riders[0].crashes);
  const want = last - first;
  check(`${fps} fps: replay lasts as long as the run (${rd.duration.toFixed(2)} s of ${want.toFixed(2)} s)`, Math.abs(rd.duration - want) / want < 0.01);
  let worst = 0;
  for (let s = 1; s < want - 1; s += 7.31) {
    rd.sample(s, f);
    worst = Math.max(worst, Math.abs(f.pose.z + 12 * (first + s)));
  }
  check(`${fps} fps: the replay is at the right place at the right time`, worst < 0.05, `${worst}`);
}

console.log(fails ? `${fails} failed` : 'all passed');
process.exit(fails ? 1 : 0);
