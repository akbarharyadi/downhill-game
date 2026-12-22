import { Color, Mesh, type Object3D, type Scene } from 'three/webgpu';
import type { AssetLibrary } from '../assets/library';
import type { RiderRig } from '../assets/models';
import type { RiderPose } from '../physics/bike';
import { clamp } from '../util/math';
import { CharacterRider } from './character';

/** Team colours by slot (jersey, accent). */
export const TEAM_COLORS: [number, number][] = [
  [0xff5a1f, 0x101820],
  [0x1f8bff, 0xf2f2f2],
  [0x2fd36b, 0x14202a],
  [0xffcc1f, 0x2a1838],
  [0xd63cff, 0xf0f0f0],
  [0xff2f55, 0xffe3a3],
];

export const TEAM_CSS = TEAM_COLORS.map(([c]) => `#${c.toString(16).padStart(6, '0')}`);

/** Renders one rider (local, AI or remote) from a pose. */
export class RiderView {
  readonly rig: RiderRig;
  /** Skinned rider from the asset files; null when the procedural rider is used. */
  readonly character: CharacterRider | null = null;
  private wheelAngle = 0;
  private lastYaw = 0;
  private steer = 0;
  private time = 0;

  constructor(assets: AssetLibrary, slot: number) {
    const [a, b] = TEAM_COLORS[slot % TEAM_COLORS.length];
    this.rig = assets.rider(new Color(a), new Color(b));
    this.rig.root.rotation.order = 'YXZ';
    this.rig.pivot.rotation.order = 'YXZ';
    const ch = assets.riderCharacter();
    if (ch) {
      // Keep the procedural bike; the character replaces the procedural body.
      this.rig.body.removeFromParent();
      this.character = new CharacterRider(ch, new Color(a), new Color(b), this.rig.pivot, this.rig.contacts ?? null);
      this.rig.pivot.add(this.character.holder);
    }
  }

  /** Landing impact (0..1+) for the upper-body jolt. */
  impact(amount: number) {
    this.character?.impact(amount);
  }

  /** Fist pump after the finish line. */
  setCelebrate(on: boolean) {
    this.character?.setCelebrate(on);
  }

  get object(): Object3D {
    return this.rig.root;
  }

  addTo(scene: Scene) {
    scene.add(this.rig.root);
  }

  update(p: RiderPose, dt: number) {
    const r = this.rig;
    this.time += dt;
    r.root.position.set(p.x, p.y, p.z);
    r.root.rotation.set(p.grounded ? p.pitch : p.pitch, -p.yaw, p.roll);
    r.pivot.rotation.set(p.flip, -p.spin, 0);

    this.wheelAngle -= (p.speed / (r.wheelRadius ?? 0.36)) * dt;
    for (const w of r.wheels) w.rotation.x = this.wheelAngle;
    // Steering: the handlebar follows the turn rate of the bike (a left turn lowers the yaw).
    if (r.steer) {
      let dy = p.yaw - this.lastYaw;
      dy = Math.atan2(Math.sin(dy), Math.cos(dy));
      this.lastYaw = p.yaw;
      const target = dt > 0 && p.grounded && p.crash <= 0 ? clamp((-dy / dt) * 0.16, -0.5, 0.5) : 0;
      this.steer += (target - this.steer) * clamp(dt * 12, 0, 1);
      r.steer.rotation.y = this.steer;
    }

    // Crouch from pre-load, grab poses, crash tumble.
    const crouch = p.crouch * 0.16;
    r.body.position.set(0, -crouch, 0);
    r.body.rotation.set(0, 0, 0);
    r.bike.rotation.set(0, 0, 0);
    r.bike.position.set(0, 0, 0);
    if (r.legs) r.legs.rotation.set(0, 0, 0);
    if (r.arms) r.arms.rotation.set(0, 0, 0);
    const g = p.grab;
    if (g > 0.01) {
      if (p.grabKind === 0) {
        if (r.arms) r.arms.rotation.x = -1.1 * g;
        r.body.rotation.x = 0.25 * g;
      } else if (p.grabKind === 1) {
        if (r.legs) r.legs.rotation.x = -1.35 * g;
        r.body.rotation.x = -0.35 * g;
        r.body.position.z += 0.15 * g;
      } else {
        if (r.legs) r.legs.rotation.x = 1.0 * g;
        r.body.position.y -= 0.22 * g;
      }
    }
    if (p.crash > 0) {
      const t = p.crash;
      r.root.rotation.x = 0;
      r.root.rotation.z = 0;
      r.pivot.rotation.set(0, 0, 0);
      r.bike.rotation.z = clamp(t * 5, 0, 1.45);
      r.bike.position.y = -0.45 * clamp(t * 4, 0, 1);
      r.body.rotation.x = -clamp(t * 4, 0, 1.4);
      r.body.position.set(0.35 * clamp(t * 3, 0, 1), -0.75 * clamp(t * 3, 0, 1), -1.4 * clamp(t * 2, 0, 1));
      if (r.legs) r.legs.rotation.x = Math.sin(t * 9) * 0.6 * Math.max(0, 1 - t);
    }
    r.root.visible = !p.ghost || Math.floor(this.time * 12) % 2 === 0;
    if (this.character) {
      r.root.updateMatrixWorld(true);
      this.character.update(p, dt);
    }
  }

  setShadows(on: boolean) {
    this.rig.root.traverse((o) => {
      if ((o as Mesh).isMesh) o.castShadow = on;
    });
  }

  dispose() {
    this.character?.dispose();
    this.rig.root.removeFromParent();
  }
}
