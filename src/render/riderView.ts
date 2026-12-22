import { Color, FrontSide, Mesh, MeshBasicNodeMaterial, type Material, type Object3D, type Scene, type Vector3 } from 'three/webgpu';
import { dot, float, materialOpacity, normalView, positionView, vec3 } from 'three/tsl';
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

  /** The cloned ghost materials, and the ghost opacity (fades near the camera). */
  private ghostMats: Material[] = [];
  private hidden = false;
  private faded = false;

  /** Hide the rider (for example ghosts in the start hut). The pose still updates. */
  setHidden(on: boolean) {
    this.hidden = on;
    this.rig.root.visible = !on && !this.faded;
  }

  /** Ghost opacity now; the rider is not drawn below 2 %. */
  setGhostOpacity(o: number) {
    if (!this.ghostMats.length) return;
    for (const m of this.ghostMats) m.opacity = o * 0.75;
    this.faded = o < 0.02;
  }

  /** Materials before setGhost(true), to put back. */
  private solid: Map<Mesh, Material | Material[]> | null = null;

  /**
   * One ghost material for all meshes of a ghost: unlit, a pale tint that is strongest at the silhouette (Fresnel),
   * translucent, no depth write. It does not use the lit rider materials, so there is no sparkle from the hashed or
   * dithered alpha and TRAA, and nothing bright enough for bloom. Ghosts are not in the depth buffer, so the god rays
   * and the ambient occlusion do not see them.
   */
  private ghostMaterial(): MeshBasicNodeMaterial {
    const m = new MeshBasicNodeMaterial();
    m.transparent = true;
    m.depthWrite = false;
    m.side = FrontSide;
    m.fog = false;
    m.toneMapped = false;
    // Dim tint (linear): luminance stays well under the bloom threshold.
    m.colorNode = vec3(0.16, 0.3, 0.55);
    const facing = dot(normalView, positionView.negate().normalize()).abs();
    const rim = float(1).sub(facing).pow(1.6);
    m.opacityNode = rim.mul(0.7).add(0.3).mul(materialOpacity);
    return m;
  }

  /**
   * Race ghosts (a personal best, the leader, other riders): a smooth translucent tint (see ghostMaterial), no
   * shadows. The rider's own materials are kept and put back.
   */
  setGhost(on: boolean, opacity = 0.32) {
    if (on === !!this.solid) return;
    if (on) {
      const gm = this.ghostMaterial();
      gm.opacity = opacity * 0.75;
      this.ghostMats = [gm];
      this.solid = new Map();
      this.rig.root.traverse((o) => {
        const m = o as Mesh;
        if (!m.isMesh) return;
        this.solid!.set(m, m.material);
        m.material = this.ghostMats[0];
        m.castShadow = false;
      });
    } else {
      for (const [m, mat] of this.solid!) m.material = mat;
      this.ghostMats[0]?.dispose();
      this.solid = null;
      this.ghostMats = [];
      this.faded = false;
    }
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

  /** `viewer`: the camera position, for the level of detail of the rider model. */
  update(p: RiderPose, dt: number, viewer?: Vector3) {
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
    // Dab: a foot goes down, the bike tips toward it and the rider drops onto the leg.
    if (p.foot > 0.01 && p.crash <= 0) {
      const f = Math.sin(Math.min(1, p.foot) * Math.PI);
      const side = p.roll >= 0 ? 1 : -1;
      r.root.rotation.z += side * 0.28 * f;
      r.body.position.y -= 0.12 * f;
      if (r.legs) r.legs.rotation.z = -side * 0.5 * f;
    }
    r.root.visible = !this.hidden && !this.faded && (!p.ghost || this.solid !== null || Math.floor(this.time * 12) % 2 === 0);
    if (this.character) {
      r.root.updateMatrixWorld(true);
      this.character.update(p, dt, viewer);
    }
  }

  setShadows(on: boolean) {
    this.rig.root.traverse((o) => {
      if ((o as Mesh).isMesh) o.castShadow = on;
    });
  }

  dispose() {
    if (this.solid) this.setGhost(false);
    this.character?.dispose();
    this.rig.root.removeFromParent();
  }
}
