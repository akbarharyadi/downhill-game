import { Euler, Quaternion, Vector3, type PerspectiveCamera } from 'three/webgpu';
import type { RiderPose } from '../physics/bike';
import { clamp, damp } from '../util/math';
import type { CharacterRider } from './character';

const _head = new Vector3();
const _hq = new Quaternion();
const _off = new Vector3();
const _loc = new Vector3();
const _pq = new Quaternion();
const _e = new Euler(0, 0, 0, 'YXZ');
const _e2 = new Euler(0, 0, 0, 'YXZ');
const _q1 = new Quaternion();
const _q2 = new Quaternion();

/** Vertical field of view of the helmet camera (about 106 degrees across on a 16:9 screen). */
const BASE_FOV = 76;

/** Where the action camera is mounted: on top of the full-face helmet, or on a chest harness. */
export type CameraMount = 'helmet' | 'chest';

/**
 * First-person camera on the rider's helmet or chest, like the action cameras of real downhill videos. The camera sits on
 * the head bone (a little above and ahead of the eyes), so it moves with the lean, the crouch and the landing
 * compression of the rider. On top of that it adds
 * - a fine shake that grows with speed and with the roughness of the ground (measured from the bumps in the pose),
 * - a spring kick on landings,
 * - a little roll and look-ahead into corners,
 * - a limited share of the flip rotation, so that the horizon stays readable in tricks.
 * All motion is a sum of slow sines and springs, not random jumps, to stay easy on the eyes.
 *
 * Stabilisation works like the electronic stabilisation of an action camera with horizon lock: the yaw and pitch
 * follow the rider through a low-pass filter, the roll stays near the world horizon, and the fine high-frequency
 * judder of the ground is added after the filter (the stabiliser cannot remove it all).
 *
 * The chest mount sits on the harness about 1.2 m above the ground, follows the upper back (spine_03 bone) and looks
 * down over the bars, the hands and the front wheel. It is not horizon-locked (a chest harness rolls with the rider).
 */
export class HelmetCamera {
  private fov = BASE_FOV;
  private time = 0;
  private lastYaw = 0;
  private yLow = 0;
  private rough = 0;
  private turn = 0;
  private kickY = 0;
  private kickV = 0;
  private kickP = 0;
  private kickPV = 0;
  private qSmooth = new Quaternion();
  private headLow = new Vector3();
  private headInit = false;
  private started = false;

  constructor(private cam: PerspectiveCamera) {}

  /** Landing kick: `amount` 0..1 (the same scale as the chase camera bump). */
  kick(amount: number) {
    this.kickV -= amount * 1.6;
    this.kickPV -= amount * 1.1;
  }

  reset() {
    this.started = false;
    this.headInit = false;
  }

  /** Returns false when the head pose is not available (the caller then uses the chase camera). */
  update(p: RiderPose, dt: number, ch: CharacterRider, boosting: boolean, mount: CameraMount = 'helmet'): boolean {
    const chest = mount === 'chest';
    if (!(chest ? ch.chestPose(_head) : ch.headPose(_head, _hq))) return false;
    this.time += dt;
    if (!this.started) {
      this.started = true;
      this.yLow = p.y;
      this.lastYaw = p.yaw;
      this.rough = 0;
    }
    // Ground roughness: how much the bike's height jitters around its slow trend.
    this.yLow += (p.y - this.yLow) * damp(5, dt);
    const hf = Math.abs(p.y - this.yLow);
    this.rough += ((p.grounded ? clamp(hf * 9, 0, 1) : 0) - this.rough) * damp(6, dt);
    // Turn rate (positive: to the right).
    let dy = p.yaw - this.lastYaw;
    dy = Math.atan2(Math.sin(dy), Math.cos(dy));
    this.lastYaw = p.yaw;
    const rate = dt > 0 ? dy / dt : 0;
    this.turn += (clamp(rate, -1.2, 1.2) - this.turn) * damp(5, dt);

    // Springs for the landing kick.
    this.kickV += (-this.kickY * 140 - this.kickV * 14) * dt;
    this.kickY += this.kickV * dt;
    this.kickPV += (-this.kickP * 120 - this.kickPV * 12) * dt;
    this.kickP += this.kickPV * dt;

    const sp = clamp(p.speed / 28, 0, 1.4);
    const amp = p.grounded ? (0.25 + 0.75 * this.rough) * (0.15 + 0.85 * Math.min(1, sp)) : 0.12;
    const t = this.time;
    const sh1 = Math.sin(t * 47.3) * 0.55 + Math.sin(t * 81.7 + 1.3) * 0.3 + Math.sin(t * 29.1 + 4.1) * 0.45;
    const sh2 = Math.sin(t * 52.9 + 2.2) * 0.5 + Math.sin(t * 73.1 + 0.4) * 0.3 + Math.sin(t * 33.7 + 5.5) * 0.45;
    const sh3 = Math.sin(t * 39.5 + 3.3) * 0.5 + Math.sin(t * 67.9 + 5.9) * 0.35;

    // Position: a camera on top of the full-face helmet (in the bike frame, forward is -z). The mount point is fixed
    // on the bike (about 1.5 m high, a little behind the stem); the head adds the motion around its own slow average:
    // crouch, lean and the compression of a landing. The torso and upper arms are not drawn for this camera.
    _loc.copy(_head);
    ch.worldToPivot(_loc);
    if (!this.headInit) {
      this.headInit = true;
      this.headLow.copy(_loc);
    }
    this.headLow.lerp(_loc, damp(1.6, dt));
    _off.copy(_loc).sub(this.headLow).multiplyScalar(0.9);
    // A deep crouch or a hard landing must not drop the camera into the stem.
    _off.set(clamp(_off.x, -0.05, 0.05), clamp(_off.y, -0.1, 0.06), clamp(_off.z, -0.08, 0.08));
    // Helmet: about 1.5 m above the ground, a little behind the stem. Chest: about 1.2 m, over the bottom bracket.
    if (chest) _loc.set(0, 0.46, 0.24).add(_off);
    else _loc.set(0, 0.62, 0.1).add(_off);
    _loc.y += this.kickY * 0.05 + sh1 * amp * 0.006;
    _loc.x += sh3 * amp * 0.004;
    ch.pivotToWorld(_loc);
    this.cam.position.copy(_loc);
    ch.pivotQuaternion(_pq);

    // Orientation: the bike's pitch, yaw and roll (the roll is softened), a share of the flip, and the shake.
    const lookAhead = clamp(this.turn * 0.11, -0.2, 0.2);
    // Horizon lock (helmet): only a trace of the bike's roll is left. The chest harness rolls with the rider.
    const roll = chest ? clamp(p.roll * 0.8 - this.turn * 0.05, -0.7, 0.7) : clamp(p.roll * 0.08 - this.turn * 0.01, -0.12, 0.12);
    _e.set(p.pitch * 0.95 - (chest ? 0.42 : 0.36), -p.yaw - lookAhead, roll);
    _q1.setFromEuler(_e);
    // Flips and spins: the camera follows the head, with the flip limited to 70 % and the spin in full.
    _e2.set(p.flip * 0.7, -p.spin, 0);
    _q2.setFromEuler(_e2);
    _q1.multiply(_q2);
    // Stabiliser: a low-pass on the orientation (faster in the air, where it would lag behind the flips).
    if (this.qSmooth.lengthSq() < 0.5) this.qSmooth.copy(_q1);
    this.qSmooth.slerp(_q1, 1 - Math.exp(-dt * (p.grounded ? 14 : 30)));
    // What the stabiliser leaves: the landing kick and a fine judder from the ground (stronger on the chest).
    const j = chest ? 1.6 : 1;
    _e.set(this.kickP * 0.12 + sh1 * amp * 0.0035 * j, sh2 * amp * 0.003 * j, sh3 * amp * 0.0025 * j);
    this.cam.quaternion.copy(this.qSmooth).multiply(_q2.setFromEuler(_e));

    const fovTarget = BASE_FOV + clamp((p.speed - 8) * 0.35, 0, 7) + (boosting ? 3 : 0);
    this.fov += (fovTarget - this.fov) * damp(3, dt);
    if (Math.abs(this.cam.fov - this.fov) > 0.05) {
      this.cam.fov = this.fov;
      this.cam.updateProjectionMatrix();
    }
    return true;
  }
}
