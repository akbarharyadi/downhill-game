// Run: npx tsx src/input/gyro.test.ts
import { DEFAULT_GYRO, FULL_STEER_DEG, angleDiff, normalizeAngle, sanitizeSettings, shapeAxis, smoothStep, steerFromTilt, tiltFromEuler, tiltFromUp, upFromEuler, upInScreen, type GyroSettings } from './gyro';

let fails = 0;
function check(name: string, ok: boolean, extra = '') {
  if (!ok) fails++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${extra ? ` (${extra})` : ''}`);
}
const near = (a: number, b: number, e = 0.01) => Math.abs(a - b) <= e;
const S = (o: Partial<GyroSettings> = {}): GyroSettings => ({ ...DEFAULT_GYRO, ...o });

// ------------------------------------------------------------------ orientation angle
check('angle 90 stays 90', normalizeAngle(90) === 90);
check('angle -90 is 270', normalizeAngle(-90) === 270);
check('angle 360 is 0', normalizeAngle(360) === 0);
check('window.orientation 180 stays 180', normalizeAngle(180) === 180);
check('angle NaN is 0', normalizeAngle(NaN) === 0);
check('angle diff wraps', near(angleDiff(179, -179), -2) && near(angleDiff(-179, 179), 2));

// ------------------------------------------------------------------ gravity from the Euler angles
const flat = upFromEuler(0, 0);
check('flat on a table: up is out of the screen', near(flat.z, 1) && near(flat.x, 0) && near(flat.y, 0));
const portrait = upFromEuler(90, 0);
check('portrait upright: up is the top of the phone', near(portrait.y, 1) && near(portrait.z, 0));
const landscapeLeft = upFromEuler(0, -90);
check('landscape upright (top left): up is device +x', near(landscapeLeft.x, 1) && near(landscapeLeft.y, 0));

// Euler angles of a phone upright in landscape at screen angle 90 (top of the phone to the left), then turned
// clockwise by `r` degrees (as seen by the player). Built from the rotation, not from the formula under test.
function landscape90(r: number, lean = 0) {
  // Up in the screen frame for a wheel turned clockwise by r and leaning (top away) by `lean`.
  const R = (r * Math.PI) / 180;
  const L = (lean * Math.PI) / 180;
  const us = { x: -Math.sin(R) * Math.cos(L), y: Math.cos(R) * Math.cos(L), z: Math.sin(L) };
  // Screen angle 90: screen right = device (0,-1), screen up = device (1,0), z the same.
  return { x: us.y, y: -us.x, z: us.z };
}
function eulerOf(u: { x: number; y: number; z: number }) {
  // beta = asin(y); gamma from x and z (valid when cos(beta) > 0).
  const beta = (Math.asin(Math.max(-1, Math.min(1, u.y))) * 180) / Math.PI;
  const gamma = (Math.atan2(-u.x, u.z) * 180) / Math.PI;
  return { beta, gamma };
}

// Round trip: the Euler angles of a given pose give back that pose.
{
  const u = landscape90(20, 5);
  const e = eulerOf(u);
  const back = upFromEuler(e.beta, e.gamma);
  check('euler round trip', near(back.x, u.x, 1e-6) && near(back.y, u.y, 1e-6) && near(back.z, u.z, 1e-6));
}

// ------------------------------------------------------------------ roll and pitch at every screen angle
// A player holds the phone upright; we turn it clockwise by 20 degrees as seen on the screen. The same wheel turn
// must read +20 in each orientation, whatever the device angles are.
for (const ang of [90, 270, 0, 180]) {
  const R = (20 * Math.PI) / 180;
  const usWanted = { x: -Math.sin(R), y: Math.cos(R), z: 0 };
  // Device-frame up from the screen-frame up: the inverse of upInScreen.
  const a = (ang * Math.PI) / 180;
  const c = Math.round(Math.cos(a));
  const s = Math.round(Math.sin(a));
  const u = { x: usWanted.x * c + usWanted.y * s, y: -usWanted.x * s + usWanted.y * c, z: 0 };
  const back = upInScreen(u, ang);
  check(`screen angle ${ang}: frame change round trip`, near(back.x, usWanted.x, 1e-9) && near(back.y, usWanted.y, 1e-9));
  const e = eulerOf(u);
  const t = tiltFromEuler(e.beta, e.gamma, ang);
  check(`screen angle ${ang}: clockwise 20 degrees reads +20`, near(t.roll, 20, 0.05) && near(t.pitch, 0, 0.05), `roll ${t.roll.toFixed(2)}`);
  const left = { x: Math.sin(R), y: Math.cos(R), z: 0 };
  const ul = { x: left.x * c + left.y * s, y: -left.x * s + left.y * c, z: 0 };
  const el = eulerOf(ul);
  check(`screen angle ${ang}: anticlockwise 20 degrees reads -20`, near(tiltFromEuler(el.beta, el.gamma, ang).roll, -20, 0.05));
}

// The two landscape orientations (90 and 270) with the matching phone poses: the same hand motion, the same sign.
{
  const e90 = eulerOf(landscape90(15));
  check('landscape 90, clockwise 15 reads +15', near(tiltFromEuler(e90.beta, e90.gamma, 90).roll, 15, 0.05));
  const e90b = eulerOf(landscape90(-15));
  check('landscape 90, anticlockwise 15 reads -15', near(tiltFromEuler(e90b.beta, e90b.gamma, 90).roll, -15, 0.05));
  // Wrong screen angle on purpose: the sign must not silently agree.
  const wrong = tiltFromEuler(e90.beta, e90.gamma, 270).roll;
  check('landscape pose read with the other landscape angle does not agree', Math.abs(wrong - 15) > 5, wrong.toFixed(1));
}

// Pitch: the top leans away from the player.
{
  const e = eulerOf(landscape90(0, 12));
  const t = tiltFromEuler(e.beta, e.gamma, 90);
  check('top away reads positive pitch', near(t.pitch, 12, 0.05) && near(t.roll, 0, 0.05), t.pitch.toFixed(2));
  const e2 = eulerOf(landscape90(0, -12));
  check('top toward reads negative pitch', near(tiltFromEuler(e2.beta, e2.gamma, 90).pitch, -12, 0.05));
  // Roll and pitch together do not leak into each other.
  const e3 = eulerOf(landscape90(18, 10));
  const t3 = tiltFromEuler(e3.beta, e3.gamma, 90);
  check('roll and pitch together', near(t3.roll, 18, 0.05) && near(t3.pitch, 10, 0.05), `${t3.roll.toFixed(2)} ${t3.pitch.toFixed(2)}`);
}

// A phone that lies flat has no roll.
check('flat phone is not valid', !tiltFromUp({ x: 0.01, y: 0.02, z: 0.999 }).valid);
check('upright phone is valid', tiltFromUp({ x: 0, y: 1, z: 0 }).valid);

// The W3C ranges are beta -180..180 and gamma -90..90, so a phone leaning past upright is reported on the other branch
// (beta beyond 90). It is the same pose and must give the same tilt.
{
  const t1 = tiltFromEuler(0, -104, 90); // outside the real range, as a direct maths value
  const t2 = tiltFromEuler(180, 76, 90); // the same pose on the other branch
  check('the other Euler branch gives the same tilt', near(t1.roll, t2.roll, 1e-6) && near(t1.pitch, t2.pitch, 1e-6), `${t2.pitch.toFixed(2)}`);
  check('top toward the player (beta past 90) reads negative pitch', near(t2.pitch, -14, 0.05) && near(t2.roll, 0, 0.05), t2.pitch.toFixed(2));
}

// ------------------------------------------------------------------ dead zone, sensitivity, curve
check('inside the dead zone gives 0', shapeAxis(2.9, 3, 30, 1) === 0);
check('just outside the dead zone is small', shapeAxis(3.5, 3, 30, 1) > 0 && shapeAxis(3.5, 3, 30, 1) < 0.05);
check('full tilt gives 1', near(shapeAxis(FULL_STEER_DEG, 3, 30, 1), 1, 1e-9));
check('more than full stays 1', shapeAxis(80, 3, 30, 1) === 1);
check('negative tilt gives negative', shapeAxis(-15, 3, 30, 1) < 0 && near(shapeAxis(-15, 3, 30, 1), -shapeAxis(15, 3, 30, 1), 1e-9));
check('double sensitivity reaches full at half the tilt', near(shapeAxis(15, 3, 30, 2), 1, 1e-9));
check('half sensitivity needs twice the tilt', shapeAxis(30, 3, 30, 0.5) < 0.6);
check('the value rises with the tilt', shapeAxis(10, 3, 30, 1) < shapeAxis(15, 3, 30, 1) && shapeAxis(15, 3, 30, 1) < shapeAxis(25, 3, 30, 1));

// ------------------------------------------------------------------ calibration, invert
{
  const neutral = { roll: 12, pitch: 30 };
  const at = (roll: number, pitch: number, s = S()) => steerFromTilt({ roll, pitch, valid: true }, neutral, s);
  check('the neutral position gives zero', at(12, 30).steer === 0 && at(12, 30).weight === 0);
  check('right of the neutral steers right', at(30, 30).steer > 0.3);
  check('left of the neutral steers left', at(-6, 30).steer < -0.3);
  check('a calibrated phone leaning 12 degrees reads the same as an upright one', near(at(12 + 20, 30).steer, steerFromTilt({ roll: 20, pitch: 0, valid: true }, { roll: 0, pitch: 0 }, S()).steer, 1e-9));
  check('invert swaps the sides', near(at(30, 30, S({ invert: true })).steer, -at(30, 30).steer, 1e-9));
  check('top away is weight forward', at(12, 50).weight > 0.5);
  check('top toward is weight back', at(12, 10).weight < -0.5);
  check('invert weight swaps', near(at(12, 50, S({ invertWeight: true })).weight, -at(12, 50).weight, 1e-9));
  check('weight off gives 0', at(12, 60, S({ weight: false })).weight === 0);
  check('the calibration wraps at 180 degrees', near(steerFromTilt({ roll: -175, pitch: 0, valid: true }, { roll: 175, pitch: 0 }, S()).steer, shapeAxis(10, 3, 30, 1), 1e-9));
  check('a bigger dead zone absorbs a bigger tilt', at(12 + 6, 30, S({ deadzone: 8 })).steer === 0 && at(12 + 6, 30).steer > 0);
}

// ------------------------------------------------------------------ smoothing
{
  let v = 0;
  // A 60 Hz step from 0 to 10: it rises, with no overshoot, and is near 10 after 0.3 s.
  let overshoot = false;
  for (let i = 0; i < 18; i++) {
    v = smoothStep(v, 10, 1 / 60);
    if (v > 10) overshoot = true;
  }
  check('smoothing has no overshoot and settles', !overshoot && v > 9.5, v.toFixed(2));
  // The result does not depend on the frame rate.
  let a = 0;
  let b = 0;
  for (let i = 0; i < 30; i++) a = smoothStep(a, 10, 1 / 30);
  for (let i = 0; i < 120; i++) b = smoothStep(b, 10, 1 / 120);
  check('smoothing is frame-rate independent', near(a, b, 1e-6), `${a.toFixed(4)} ${b.toFixed(4)}`);
  // Jitter of +-1 degree around 0 stays well below 1 degree after smoothing.
  let j = 0;
  let max = 0;
  for (let i = 0; i < 300; i++) {
    j = smoothStep(j, i % 2 ? 1 : -1, 1 / 60);
    if (i > 60) max = Math.max(max, Math.abs(j));
  }
  check('smoothing damps jitter', max < 0.4, max.toFixed(2));
  check('dt 0 keeps the value', smoothStep(3, 9, 0) === 3);
}

// ------------------------------------------------------------------ settings
{
  const s = sanitizeSettings({ sensitivity: 99, deadzone: -4, invert: 'yes', mode: 'stick' });
  check('settings are clamped', s.sensitivity === 2 && s.deadzone === 0 && s.invert === false && s.mode === 'stick');
  const d = sanitizeSettings(null);
  check('empty settings give the defaults', JSON.stringify(d) === JSON.stringify(DEFAULT_GYRO));
  check('default mode comes from the caller', sanitizeSettings({}, { ...DEFAULT_GYRO, mode: 'stick' }).mode === 'stick');
}

console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
