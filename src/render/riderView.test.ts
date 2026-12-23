// Run: npx tsx src/render/riderView.test.ts
// RiderView: a crash that starts after a pose jump (a replay seek) must not turn the jump into a speed, and a crash
// after riding frames starts from the motion of those frames (clamped to 40 m/s).
import { emptyPose } from '../physics/bike';
import { proceduralRider } from '../assets/models';
import { setMotionTrack } from '../motion/world';
import { RiderView } from './riderView';
import type { AssetLibrary } from '../assets/library';
import type { CrashStart } from '../motion/ragdoll';

let fails = 0;
function check(name: string, ok: boolean, extra = '') {
  if (!ok) fails++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name} ${ok ? '' : extra}`);
}

// A flat world: the track the ragdoll sees.
setMotionTrack({ surface: () => ({ h: 0, idx: 0 }), obstacles: [] } as never);

const assets = { rider: (a: never, b: never) => proceduralRider(a, b), riderCharacter: () => null } as unknown as AssetLibrary;
const view = new RiderView(assets, 0);

// A stub for the skinned character: it reports ready after two riding frames, like CharacterRider.
let count = 0;
const stub = {
  get ragdollReady() {
    return count >= 2;
  },
  ragdollStart(pts: Float32Array, vel: Float32Array) {
    pts.fill(0);
    vel.fill(0);
  },
  resetMotion() {
    count = 0;
  },
  update() {
    count = Math.min(2, count + 1);
  },
  showCrash() {},
  dispose() {},
};
(view as unknown as { character: unknown }).character = stub;

let started: CrashStart | null = null;
let begins = 0;
(view as unknown as { crashMotion: { begin: (s: CrashStart) => boolean; end(): void; active: boolean; update(): void; setExternal(): void; frame: unknown } }).crashMotion = {
  begin(s) {
    started = s;
    begins++;
    return true;
  },
  end() {},
  active: false,
  update() {},
  setExternal() {},
  frame: {},
};

const p = emptyPose();
p.grounded = true;
p.speed = 12;
const ride = (x: number, z: number, n: number) => {
  for (let i = 0; i < n; i++) {
    p.x = x;
    p.z = z - i * 0.2;
    p.crash = 0;
    view.update(p, 1 / 60);
  }
};
const crash = (x: number, z: number) => {
  p.x = x;
  p.z = z;
  p.crash = 0.01;
  view.update(p, 1 / 60);
};

// 1. Riding at 12 m/s, then a crash: the velocity is the riding velocity.
ride(0, 0, 1);
for (let i = 0; i < 30; i++) {
  p.z = -i * 0.2;
  p.crash = 0;
  view.update(p, 1 / 60);
}
crash(0, -6.2);
check('a normal crash starts a ragdoll', begins === 1);
const v1 = (started as CrashStart | null)?.bikeVel ?? [0, 0, 0];
check('bike velocity is the riding speed (12 m/s)', Math.abs(Math.hypot(v1[0], v1[1], v1[2]) - 12) < 1.5, `${v1}`);

// 2. A seek: the pose jumps 228 m, a crash follows within a frame or two. No ragdoll start from the jump.
p.crash = 0;
view.update(p, 1 / 60);
begins = 0;
started = null;
p.x = 0;
p.z = -300;
p.crash = 0;
view.update(p, 1 / 60); // the jump frame
crash(0, -300.2);
const sv = (started as CrashStart | null)?.bikeVel ?? [0, 0, 0];
check('after a jump no ragdoll starts from the jump', begins === 0, `${begins}`);
check('and no huge velocity', Math.hypot(sv[0], sv[1], sv[2]) <= 40 * Math.sqrt(3) + 1e-6);

// 3. A seek that the host announces with resetMotion.
p.crash = 0;
view.update(p, 1 / 60);
view.resetMotion();
begins = 0;
crash(5, -310);
check('resetMotion: the canned tumble until two riding frames', begins === 0, `${begins}`);

// 4. A big velocity from fast riding is clamped to 40 m/s per axis.
ride(0, 0, 1);
p.crash = 0;
for (let i = 0; i < 40; i++) {
  p.z = -i * 2.9; // 174 m/s, a jump under 3 m a frame
  view.update(p, 1 / 60);
}
begins = 0;
crash(0, -40 * 2.9);
const cv = (started as CrashStart | null)?.bikeVel ?? [0, 0, 0];
check('bike velocity is clamped to 40 m/s', begins === 1 && Math.max(...cv.map(Math.abs)) <= 40 + 1e-6, `${begins} ${cv}`);

console.log(fails ? `${fails} failed` : 'all passed');
process.exit(fails ? 1 : 0);
