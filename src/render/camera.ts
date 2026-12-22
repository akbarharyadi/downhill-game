import { Vector3, type PerspectiveCamera } from 'three/webgpu';
import { TRACK_STEP, type Track } from '../track/track';
import type { RiderPose } from '../physics/bike';
import { clamp, damp, lerp } from '../util/math';

/** Third-person chase camera with speed FOV, landing shake and crash framing. */
export class ChaseCamera {
  private pos = new Vector3();
  private look = new Vector3();
  private shake = 0;
  private initialised = false;
  private fov = 68;
  private tmp = new Vector3();

  constructor(private cam: PerspectiveCamera, private track: Track) {}

  setTrack(t: Track) {
    this.track = t;
    this.initialised = false;
  }

  bump(amount: number) {
    this.shake = Math.min(1, this.shake + amount);
  }

  update(p: RiderPose, dt: number, boosting: boolean) {
    const fx = Math.sin(p.yaw);
    const fz = -Math.cos(p.yaw);
    const speed = p.speed;
    // Close behind the rider: the singletrack is narrow and lined with trees.
    const dist = 2.9 + speed * 0.03;
    const height = 1.55 + speed * 0.018;
    const target = this.tmp.set(p.x - fx * dist, p.y + height, p.z - fz * dist);
    // On the trail the camera follows the trail itself, like a camera rider behind: it stays inside the corridor (not
    // in the trees on the inside of a corner) and does not swing out with the bike's heading.
    const tr = this.track;
    const nr = tr.nearest(p.x, p.z, p.s / TRACK_STEP);
    const hw = tr.halfWidthAt(nr.s);
    if (Math.abs(nr.d) < hw + 1.5 && nr.s > dist + 1) {
      const sc = nr.s - dist;
      const dc = clamp(nr.d * 0.6, -(hw - 0.25), hw - 0.25);
      const pt = tr.pointXZ(sc, dc);
      const gy = tr.surface(pt.x, pt.z, sc / TRACK_STEP, false).h;
      target.set(pt.x, Math.max(gy + height, p.y + height * 0.45), pt.z);
    }
    if (p.crash > 0 && this.initialised) {
      // Hold back and watch (a camera that starts in a crash, as in a replay, first goes behind the rider).
      target.copy(this.pos);
    }
    if (!this.initialised) {
      this.pos.copy(target);
      this.look.set(p.x + fx * 6, p.y + 1, p.z + fz * 6);
      this.initialised = true;
    }
    this.pos.lerp(target, damp(p.grounded ? 12 : 5, dt));
    // Keep above the ground.
    const sf = this.track.surface(this.pos.x, this.pos.z, p.s / 2, false);
    if (this.pos.y < sf.h + 0.9) this.pos.y = sf.h + 0.9;
    const ahead = p.crash > 0 ? 0 : 5 + speed * 0.15;
    const lookTarget = new Vector3(p.x + fx * ahead, p.y + 1.0, p.z + fz * ahead);
    this.look.lerp(lookTarget, damp(10, dt));

    this.shake = Math.max(0, this.shake - dt * 2.2);
    const s = this.shake * this.shake * 0.35 + (speed > 22 ? (speed - 22) * 0.002 : 0);
    this.cam.position.set(
      this.pos.x + (Math.random() - 0.5) * s,
      this.pos.y + (Math.random() - 0.5) * s,
      this.pos.z + (Math.random() - 0.5) * s,
    );
    this.cam.lookAt(this.look);
    const fovTarget = 64 + clamp((speed - 8) * 0.6, 0, 16) + (boosting ? 6 : 0);
    this.fov = lerp(this.fov, fovTarget, damp(3, dt));
    if (Math.abs(this.cam.fov - this.fov) > 0.05) {
      this.cam.fov = this.fov;
      this.cam.updateProjectionMatrix();
    }
  }

  /** Slow flyover along the course for the menu. */
  flyover(t: number, dt: number) {
    const tr = this.track;
    const s = (t * 16) % (tr.length - 120) + 20;
    const p = tr.pointXZ(s, 1.2 * Math.sin(t * 0.13));
    const y = tr.centreY(s) + 3.2 + 1.2 * Math.sin(t * 0.21);
    const l = tr.pointXZ(s + 40, 0);
    const ly = tr.centreY(s + 40) + 1;
    this.pos.set(p.x, y, p.z);
    this.cam.position.copy(this.pos);
    this.look.set(l.x, ly, l.z);
    this.cam.lookAt(this.look);
    this.fov = lerp(this.fov, 62, damp(2, dt));
    this.cam.fov = this.fov;
    this.cam.updateProjectionMatrix();
    this.initialised = false;
  }

  /** Orbit around a point (finish and results). */
  orbit(center: { x: number; y: number; z: number }, t: number) {
    const a = t * 0.35;
    this.cam.position.set(center.x + Math.cos(a) * 7, center.y + 2.8, center.z + Math.sin(a) * 7);
    this.cam.lookAt(center.x, center.y + 0.9, center.z);
    this.initialised = false;
  }
}
