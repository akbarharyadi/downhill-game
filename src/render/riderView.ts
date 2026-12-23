import { Color, FrontSide, Matrix4, Mesh, MeshBasicNodeMaterial, Quaternion, Vector3, type Material, type Object3D, type Scene } from 'three/webgpu';
import { dot, float, materialOpacity, normalView, positionView, vec3 } from 'three/tsl';
import type { AssetLibrary } from '../assets/library';
import type { RiderRig } from '../assets/models';
import type { RiderPose } from '../physics/bike';
import { clamp } from '../util/math';
import { CharacterRider } from './character';
import { CrashMotion, type CrashFrame } from '../motion/crash';
import { BikeRig, type BikeState } from './bikeRig';
import { B as BP, BIKE_POINTS, BN, CRASH, RN, type CrashKind } from '../motion/ragdoll';
import { currentMotionQuality, motionWorld, ragdollsActive } from '../motion/world';

const _v = new Vector3();
const _w = new Vector3();
const _m4 = new Matrix4();
const _m5 = new Matrix4();
const _q = new Quaternion();
const _bx = new Vector3();
const _by = new Vector3();
const _bz = new Vector3();

/** Rotation of the bike from four of its points (front and rear axle, left and right grip): x right, y up, z back. */
function bikeBasis(p: ArrayLike<number>, out: Matrix4): Matrix4 {
  _bz.set(p[BP.AxR * 3] - p[BP.AxF * 3], p[BP.AxR * 3 + 1] - p[BP.AxF * 3 + 1], p[BP.AxR * 3 + 2] - p[BP.AxF * 3 + 2]).normalize();
  _bx.set(p[BP.GrR * 3] - p[BP.GrL * 3], p[BP.GrR * 3 + 1] - p[BP.GrL * 3 + 1], p[BP.GrR * 3 + 2] - p[BP.GrL * 3 + 2]);
  _bx.addScaledVector(_bz, -_bx.dot(_bz)).normalize();
  _by.crossVectors(_bz, _bx);
  return out.makeBasis(_bx, _by, _bz);
}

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
  /** The crash ragdoll of this rider, and the motion before the crash (to start it). */
  private crashMotion = new CrashMotion();
  private crashing = false;
  private crashExternal: CrashFrame | null = null;
  private bikeRest: Float32Array | null = null;
  private last = { x: NaN, y: 0, z: 0, vx: 0, vy: 0, vz: 0, air: 99, speed: 0 };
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
    // Moving bike parts (suspension, cranks, chain, tyres) on the real bike.
    if (this.rig.contacts) {
      const br = new BikeRig(this.rig.bike);
      if (br.ok) (this as { bikeRig: BikeRig | null }).bikeRig = br;
      else br.dispose();
    }
  }

  /** The moving parts of the real bike (null on the procedural bike or an old bike file). */
  readonly bikeRig: BikeRig | null = null;
  /** A replay sets the bike state for the next update instead of running the dynamics. */
  private bikeExternal: BikeState | null = null;

  /** The local rider's pedal input (the cranks turn and the freehub is silent); null to guess it from the motion. */
  setPedalHint(on: boolean | null) {
    if (this.bikeRig) this.bikeRig.pedalHint = on;
  }

  setBikeState(s: BikeState | null) {
    this.bikeExternal = s;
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

  /** A replay shows this recorded crash frame in the next update (instead of running the ragdoll). */
  setCrashFrame(f: CrashFrame | null) {
    this.crashExternal = f;
  }

  /** The crash frame shown now (for the replay recorder), or null when no ragdoll crash is showing. */
  crashFrame(): CrashFrame | null {
    return this.crashing && this.crashMotion.active ? this.crashMotion.frame : null;
  }

  /** Debug: the state of the crash motion. */
  motionDebug() {
    const f = this.crashMotion.frame;
    return {
      crashing: this.crashing,
      ragdoll: this.crashMotion.active,
      kind: f.kind,
      getup: Math.round(f.getup * 100) / 100,
      pelvis: [f.rider[0], f.rider[1], f.rider[2]].map((v) => Math.round(v * 100) / 100),
      active: ragdollsActive(),
      bike: this.bikeRig ? { ...this.bikeRig.state, pedals: this.bikeRig.pedals } : null,
    };
  }

  /** Bike points (BN x 3) in the pivot space of the upright bike: wheels, bottom bracket, grips, saddle. */
  private restPoints(): Float32Array {
    if (this.bikeRest) return this.bikeRest;
    const r = this.rig;
    const out = new Float32Array(BN * 3);
    const c = r.contacts;
    const cranks = r.bike.getObjectByName('Cranks');
    if (c && r.wheels.length >= 2 && cranks) {
      r.root.updateMatrixWorld(true);
      const inv = _m4.copy(r.pivot.matrixWorld).invert();
      const nodes = [r.wheels[1], r.wheels[0], cranks, c.gripL, c.gripR, c.seat];
      nodes.forEach((n, i) => {
        n.getWorldPosition(_v).applyMatrix4(inv);
        out[i * 3] = _v.x;
        out[i * 3 + 1] = _v.y;
        out[i * 3 + 2] = _v.z;
      });
    } else BIKE_POINTS.forEach(([x, y, z], i) => out.set([x, y - r.pivotHeight, z], i * 3));
    this.bikeRest = out;
    return out;
  }

  /**
   * The pose jumped (a replay seek, a new run on the same view): forget the motion before it, so a crash that starts
   * next does not turn the jump into a speed, and uses the canned tumble until two riding frames are seen.
   */
  resetMotion() {
    const L = this.last;
    L.x = NaN;
    L.vx = L.vy = L.vz = 0;
    L.air = 99;
    L.speed = 0;
    this.character?.resetMotion();
    if (this.crashing) {
      this.crashMotion.end();
      this.crashing = false;
      this.rig.bike.quaternion.identity();
    }
  }

  /** Kind of a crash: from the race simulation when it says, else guessed from the motion before it. */
  private crashKind(p: RiderPose): CrashKind {
    const k = (p as RiderPose & { crashKind?: number }).crashKind;
    if (k && k > 0 && k <= 4) return k as CrashKind;
    if (this.last.air < 0.3) return CRASH.casing;
    const w = motionWorld();
    if (w && w.near(p.x, p.z, 1.2).length) return CRASH.tree;
    return Math.abs(p.roll) > 0.3 ? CRASH.washout : CRASH.otb;
  }

  /** Start the ragdoll from the last riding frame (before this frame's pose is applied). */
  private startCrash(p: RiderPose, viewer?: Vector3): boolean {
    const ch = this.character;
    if (!ch || !ch.ragdollReady || !motionWorld()) return false;
    const q = currentMotionQuality();
    if (viewer && _w.set(p.x, p.y, p.z).distanceTo(viewer) > q.range) return false;
    const r = this.rig;
    const pts = new Float32Array(RN * 3);
    const vel = new Float32Array(RN * 3);
    ch.ragdollStart(pts, vel);
    // The joints are from the last riding frame; the root is already at this frame's pose.
    if (!Number.isNaN(this.last.x)) {
      const dx = p.x - this.last.x;
      const dy = p.y - this.last.y;
      const dz = p.z - this.last.z;
      for (let i = 0; i < RN; i++) {
        pts[i * 3] += dx;
        pts[i * 3 + 1] += dy;
        pts[i * 3 + 2] += dz;
      }
    }
    const rest = this.restPoints();
    r.root.updateMatrixWorld(true);
    const bike = new Float32Array(BN * 3);
    for (let i = 0; i < BN; i++) {
      _v.set(rest[i * 3], rest[i * 3 + 1], rest[i * 3 + 2]).applyMatrix4(r.pivot.matrixWorld);
      bike.set([_v.x, _v.y, _v.z], i * 3);
    }
    const L = this.last;
    const bv = (v: number) => clamp(v, -40, 40);
    const ok = this.crashMotion.begin(
      { kind: this.crashKind(p), points: pts, vel, bike, bikeVel: [bv(L.vx), bv(L.vy), bv(L.vz)], yaw: p.yaw, roll: p.roll, seed: (Math.round(p.x * 10) * 73856093) ^ (Math.round(p.z * 10) * 19349663) },
      Math.max(L.speed, Math.hypot(L.vx, L.vz)),
    );
    return ok;
  }

  /** Place the bike from the crash frame's bike points (blending back upright during the get-up). */
  private placeCrashBike(f: CrashFrame) {
    const r = this.rig;
    const rest = this.restPoints();
    r.root.updateMatrixWorld(true);
    // World rotation: current basis times the inverse of the rest basis.
    const Rw = bikeBasis(f.bike, _m4).multiply(_m5.copy(bikeBasis(rest, new Matrix4())).transpose());
    const mid = (a: ArrayLike<number>) =>
      _v.set((a[BP.AxF * 3] + a[BP.AxR * 3]) / 2, (a[BP.AxF * 3 + 1] + a[BP.AxR * 3 + 1]) / 2, (a[BP.AxF * 3 + 2] + a[BP.AxR * 3 + 2]) / 2);
    const restMid = mid(rest).clone().applyMatrix4(Rw);
    const worldMid = mid(f.bike).clone();
    Rw.setPosition(worldMid.sub(restMid));
    // Bike local = inverse(pivot world) * bike world.
    const local = _m5.copy(r.pivot.matrixWorld).invert().multiply(Rw);
    const pos = new Vector3();
    const scl = new Vector3();
    local.decompose(pos, _q, scl);
    if (f.getup > 0) {
      const u = f.getup;
      const e = u * u * (3 - 2 * u);
      pos.lerp(new Vector3(), e);
      _q.slerp(new Quaternion(), e);
    }
    r.bike.position.copy(pos);
    r.bike.quaternion.copy(_q);
  }

  /** `viewer`: the camera position, for the level of detail of the rider model. */
  update(p: RiderPose, dt: number, viewer?: Vector3) {
    const r = this.rig;
    this.time += dt;
    const L = this.last;
    // A jump of the pose (a replay seek or a cut): forget the motion before it.
    if (!Number.isNaN(L.x) && Math.hypot(p.x - L.x, p.y - L.y, p.z - L.z) > 3) this.resetMotion();
    // The root moves first: the bike points of a crash start are those of this frame, and the joints of the last riding
    // frame are moved by the step of the root (startCrash).
    r.root.position.set(p.x, p.y, p.z);
    r.root.rotation.set(p.pitch, -p.yaw, p.roll);
    r.pivot.rotation.set(p.flip, -p.spin, 0);
    // Crash start: the ragdoll starts from the last riding frame.
    if (p.crash > 0 && !this.crashing) {
      this.crashing = true;
      if (!this.crashExternal) this.startCrash(p, viewer);
    } else if (p.crash <= 0 && this.crashing) {
      this.crashing = false;
      this.crashMotion.end();
      r.bike.quaternion.identity();
    }
    const ragdoll = p.crash > 0 && (this.crashExternal !== null || this.crashMotion.active);
    if (p.crash > 0) {
      if (this.crashExternal) this.crashMotion.setExternal(this.crashExternal);
      else this.crashMotion.update(dt, p.crash, p.x, p.z);
    }
    this.crashExternal = null;
    // Motion of the pose (for the next crash start).
    if (p.crash <= 0 && dt > 0) {
      if (!Number.isNaN(L.x)) {
        const k = 1 / dt;
        L.vx += ((p.x - L.x) * k - L.vx) * 0.5;
        L.vy += ((p.y - L.y) * k - L.vy) * 0.5;
        L.vz += ((p.z - L.z) * k - L.vz) * 0.5;
      }
      // Seconds since the wheels were last in the air.
      L.air = p.grounded ? L.air + dt : 0;
      L.speed = p.speed;
    }
    L.x = p.x;
    L.y = p.y;
    L.z = p.z;

    this.wheelAngle -= (p.speed / (r.wheelRadius ?? 0.36)) * dt;
    for (const w of r.wheels) w.rotation.x = this.wheelAngle;
    // Steering: the handlebar follows the turn rate of the bike (a left turn lowers the yaw).
    if (r.steer) {
      let dy = p.yaw - this.lastYaw;
      dy = Math.atan2(Math.sin(dy), Math.cos(dy));
      this.lastYaw = p.yaw;
      // In the air the bars turn against a whip (they point down the line of flight while the bike yaws).
      const target = dt > 0 && p.grounded && p.crash <= 0 ? clamp((-dy / dt) * 0.16, -0.5, 0.5) : p.crash <= 0 ? clamp(p.spin * 0.7, -0.6, 0.6) : 0;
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
    if (ragdoll) {
      r.root.rotation.x = 0;
      r.root.rotation.z = 0;
      r.pivot.rotation.set(0, 0, 0);
      r.root.updateMatrixWorld(true);
      this.placeCrashBike(this.crashMotion.frame);
      this.character?.showCrash(this.crashMotion.frame);
    } else if (p.crash > 0) {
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
    // Suspension, cranks and chain (after the pose; a replay gives the state).
    if (this.bikeRig) {
      if (this.bikeExternal) {
        Object.assign(this.bikeRig.state, this.bikeExternal);
        this.bikeRig.applyState();
      } else this.bikeRig.update(p, dt);
      this.bikeExternal = null;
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
    this.crashMotion.end();
    this.bikeRig?.dispose();
    this.character?.dispose();
    this.rig.root.removeFromParent();
  }
}
