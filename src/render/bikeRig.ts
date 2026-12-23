import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  CylinderGeometry,
  DoubleSide,
  DynamicDrawUsage,
  Group,
  Mesh,
  MeshStandardMaterial,
  MeshStandardNodeMaterial,
  Vector3,
  Vector4,
  type Material,
  type Object3D,
} from 'three/webgpu';
import { attribute, float, fract, mix, positionLocal, smoothstep, uniform, vec3 } from 'three/tsl';
import type { RiderPose } from '../physics/bike';
import { clamp, damp } from '../util/math';

/** Suspension travel (m): fork along its axis, rear at the axle. */
export const TRAVEL_F = 0.2;
export const TRAVEL_R = 0.2;
/** Sag of a rider in the attack position (m). */
const SAG_F = 0.045;
const SAG_R = 0.055;
/** Rear wheel travel over shock stroke. */
const LEVERAGE = 2.7;
/** Half the wheelbase (m). */
const HALF_WB = 0.624;
/** Chainring and cog radius (m), the gear (crank turns per wheel turn), the chain pitch (m). */
const RING_R = 0.08;
const COG_R = 0.052;
const GEAR = 1 / 2.6;
const PITCH = 0.0127;
/** The chain runs on the right side of the bike at this x (m). */
const CHAIN_X = 0.04;

/** The state of the bike parts for one frame (also what a replay records). */
export interface BikeState {
  /** Fork and rear travel (m). */
  travelF: number;
  travelR: number;
  /** Crank angle (rad) and chain position (m). */
  crank: number;
  chain: number;
  /** Tyre squash (m) front and rear. */
  squashF: number;
  squashR: number;
  /** Derailleur cage swing (rad). */
  cage: number;
}

export function emptyBikeState(): BikeState {
  return { travelF: SAG_F, travelR: SAG_R, crank: 0, chain: 0, squashF: 0.006, squashR: 0.006, cage: 0 };
}

const _v = new Vector3();

/** Point in the bike's y-z plane. */
interface P2 {
  y: number;
  z: number;
}
const rot = (p: P2, c: P2, a: number): P2 => {
  // Rotation about the x axis (three.js: y' = y cos - z sin, z' = y sin + z cos) around c.
  const y = p.y - c.y;
  const z = p.z - c.z;
  return { y: c.y + y * Math.cos(a) - z * Math.sin(a), z: c.z + y * Math.sin(a) + z * Math.cos(a) };
};
const dist = (a: P2, b: P2) => Math.hypot(a.y - b.y, a.z - b.z);

/**
 * The moving parts of the real bike, for every rider (render only; the physics is a point on the trail):
 * - suspension: the frame sinks into the sag, dives on the brakes, takes the landings and soaks up the bumps, which come
 *   from the high frequencies of the pose (so it works the same for ghosts and remote riders); the fork lowers slide
 *   and the swing arm, seatstays, rocker and shock follow the rear travel as a linkage,
 * - tyres that squash at the contact patch (vertex shader on the tyre),
 * - cranks that turn when the rider pedals (level when coasting) with the pedal bodies kept flat,
 * - a moving chain on the drivetrain path (chainring, cog, derailleur pulleys) and a derailleur cage that swings on
 *   rough ground.
 * Without the split parts in the bike file (an older file or the procedural bike) the rig does nothing.
 */
export class BikeRig {
  readonly ok: boolean;
  readonly state = emptyBikeState();
  private model: Object3D;
  private n: Record<string, Object3D | undefined> = {};
  private rest = {
    modelY: 0,
    tilt: 0,
    main: { y: 0, z: 0 },
    axle: { y: 0, z: 0 },
    bb: { y: 0, z: 0 },
    rockerPivot: { y: 0, z: 0 },
    eyeFront: { y: 0, z: 0 },
    eyeRear: { y: 0, z: 0 },
    stayTop: { y: 0, z: 0 },
    shockLow: { y: 0, z: 0 },
    shockLen: 1,
    shockAngle: 0,
    armLen: 0.45,
  };
  /** Dynamics: low-passed pose height and pitch, load springs front and rear. */
  private d = { lpY: NaN, lpP: 0, slY: 0, slP: 0, vY: 0, aY: 0, lastLpY: 0, lastV: 0, speed: NaN, decel: 0, lF: 0, vF: 0, lR: 0, vR: 0, air: false, vyAir: 0, cageV: 0, hit: 0 };
  /** Pedalling hint for this frame (null: guessed from the motion). */
  pedalHint: boolean | null = null;
  private chainGeo: BufferGeometry | null = null;
  private chainU = uniform(0);
  private cage: Group | null = null;
  private squash: { u: { value: Vector4 }; wheel: Object3D }[] = [];
  private owned: (Material | BufferGeometry)[] = [];
  private pedalling = false;

  constructor(bikeGroup: Object3D) {
    this.model = bikeGroup.children[0] ?? bikeGroup;
    const names = ['Swingarm', 'SeatstayPivot', 'Rocker', 'Shock', 'EyeFront', 'EyeRear', 'SeatstayTop', 'Lowers', 'Cranks', 'PedalBodyL', 'PedalBodyR', 'Chain', 'WheelF', 'WheelR', 'ForkPivot'];
    for (const k of names) this.n[k] = this.model.getObjectByName(k);
    this.ok = names.every((k) => this.n[k]);
    if (!this.ok) return;
    const R = this.rest;
    const p2 = (o: Object3D | undefined): P2 => {
      // Position in the model space (the parents of these nodes are the model root or the swing arm).
      o!.updateWorldMatrix(true, false);
      _v.setFromMatrixPosition(o!.matrixWorld);
      this.model.worldToLocal(_v);
      return { y: _v.y, z: _v.z };
    };
    this.model.updateMatrixWorld(true);
    R.modelY = this.model.position.y;
    R.tilt = this.n.ForkPivot!.rotation.x;
    R.main = p2(this.n.Swingarm);
    R.axle = p2(this.n.SeatstayPivot);
    R.bb = p2(this.n.Cranks);
    R.rockerPivot = p2(this.n.Rocker);
    R.eyeFront = p2(this.n.EyeFront);
    R.eyeRear = p2(this.n.EyeRear);
    R.stayTop = p2(this.n.SeatstayTop);
    R.shockLow = p2(this.n.Shock);
    R.shockLen = dist(R.shockLow, R.eyeFront);
    R.shockAngle = this.n.Shock!.rotation.x;
    R.armLen = dist(R.main, R.axle);
    this.n.Chain!.visible = false;
    this.buildChain();
    this.buildTyres();
  }

  /** The moving chain: one ribbon on the drivetrain path, rebuilt each frame (about 60 points). */
  private buildChain() {
    const N = 64;
    const g = new BufferGeometry();
    const pos = new BufferAttribute(new Float32Array(N * 2 * 3), 3);
    const u = new BufferAttribute(new Float32Array(N * 2), 1);
    pos.setUsage(DynamicDrawUsage);
    u.setUsage(DynamicDrawUsage);
    g.setAttribute('position', pos);
    g.setAttribute('chainU', u);
    g.setAttribute('normal', new BufferAttribute(new Float32Array(N * 2 * 3).map((_, i) => (i % 3 === 0 ? 1 : 0)), 3));
    const idx: number[] = [];
    for (let i = 0; i < N; i++) {
      const a = i * 2;
      const b = ((i + 1) % N) * 2;
      idx.push(a, b, a + 1, a + 1, b, b + 1);
    }
    g.setIndex(idx);
    const m = new MeshStandardNodeMaterial({ metalness: 0.75, roughness: 0.42, side: DoubleSide });
    // Links: outer plates and rollers alternate every half pitch; the pattern moves with the chain.
    const t = fract(attribute('chainU', 'float').div(PITCH).sub(this.chainU.div(PITCH)));
    const link = smoothstep(0.1, 0.2, t).mul(float(1).sub(smoothstep(0.55, 0.65, t)));
    m.colorNode = mix(vec3(0.05, 0.05, 0.055), vec3(0.42, 0.42, 0.44), link);
    const mesh = new Mesh(g, m);
    mesh.name = 'ChainLoop';
    mesh.frustumCulled = false;
    mesh.castShadow = false;
    this.model.add(mesh);
    this.chainGeo = g;
    this.owned.push(g, m);
    // Derailleur cage: two jockey pulleys and the plate.
    const cage = new Group();
    cage.name = 'DerailleurCage';
    const dark = new MeshStandardMaterial({ color: 0x1a1b1e, roughness: 0.5, metalness: 0.4 });
    const pulley = new CylinderGeometry(0.017, 0.017, 0.008, 14);
    pulley.rotateZ(Math.PI / 2);
    const plate = new BoxGeometry(0.004, 0.085, 0.03);
    plate.translate(0, -0.04, 0.008);
    for (const [y, z] of [
      [0, 0],
      [-0.075, 0.018],
    ]) {
      const pm = new Mesh(pulley, dark);
      pm.position.set(0, y, z);
      cage.add(pm);
    }
    const pl = new Mesh(plate, dark);
    pl.position.x = 0.008;
    cage.add(pl);
    cage.traverse((o) => ((o as Mesh).isMesh ? (o.castShadow = true) : null));
    this.model.add(cage);
    this.cage = cage;
    this.owned.push(dark, pulley, plate);
  }

  /** Tyre squash: the tyre's material on each wheel gets a vertex offset that flattens it at the ground. */
  private buildTyres() {
    for (const wheel of [this.n.WheelF!, this.n.WheelR!]) {
      const U = uniform(new Vector4(-1, 0, 0, 0.3465));
      let any = false;
      wheel.traverse((o) => {
        const m = o as Mesh;
        if (!m.isMesh) return;
        const src = m.material as MeshStandardMaterial;
        if (Array.isArray(src) || src.name !== 'Textures') return;
        const nm = new MeshStandardNodeMaterial();
        nm.name = src.name;
        nm.map = src.map;
        nm.color.copy(src.color);
        nm.roughness = src.roughness;
        nm.metalness = src.metalness;
        // U = (down.y, down.z, squash, radius), in the mesh's own units (the node scale is the meshopt quantization).
        const p = positionLocal;
        const h = p.y.mul(U.x).add(p.z.mul(U.y));
        const r = p.yz.length();
        const over = h.sub(U.w.sub(U.z)).max(0).mul(smoothstep(U.w.mul(0.86), U.w.mul(0.9), r));
        // Flatten toward the axle at the contact patch, and bulge sideways a little.
        nm.positionNode = vec3(p.x.add(p.x.sign().mul(over).mul(0.35)), p.y.sub(U.x.mul(over)), p.z.sub(U.y.mul(over)));
        m.material = nm;
        this.owned.push(nm);
        any = true;
      });
      if (any) this.squash.push({ u: U, wheel });
    }
  }

  /** Per frame: the dynamics from the pose and the parts from the state. */
  update(p: RiderPose, dt: number) {
    if (!this.ok) return;
    const S = this.state;
    const D = this.d;
    const crashed = p.crash > 0;
    const h = Math.max(dt, 1e-3);
    // ---- bumps: the high frequencies of the pose (the rigid bike follows the ground detail; the wheels soak it up)
    if (Number.isNaN(D.lpY) || crashed || dt <= 0 || Math.abs(p.y - D.lpY) > 1.5) {
      D.lpY = p.y;
      D.lpP = p.pitch;
      D.slY = 0;
      D.slP = 0;
      D.lastLpY = p.y;
      D.lastV = 0;
      D.vY = 0;
    }
    // Trend of the height and the pitch: an alpha-beta tracker (it follows a steady slope without lag, so only the
    // bumps are left over).
    if (dt > 0) {
      const a = damp(9, dt);
      const b = (a * a) / (2 - a);
      const rY = p.y - D.lpY;
      D.lpY += D.slY * dt + a * rY;
      D.slY += (b * rY) / dt;
      const rP = p.pitch - D.lpP;
      D.lpP += D.slP * dt + a * rP;
      D.slP += (b * rP) / dt;
    }
    const yHP = p.grounded ? clamp(p.y - D.lpY, -0.12, 0.12) : 0;
    const pHP = p.grounded ? clamp(p.pitch - D.lpP, -0.25, 0.25) : 0;
    const uF = yHP + HALF_WB * pHP;
    const uR = yHP - HALF_WB * pHP;
    // ---- loads: vertical acceleration of the trend (compressions, kickers), braking (dive), landings
    const v = (D.lpY - D.lastLpY) / h;
    D.lastLpY = D.lpY;
    D.aY += (clamp((v - D.lastV) / h, -40, 40) - D.aY) * damp(10, dt);
    D.lastV = v;
    if (Number.isNaN(D.speed)) D.speed = p.speed;
    D.decel += (clamp(-(p.speed - D.speed) / h, -8, 15) - D.decel) * damp(6, dt);
    D.speed = p.speed;
    if (!p.grounded) {
      D.air = true;
      D.vyAir = v;
    } else if (D.air) {
      D.air = false;
      // Landing: a push into the travel from the speed of the fall.
      const k = clamp(-D.vyAir * 0.45, 0, 2.6);
      D.vF += k;
      D.vR += k * 1.1;
      D.hit = Math.max(D.hit, clamp(-D.vyAir / 8, 0, 1));
    }
    const air = !p.grounded || crashed;
    const tgtF = air ? -SAG_F : clamp(D.aY * 0.0035 + Math.max(0, D.decel) * 0.006, -0.03, 0.11);
    const tgtR = air ? -SAG_R : clamp(D.aY * 0.004 - Math.max(0, D.decel) * 0.0025, -0.04, 0.12);
    // Springs about 2.3 Hz, a little under critical damping.
    const w = 14.5;
    const z = 0.55;
    if (dt > 0) {
      D.vF += (-w * w * (D.lF - tgtF) - 2 * z * w * D.vF) * dt;
      D.lF += D.vF * dt;
      D.vR += (-w * w * (D.lR - tgtR) - 2 * z * w * D.vR) * dt;
      D.lR += D.vR * dt;
    }
    S.travelF = clamp(SAG_F + 0.8 * uF + D.lF, 0, TRAVEL_F);
    S.travelR = clamp(SAG_R + 0.8 * uR + D.lR, 0, TRAVEL_R);
    if (crashed) {
      S.travelF = SAG_F * 0.3;
      S.travelR = SAG_R * 0.3;
    }
    D.hit = Math.max(0, D.hit - dt * 3);
    // Tyres: a little squash at rest, more with the load and on a landing.
    S.squashF = p.grounded && !crashed ? clamp(0.006 + Math.max(0, D.lF) * 0.12 + D.hit * 0.012, 0, 0.03) : 0;
    S.squashR = p.grounded && !crashed ? clamp(0.007 + Math.max(0, D.lR) * 0.14 + D.hit * 0.014, 0, 0.032) : 0;
    // ---- drivetrain: pedalling turns the cranks and the chain; coasting stops them (the freehub clicks), cranks level
    const pedal = !crashed && p.grounded && (this.pedalHint ?? (p.speed < 11 && D.decel < -0.4));
    this.pedalling = pedal;
    const wheelRate = p.speed / 0.346;
    if (pedal) {
      const rate = wheelRate * GEAR;
      S.crank -= rate * dt;
      S.chain += rate * RING_R * dt;
    } else {
      // Coasting: the cranks settle level (left foot forward or right foot forward, whichever is nearer).
      const tgt = Math.round(S.crank / Math.PI) * Math.PI;
      S.crank += (tgt - S.crank) * damp(5, dt);
    }
    S.chain %= 1000;
    // Chain slap: the cage swings with the vertical accelerations.
    D.cageV += (-160 * S.cage - 6 * D.cageV - clamp(D.aY, -40, 40) * 0.08) * dt;
    S.cage = clamp(S.cage + D.cageV * dt, -0.35, 0.35);
    this.applyState();
  }

  /** True when the cranks turn now (the freehub is silent). */
  get pedals(): boolean {
    return this.pedalling;
  }

  /** Move the parts to the state (also used by replays that set `state` directly). */
  applyState() {
    if (!this.ok) return;
    const S = this.state;
    const R = this.rest;
    const n = this.n;
    // ---- the sprung frame: down by the travel at each end (the wheels stay where the pose puts them)
    const dyF = -S.travelF * Math.cos(R.tilt);
    const dyR = -S.travelR;
    const dy = (dyF + dyR) / 2;
    const dp = (dyF - dyR) / (2 * HALF_WB);
    this.model.position.y = R.modelY + dy;
    this.model.rotation.x = dp;
    // ---- fork: the lowers slide up the stanchions
    n.Lowers!.position.y = S.travelF;
    // ---- rear: swing arm up by the travel at the axle (the frame went down by the same amount)
    const theta = -Math.asin(clamp(S.travelR / R.armLen, -0.9, 0.9));
    n.Swingarm!.rotation.x = theta;
    const axle = rot(R.axle, R.main, theta);
    // Rocker: turns until the shock is as short as the travel over the leverage asks.
    const want = R.shockLen - S.travelR / LEVERAGE;
    let lo = -0.9;
    let hi = 0.9;
    const lenAt = (a: number) => dist(rot(R.eyeFront, R.rockerPivot, a), R.shockLow);
    // The shock length changes monotonically with the rocker angle over this range: bisection.
    const dir = lenAt(0.05) > lenAt(-0.05) ? 1 : -1;
    for (let i = 0; i < 18; i++) {
      const mid = (lo + hi) / 2;
      if ((lenAt(mid) - want) * dir > 0) hi = mid;
      else lo = mid;
    }
    const phi = (lo + hi) / 2;
    n.Rocker!.rotation.x = phi;
    const eye = rot(R.eyeFront, R.rockerPivot, phi);
    const len = dist(eye, R.shockLow);
    n.Shock!.rotation.x = Math.atan2(eye.z - R.shockLow.z, eye.y - R.shockLow.y);
    n.Shock!.scale.set(1, len / R.shockLen, 1);
    // Seatstays: from the rear axle to the rocker's rear eye.
    const eyeR = rot(R.eyeRear, R.rockerPivot, phi);
    const stayRest = Math.atan2(R.stayTop.z - R.axle.z, R.stayTop.y - R.axle.y);
    const stayNow = Math.atan2(eyeR.z - axle.z, eyeR.y - axle.y);
    n.SeatstayPivot!.rotation.x = stayNow - stayRest - theta;
    // ---- cranks and pedals
    n.Cranks!.rotation.x = S.crank;
    n.PedalBodyL!.rotation.x = -S.crank;
    n.PedalBodyR!.rotation.x = -S.crank;
    // ---- chain and cage
    this.layChain(axle);
    // ---- tyres
    for (const t of this.squash) {
      const a = t.wheel.rotation.x;
      const sc = t.wheel.scale.y || 1;
      // Ground direction in the wheel's own space: (0, -1, 0) turned back by the wheel angle.
      const val = t.u.value;
      val.x = -Math.cos(a);
      val.y = Math.sin(a);
      val.z = (t.wheel === n.WheelF ? S.squashF : S.squashR) / sc;
      val.w = 0.3465 / sc;
    }
  }

  private layChain(axle: P2) {
    const g = this.chainGeo;
    if (!g) return;
    const S = this.state;
    const R = this.rest;
    // Cage: hangs under the cog; the jockey pulleys (cage space: upper at 0, lower 7.5 cm down).
    const cageTop = { y: axle.y - 0.045, z: axle.z + 0.012 };
    const lower = rot({ y: cageTop.y - 0.075, z: cageTop.z + 0.018 }, cageTop, S.cage);
    if (this.cage) {
      this.cage.position.set(CHAIN_X + 0.004, cageTop.y, cageTop.z);
      this.cage.rotation.x = S.cage;
    }
    const pts: P2[] = [];
    const arc = (c: P2, r: number, a0: number, a1: number, n: number) => {
      for (let i = 0; i <= n; i++) {
        const a = a0 + ((a1 - a0) * i) / Math.max(1, n);
        pts.push({ y: c.y + r * Math.sin(a), z: c.z + r * Math.cos(a) });
      }
    };
    const line = (a: P2, b: P2, n: number) => {
      for (let i = 1; i < n; i++) pts.push({ y: a.y + ((b.y - a.y) * i) / n, z: a.z + ((b.z - a.z) * i) / n });
    };
    const bb = R.bb;
    const PR = 0.019;
    // Top run from the ring to the cog, round the back of the cog, down to the upper pulley, round the lower pulley,
    // forward to the bottom of the ring and round its front.
    pts.push({ y: bb.y + RING_R, z: bb.z });
    line({ y: bb.y + RING_R, z: bb.z }, { y: axle.y + COG_R, z: axle.z }, 10);
    arc(axle, COG_R, Math.PI / 2, -Math.PI / 2.4, 10);
    line(pts[pts.length - 1], { y: cageTop.y, z: cageTop.z - PR }, 3);
    arc(cageTop, PR, Math.PI, Math.PI * 1.5, 3);
    line({ y: cageTop.y - PR, z: cageTop.z }, { y: lower.y, z: lower.z + PR }, 4);
    arc(lower, PR, 0, -Math.PI / 2, 3);
    line({ y: lower.y - PR, z: lower.z }, { y: bb.y - RING_R, z: bb.z }, 12);
    arc(bb, RING_R, -Math.PI / 2, -Math.PI * 1.5, 14);
    const pos = g.getAttribute('position') as BufferAttribute;
    const uu = g.getAttribute('chainU') as BufferAttribute;
    const N = pos.count / 2;
    let len = 0;
    for (let i = 0; i < N; i++) {
      const a = pts[Math.min(i, pts.length - 1)];
      const b = pts[Math.min(i + 1, pts.length - 1)] ?? a;
      if (i > 0 && i < pts.length) len += dist(a, pts[i - 1]);
      // Ribbon 8 mm high, square to the path in the y-z plane.
      let ty = b.y - a.y;
      let tz = b.z - a.z;
      const tl = Math.hypot(ty, tz) || 1;
      ty /= tl;
      tz /= tl;
      const ny = -tz * 0.004;
      const nz = ty * 0.004;
      pos.setXYZ(i * 2, CHAIN_X, a.y + ny, a.z + nz);
      pos.setXYZ(i * 2 + 1, CHAIN_X, a.y - ny, a.z - nz);
      uu.setX(i * 2, len);
      uu.setX(i * 2 + 1, len);
    }
    pos.needsUpdate = true;
    uu.needsUpdate = true;
    this.chainU.value = S.chain;
  }

  dispose() {
    for (const o of this.owned) o.dispose();
  }
}
