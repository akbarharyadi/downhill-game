import {
  AnimationMixer,
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  Color,
  Float32BufferAttribute,
  Group,
  LoopOnce,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  MeshStandardNodeMaterial,
  Quaternion,
  SphereGeometry,
  Vector3,
  type AnimationAction,
  type Bone,
  type Material,
  type Object3D,
  type SkinnedMesh,
} from 'three/webgpu';
import { attribute, select, uniform } from 'three/tsl';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';
import type { RiderCharacter } from '../assets/library';
import type { BikeContacts } from '../assets/models';
import type { RiderPose } from '../physics/bike';
import { clamp, damp } from '../util/math';
import { bindToModel, clothMaterial, dhHelmet, firstPersonMask, fpValue, neckBrace, prepareKit } from './riderKit';
import { addClothValues, riderMaterials, type RiderMaterials } from './riderModel';
import { currentMotionQuality } from '../motion/world';
import { RagdollSkeleton } from './ragdollPose';
import { J, RN } from '../motion/ragdoll';
import type { CrashFrame } from '../motion/crash';

/**
 * Body regions for the kit colours, from the bone that moves each vertex most.
 * 0 skin, 1 jersey, 2 jersey accent, 3 gloves, 4 pants, 5 knee pads, 6 shoes.
 */
function regionFor(bone: string, y: number): number {
  const b = bone.toLowerCase();
  if (b.startsWith('head') || b.startsWith('neck')) return 0;
  if (/hand|index|middle|ring|pinky|thumb/.test(b)) return 3;
  if (b.startsWith('foot') || b.startsWith('ball')) return 6;
  // Long pants to the shoes; a darker band around the knees (the pads sit on it).
  if (b.startsWith('calf')) return y < 0.2 ? 6 : y > 0.4 ? 5 : 4;
  if (b.startsWith('thigh')) return y < 0.66 ? 5 : 4;
  if (b.startsWith('pelvis')) return 4;
  // Chest band in the accent colour.
  if (b.startsWith('spine') && y > 1.3 && y < 1.39) return 2;
  return 1;
}

/** Region attribute from the dominant bone; `toModel` maps geometry positions to metres in the model (bind pose). */
function addRegions(mesh: SkinnedMesh, toModel: Matrix4) {
  const g = mesh.geometry as BufferGeometry;
  if (g.getAttribute('region')) return;
  const v = new Vector3();
  const idx = g.getAttribute('skinIndex');
  const wt = g.getAttribute('skinWeight');
  const pos = g.getAttribute('position');
  const bones = mesh.skeleton.bones;
  const out = new Float32Array(pos.count);
  // 1 where the helmet camera does not draw the body: torso, shoulders and upper arms (a real helmet camera
  // sees the forearms, gloves and bars, not the rider's own back).
  const fp = new Float32Array(pos.count);
  for (let i = 0; i < pos.count; i++) {
    let best = 0;
    let bi = 0;
    for (let k = 0; k < 4; k++) {
      const w = wt.getComponent(i, k);
      if (w > best) {
        best = w;
        bi = idx.getComponent(i, k);
      }
    }
    v.fromBufferAttribute(pos, i).applyMatrix4(toModel);
    const name = bones[bi]?.name ?? '';
    out[i] = regionFor(name, v.y);
    fp[i] = fpValue(name);
  }
  g.setAttribute('region', new BufferAttribute(out, 1));
  g.setAttribute('fpHide', new BufferAttribute(fp, 1));
}

function kitMaterial(primary: Color, secondary: Color, hideHead: ReturnType<typeof uniform<'float'>>) {
  const m = new MeshStandardNodeMaterial({ roughness: 0.72, metalness: 0 });
  const r = attribute('region', 'float');
  const c = (hex: number | Color) => uniform(hex instanceof Color ? hex.clone() : new Color(hex));
  const skin = c(0xc89a7a);
  const jersey = c(primary);
  const accent = c(secondary);
  const gloves = c(0x1b1c20);
  const pants = c(0x24272d);
  const pads = c(0x3b3f47);
  const shoes = c(0x141414);
  m.colorNode = select(
    r.lessThan(0.5),
    skin,
    select(r.lessThan(1.5), jersey, select(r.lessThan(2.5), accent, select(r.lessThan(3.5), gloves, select(r.lessThan(4.5), pants, select(r.lessThan(5.5), pads, shoes))))),
  );
  m.roughnessNode = select(r.lessThan(0.5), uniform(0.55), select(r.lessThan(2.5), uniform(0.82), uniform(0.65)));
  // The jersey and the pants are separate loose meshes: the body under them is not drawn (regions 1, 2, 4 and 5).
  const covered = r.greaterThan(0.5).and(r.lessThan(2.5)).or(r.greaterThan(3.5).and(r.lessThan(5.5)));
  // First-person view: the head, neck, torso and upper arms are not drawn for the helmet camera (shadows keep them).
  m.maskNode = covered.not().and(firstPersonMask(hideHead));
  return m;
}

/**
 * A shoe, in model space of a character facing +z, origin at the ankle bone of the Quaternius body (ankle 0.086 above
 * the ground, ball of the foot 0.143 ahead). Lofted from superellipse sections: sole slab, upper with a high heel
 * collar and a low toe box.
 */
function shoeGeometries(): { upper: BufferGeometry; sole: BufferGeometry } {
  const loft = (z0: number, z1: number, yb: number, top: (u: number) => number, half: (u: number) => number, power: number) => {
    const N = 18;
    const M = 20;
    const pos: number[] = [];
    const idx: number[] = [];
    for (let i = 0; i <= N; i++) {
      const u = i / N;
      const z = z0 + (z1 - z0) * u;
      // End caps close smoothly.
      const cap = Math.pow(Math.max(0, 1 - Math.pow(Math.abs(u * 2 - 1), 3.2)), 0.5);
      const w = half(u) * cap;
      const yt = yb + (top(u) - yb) * (0.15 + 0.85 * cap);
      const cy = (yt + yb) / 2;
      const hy = (yt - yb) / 2;
      for (let j = 0; j < M; j++) {
        const t = (j / M) * Math.PI * 2;
        const c = Math.cos(t);
        const sn = Math.sin(t);
        pos.push(w * Math.sign(c) * Math.pow(Math.abs(c), 2 / power), cy + hy * Math.sign(sn) * Math.pow(Math.abs(sn), 2 / power), z);
      }
    }
    for (let i = 0; i < N; i++)
      for (let j = 0; j < M; j++) {
        const a = i * M + j;
        const b = i * M + ((j + 1) % M);
        idx.push(a, a + M, b, b, a + M, b + M);
      }
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute(pos, 3));
    g.setIndex(idx);
    g.computeVertexNormals();
    return g;
  };
  const smooth = (a: number, b: number, x: number) => {
    const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
  };
  // u: 0 heel .. 1 toe, over z from -0.085 to 0.255.
  const upper = loft(-0.085, 0.255, -0.1, (u) => 0.058 - 0.1 * smooth(0.18, 0.62, u) - 0.012 * smooth(0.62, 1, u), (u) => 0.043 + 0.026 * smooth(0, 0.5, u), 2.6);
  const sole = loft(-0.09, 0.262, -0.118, () => -0.086, (u) => 0.05 + 0.024 * smooth(0, 0.5, u), 5);
  return { upper, sole };
}

function kneePad(): BufferGeometry {
  const g = new SphereGeometry(0.075, 14, 10);
  g.scale(1, 1.55, 0.72);
  return g;
}

const BONES = [
  'pelvis',
  'spine_01',
  'spine_02',
  'spine_03',
  'neck_01',
  'Head',
  'upperarm_l',
  'lowerarm_l',
  'hand_l',
  'upperarm_r',
  'lowerarm_r',
  'hand_r',
  'thigh_l',
  'calf_l',
  'foot_l',
  'thigh_r',
  'calf_r',
  'foot_r',
  'ball_l',
  'ball_r',
] as const;
type BoneName = (typeof BONES)[number];

const _a = new Vector3();
const _b = new Vector3();
const _c = new Vector3();
const _t = new Vector3();
const _p = new Vector3();
const _d = new Vector3();
const _q = new Quaternion();
const _wq = new Quaternion();
const _pq = new Quaternion();
const _m = new Matrix4();

/** Rotate a bone in world space so that direction `from` turns to `to`. */
function rotateBoneToward(bone: Object3D, from: Vector3, to: Vector3) {
  if (from.lengthSq() < 1e-10 || to.lengthSq() < 1e-10) return;
  _q.setFromUnitVectors(from.normalize(), to.normalize());
  bone.getWorldQuaternion(_wq);
  _wq.premultiply(_q);
  bone.parent!.getWorldQuaternion(_pq);
  bone.quaternion.copy(_pq.invert().multiply(_wq));
  bone.updateMatrixWorld(true);
}

/** Rotate a bone about a world-space axis. */
function rotateBoneWorld(bone: Object3D, axis: Vector3, angle: number) {
  _q.setFromAxisAngle(axis, angle);
  bone.getWorldQuaternion(_wq);
  _wq.premultiply(_q);
  bone.parent!.getWorldQuaternion(_pq);
  bone.quaternion.copy(_pq.invert().multiply(_wq));
  bone.updateMatrixWorld(true);
}

/** Two-bone IK in world space: a (upper) -> b (lower) -> c (end) reaches `target`, bending towards `pole`. */
function solveTwoBone(a: Bone, b: Bone, c: Bone, target: Vector3, pole: Vector3) {
  a.getWorldPosition(_a);
  b.getWorldPosition(_b);
  c.getWorldPosition(_c);
  const la = _a.distanceTo(_b);
  const lb = _b.distanceTo(_c);
  _d.subVectors(target, _a);
  const dist = clamp(_d.length(), 0.02, (la + lb) * 0.999);
  _d.normalize();
  _p.subVectors(pole, _a);
  _p.addScaledVector(_d, -_p.dot(_d)).normalize();
  const cosA = clamp((la * la + dist * dist - lb * lb) / (2 * la * dist), -1, 1);
  const sinA = Math.sqrt(1 - cosA * cosA);
  _t.copy(_a).addScaledVector(_d, cosA * la).addScaledVector(_p, sinA * la);
  rotateBoneToward(a, _b.clone().sub(_a), _t.clone().sub(_a));
  b.getWorldPosition(_b);
  c.getWorldPosition(_c);
  _t.copy(_a).addScaledVector(_d, dist);
  rotateBoneToward(b, _c.clone().sub(_b), _t.clone().sub(_b));
}

// Bike contact points in the rider pivot space for the procedural bike (pivot is 0.85 m above the ground, forward is -z).
// The real bike gives its own points (BikeContacts).
const GRIP = new Vector3(0.31, 0.24, -0.36);
const PEDAL = new Vector3(0.17, -0.44, 0.06);
const SEAT = new Vector3(0, 0.1, 0.3);
const ATTACK = new Vector3(0, 0.25, 0.36);
/** Attack position: hip height over the bottom bracket and how far behind it (pivot space, metres). */
const ATTACK_UP = 0.86;
const ATTACK_BACK = 0.27;
const _seatUp = new Vector3(0, 0.1, 0.02);
/** Layer of the local rider's helmet: the helmet camera does not draw it. */
export const HELMET_LAYER = 2;

/**
 * A skinned character riding the procedural bike. Animation clips (when present) give the base pose
 * and the crash, idle and landing motions; code bends it into the riding position: pelvis over the
 * bike, spine lean, two-bone IK for the arms to the grips and the legs to the pedals, and trick poses.
 */
export class CharacterRider {
  readonly holder = new Group();
  private model: Object3D;
  private mixer!: AnimationMixer;
  private bones = {} as Record<BoneName, Bone>;
  private actions = new Map<string, AnimationAction>();
  private ik = 1;
  private idle = 0;
  private crashWas = false;
  private getUpPlayed = false;
  private celebrate = 0;
  private celebrating = false;
  private time = 0;
  private saved = new Map<Bone, Quaternion>();
  private savedPelvis = new Vector3();
  private hasSaved = false;
  private hideHead = uniform(0, 'float');
  private helmetObj: Group | null = null;
  private brace: Group | null = null;
  /** Meshes made for this rider (helmet, shoes, pads) and the kit material: freed in dispose(). The skinned geometry is shared and stays. */
  private owned: Object3D[] = [];
  private kitMat: MeshStandardNodeMaterial | null = null;
  /** The Blender rider model: its materials, the two LOD sets, the jersey morph and the finger pose. */
  private mtb: {
    mats: RiderMaterials;
    lods: [Object3D[], Object3D[]];
    far: boolean;
    drape: SkinnedMesh[];
    fingers: [Bone, Quaternion][];
  } | null = null;
  private clothMats: Material[] = [];
  /** Ankle to ball of the foot in pivot space (a flat foot, toe slightly up), and where the ankle sits above the pedal top. */
  private footVec = new Vector3(0, -0.07, -0.14);
  private ankleOff = new Vector3(0, 0.12, 0.14);
  private contactInit = false;
  private pedalLocal = [new Vector3(), new Vector3()];
  private seatLocal = SEAT.clone();
  private bbRestY = 0;
  /** Bind-pose local rotations of the torso bones (the attack position is built from them). */
  private rest = new Map<Bone, Quaternion>();
  /** Forward lean of the back (rad), kept between frames. */
  private lean = 0.8;
  /** Shoulder to grip distance for bent elbows (m). */
  private reach = 0.47;
  private attackLocal = ATTACK.clone();
  /**
   * Body dynamics on top of the attack position (all in the bike pivot frame, metres and radians):
   * - a pelvis spring-damper (about 2 Hz, 10 cm travel) driven by the bike's vertical acceleration, so the legs soak
   *   up the bumps and the body floats over them,
   * - a fore-aft shift and torso lean against the bike's acceleration (hips back when braking),
   * - the head turned into the corner ahead (from the turn rate, leading it a little),
   * - elbows and knees that swing out with the compression and lag the bike's roll.
   * Only bone names are used, so another rig with the same skeleton gets the same motion.
   */
  private dyn = { y: 0, vy: 0, lastY: NaN, lastVy: 0, z: 0, lastSpeed: NaN, acc: 0, yawRate: 0, lastYaw: NaN, roll: 0, rollRate: 0, lastRoll: NaN, look: 0 };

  constructor(
    ch: RiderCharacter,
    primary: Color,
    secondary: Color,
    private pivot: Object3D,
    private contacts: BikeContacts | null = null,
  ) {
    // Regions are computed once on the shared template geometry (in metres, from the bind pose).
    ch.template.updateMatrixWorld(true);
    if (!ch.model) {
      ch.template.traverse((o) => {
        const sm = o as SkinnedMesh;
        if (sm.isSkinnedMesh && !sm.name.startsWith('Kit')) addRegions(sm, bindToModel(sm));
      });
      // Loose jersey and pants as skinned meshes on the same skeleton (made once, cloned with the body).
      prepareKit(ch.template);
    }
    this.model = cloneSkinned(ch.template);
    this.model.scale.setScalar(ch.scale);
    // The character faces +z; the bike faces -z.
    this.model.rotation.y = Math.PI;
    this.holder.add(this.model);
    if (ch.model) this.setupModel(ch.model.grip, primary);
    else this.setupProcedural(ch, primary, secondary);
    for (const n of ['pelvis', 'spine_01', 'spine_02', 'spine_03', 'neck_01', 'Head'] as const) {
      const b = this.bones[n];
      if (b) this.rest.set(b, b.quaternion.clone());
    }
    // Ragdoll mapping: measured on the bind pose (before any clip plays).
    this.model.updateMatrixWorld(true);
    this.ragSkel = new RagdollSkeleton((n) => this.bones[n as BoneName] ?? (this.model.getObjectByName(n) as Bone | undefined));
    this.ragSkel.bind();
    this.skinned = this.findSkinned();
    this.startClips(ch);
  }

  // ------------------------------------------------------------------ crash ragdoll

  private ragSkel: RagdollSkeleton;
  private skinned: SkinnedMesh | null = null;
  /** Joint points of the last two frames (world), for the velocities at the crash moment. */
  private pts = new Float32Array(RN * 3);
  private ptsPrev = new Float32Array(RN * 3);
  private ptsDt = 0;
  private ptsCount = 0;
  /** The crash frame to show in this update (set by the view before update), and the state of the get-up. */
  private crashShow: CrashFrame | null = null;
  private inRagdoll = false;
  private getup: { action: AnimationAction | null; local: Map<Object3D, Quaternion>; pelvisPos: Vector3; pelvisQuat: Quaternion; anchor: Vector3; yaw: number } | null = null;

  private findSkinned(): SkinnedMesh | null {
    let out: SkinnedMesh | null = null;
    this.model.traverse((o) => {
      if (!out && (o as SkinnedMesh).isSkinnedMesh) out = o as SkinnedMesh;
    });
    return out;
  }

  /** True when this rider can be shown as a ragdoll (the skeleton has every joint). */
  get ragdollReady(): boolean {
    return this.ragSkel.ok && this.ptsCount >= 2;
  }

  /** Joint points (world) and their velocities (m/s) of the last riding frame: the start of a crash. */
  ragdollStart(points: Float32Array, vel: Float32Array) {
    points.set(this.pts);
    const k = this.ptsDt > 1e-4 ? 1 / this.ptsDt : 0;
    for (let i = 0; i < RN * 3; i++) vel[i] = Math.max(-40, Math.min(40, (this.pts[i] - this.ptsPrev[i]) * k));
  }

  /** The pose jumped (a replay seek): the joint history is not valid, a crash right after uses the canned tumble. */
  resetMotion() {
    this.ptsCount = 0;
    this.ptsDt = 0;
  }

  /** Show this crash frame in the next update (null: no ragdoll, the canned crash or riding). */
  showCrash(f: CrashFrame | null) {
    this.crashShow = f;
  }

  private capturePoints(dt: number) {
    this.ptsPrev.set(this.pts);
    this.ragSkel.capture(this.pts);
    this.ptsDt = dt;
    this.ptsCount = Math.min(2, this.ptsCount + 1);
  }

  /** All bones back to the bind pose (the clips then write over it). */
  private resetSkeleton() {
    this.skinned?.skeleton.pose();
    this.hasSaved = false;
  }

  /** The ragdoll pose, then the get-up clip blended in from it while the body moves to the bike. */
  private updateCrash(f: CrashFrame) {
    if (!this.inRagdoll) {
      this.inRagdoll = true;
      this.getup = null;
      for (const n of ['Death01', 'Sitting_Exit', 'GetUp', 'GetUp_Back', 'Hit_Chest']) this.actions.get(n)?.stop();
      this.blendWeight('Driving_Loop', 0);
      this.blendWeight('Sitting_Idle_Loop', 0);
      this.ik = 0;
      this.hasSaved = false;
      this.holder.position.set(0, 0, 0);
      this.holder.quaternion.identity();
      this.setDrape(0);
    }
    if (f.getup <= 0 || !this.skinned) {
      this.holder.position.set(0, 0, 0);
      this.holder.quaternion.identity();
      this.holder.updateMatrixWorld(true);
      this.ragSkel.apply(f.rider);
      return;
    }
    if (!this.getup) this.startGetUp(f);
    const G = this.getup!;
    const u = f.getup;
    const e = u * u * (3 - 2 * u);
    // The body moves from where it lies to the bike (the pivot), turning to the bike's heading.
    this.pivot.updateMatrixWorld(true);
    const a = this.pivot.worldToLocal(G.anchor.clone());
    this.holder.position.copy(a).multiplyScalar(1 - e);
    this.holder.position.y = Math.min(this.holder.position.y, 0);
    const pq = this.pivot.getWorldQuaternion(new Quaternion());
    const want = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), G.yaw);
    const local = pq.clone().invert().multiply(want);
    this.holder.quaternion.copy(local).slerp(new Quaternion(), e);
    this.holder.updateMatrixWorld(true);
    // Clip pose at this point of the get-up.
    this.resetSkeleton();
    if (G.action) {
      G.action.time = Math.min(G.action.getClip().duration - 1e-3, u * G.action.getClip().duration);
      this.mixer.update(0);
    }
    // Blend in from the ragdoll pose over the first third.
    const w = Math.min(1, u / 0.3);
    const ws = w * w * (3 - 2 * w);
    if (ws < 1) {
      const pel = this.bones.pelvis;
      for (const [bone, q] of G.local) bone.quaternion.copy(q.clone().slerp(bone.quaternion, ws));
      if (pel) {
        // The pelvis keeps its world place from the ragdoll (its parent has moved with the holder).
        pel.parent!.updateMatrixWorld(true);
        const lp = pel.parent!.worldToLocal(G.pelvisPos.clone());
        const pw = pel.parent!.getWorldQuaternion(new Quaternion());
        const lq = pw.invert().multiply(G.pelvisQuat);
        pel.position.copy(lp.lerp(pel.position, ws));
        pel.quaternion.copy(lq.slerp(pel.quaternion, ws));
      }
    }
  }

  private startGetUp(f: CrashFrame) {
    const p = f.rider;
    // Apply the last ragdoll pose and keep it as the start of the blend.
    this.holder.position.set(0, 0, 0);
    this.holder.quaternion.identity();
    this.holder.updateMatrixWorld(true);
    this.ragSkel.apply(p);
    const local = new Map<Object3D, Quaternion>();
    for (const n of BONES) {
      const b = this.bones[n];
      if (b && n !== 'pelvis') local.set(b, b.quaternion.clone());
    }
    const pel = this.bones.pelvis!;
    const pelvisPos = pel.getWorldPosition(new Vector3());
    const pelvisQuat = pel.getWorldQuaternion(new Quaternion());
    // Lying face down or on the back: the chest's forward direction (hips to shoulders frame) points down or up.
    const up = new Vector3(p[J.Chest * 3] - p[J.Pelvis * 3], p[J.Chest * 3 + 1] - p[J.Pelvis * 3 + 1], p[J.Chest * 3 + 2] - p[J.Pelvis * 3 + 2]);
    const right = new Vector3(p[J.ShR * 3] - p[J.ShL * 3], p[J.ShR * 3 + 1] - p[J.ShL * 3 + 1], p[J.ShR * 3 + 2] - p[J.ShL * 3 + 2]);
    const fwd = new Vector3().crossVectors(up, right);
    const prone = fwd.y < 0;
    // Facing of the clip: GetUp starts face down with the head forward, GetUp_Back on the back with the head backward.
    const hx = p[J.Head * 3] - p[J.Pelvis * 3];
    const hz = p[J.Head * 3 + 2] - p[J.Pelvis * 3 + 2];
    const yaw = prone ? Math.atan2(-hx, -hz) : Math.atan2(hx, hz);
    let lowest = Infinity;
    for (let i = 0; i < RN; i++) lowest = Math.min(lowest, p[i * 3 + 1]);
    const anchor = new Vector3(p[J.Pelvis * 3], lowest - 0.06, p[J.Pelvis * 3 + 2]);
    const action = this.actions.get(prone ? 'GetUp' : 'GetUp_Back') ?? this.actions.get('GetUp') ?? this.actions.get('Sitting_Exit') ?? null;
    if (action) {
      action.reset();
      action.setLoop(LoopOnce, 1);
      action.clampWhenFinished = true;
      action.setEffectiveTimeScale(0);
      action.setEffectiveWeight(1);
      action.play();
    }
    this.getup = { action, local, pelvisPos, pelvisQuat, anchor, yaw };
    // The clip's first pelvis is not at the model origin: move the anchor so that it falls on the ragdoll's pelvis.
    if (action) {
      this.pivot.updateMatrixWorld(true);
      this.holder.position.copy(this.pivot.worldToLocal(anchor.clone()));
      const pq = this.pivot.getWorldQuaternion(new Quaternion());
      this.holder.quaternion.copy(pq.invert().multiply(new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), yaw)));
      this.holder.updateMatrixWorld(true);
      this.resetSkeleton();
      action.time = 0;
      this.mixer.update(0);
      const at = pel.getWorldPosition(new Vector3());
      anchor.x += pelvisPos.x - at.x;
      anchor.z += pelvisPos.z - at.z;
    }
  }

  /** The crash is over: back to the riding pose (the clips and the IK take over, fading in). */
  private endCrash() {
    this.inRagdoll = false;
    this.getup?.action?.stop();
    this.getup = null;
    this.holder.position.set(0, 0, 0);
    this.holder.quaternion.identity();
    this.resetSkeleton();
  }

  /** The code-made rider (the old Quaternius body with a loose kit, helmet, brace and shoes). */
  private setupProcedural(ch: RiderCharacter, primary: Color, secondary: Color) {
    const mat = kitMaterial(primary, secondary, this.hideHead);
    this.kitMat = mat;
    const jersey = clothMaterial('jersey', primary, secondary, this.hideHead);
    const pants = clothMaterial('pants', primary, secondary, this.hideHead);
    this.clothMats = [jersey, pants];
    this.model.traverse((o) => {
      const sm = o as SkinnedMesh;
      if (sm.isSkinnedMesh) {
        sm.material = sm.name === 'KitJersey' ? jersey : sm.name === 'KitPants' ? pants : mat;
        sm.castShadow = true;
        sm.frustumCulled = false;
      }
      const b = o as Bone;
      if (b.isBone && (BONES as readonly string[]).includes(b.name)) this.bones[b.name as BoneName] = b;
    });
    // Helmet on the head bone, placed from the bind pose.
    const head = this.bones.Head;
    if (head) {
      this.model.updateMatrixWorld(true);
      const hp = head.getWorldPosition(new Vector3());
      const h = dhHelmet(primary, secondary);
      const world = new Matrix4().compose(
        hp.add(new Vector3(0, 0.085, 0.015).applyQuaternion(this.model.quaternion).multiplyScalar(ch.scale)),
        this.model.getWorldQuaternion(new Quaternion()),
        new Vector3(1, 1, 1).multiplyScalar(ch.scale * 1.08),
      );
      const local = _m.copy(head.matrixWorld).invert().multiply(world);
      local.decompose(h.position, h.quaternion, h.scale);
      head.add(h);
      this.helmetObj = h;
      this.owned.push(h);
    }
    // Neck brace on the upper spine, at the base of the neck (bind pose y 1.47 m), like the helmet on its own layer.
    const sp3 = this.bones.spine_03;
    if (sp3) {
      this.model.updateMatrixWorld(true);
      const nb = neckBrace(primary);
      const q = this.model.getWorldQuaternion(new Quaternion());
      const base = this.model.localToWorld(new Vector3(0, 1.47 / 1, -0.035));
      const world = new Matrix4().compose(base, q, new Vector3(1, 1, 1).multiplyScalar(ch.scale));
      new Matrix4().copy(sp3.matrixWorld).invert().multiply(world).decompose(nb.position, nb.quaternion, nb.scale);
      sp3.add(nb);
      this.brace = nb;
      this.owned.push(nb);
    }
    this.addShoesAndPads(ch, primary, secondary);
  }

  /**
   * The Blender rider model: helmet, goggles, brace, gloves, shoes, pads, jersey and shorts are in the file, so no kit is
   * built. Per rider: the materials with the team colour, the LOD sets and the finger bones.
   */
  private setupModel(grip: Map<string, Quaternion>, primary: Color) {
    addClothValues(this.model);
    const mats = riderMaterials(this.model, primary, this.hideHead, currentMotionQuality().cloth);
    const lods: [Object3D[], Object3D[]] = [[], []];
    const drape: SkinnedMesh[] = [];
    this.model.traverse((o) => {
      const b = o as Bone;
      if (b.isBone && (BONES as readonly string[]).includes(b.name)) this.bones[b.name as BoneName] = b;
      const sm = o as SkinnedMesh;
      if (!sm.isSkinnedMesh) return;
      const src = sm.material as Material;
      sm.material = (/Gloves/.test(sm.name) ? mats.glove : null) ?? mats.map.get(src) ?? src;
      sm.castShadow = true;
      sm.frustumCulled = false;
      if (sm.morphTargetDictionary && sm.morphTargetDictionary.AttackDrape !== undefined) drape.push(sm);
    });
    // Each LOD node (a mesh, or a group of meshes for a mesh with two materials) belongs to one set.
    const top = (o: Object3D) => {
      let n = o;
      while (n.parent && /^LOD[01]_/.test(n.parent.name)) n = n.parent;
      return n;
    };
    const seen = new Set<Object3D>();
    this.model.traverse((o) => {
      const m = /^LOD([01])_/.exec(o.name);
      if (!m) return;
      const t = top(o);
      if (seen.has(t)) return;
      seen.add(t);
      lods[Number(m[1])].push(t);
    });
    const fingers: [Bone, Quaternion][] = [];
    for (const [name, q] of grip) {
      const b = this.model.getObjectByName(name) as Bone | undefined;
      if (b?.isBone) fingers.push([b, q]);
    }
    this.mtb = { mats, lods, far: false, drape, fingers };
  }

  private startClips(ch: RiderCharacter) {
    this.mixer = new AnimationMixer(this.model);
    for (const clip of ch.clips) {
      const a = this.mixer.clipAction(clip);
      this.actions.set(clip.name, a);
    }
    const drive = this.actions.get('Driving_Loop');
    const idle = this.actions.get('Sitting_Idle_Loop');
    drive?.play();
    if (idle) {
      idle.play();
      idle.setEffectiveWeight(0);
    }
    for (const n of ['Death01', 'Sitting_Exit', 'Hit_Chest']) {
      const a = this.actions.get(n);
      if (!a) continue;
      a.setLoop(LoopOnce, 1);
      a.clampWhenFinished = true;
    }
  }

  /** Shoes on the foot bones and knee pads on the calf bones, placed from the bind pose (model space, like the helmet). */
  private addShoesAndPads(ch: RiderCharacter, primary: Color, secondary: Color) {
    this.model.updateMatrixWorld(true);
    const q = this.model.getWorldQuaternion(new Quaternion());
    const sc = ch.scale;
    const { upper, sole } = shoeGeometries();
    const upperMat = new MeshStandardMaterial({ color: 0x1d1f24, roughness: 0.7 });
    const soleMat = new MeshStandardMaterial({ color: 0xe9e9e4, roughness: 0.8 });
    const accentMat = new MeshStandardMaterial({ color: primary, roughness: 0.6 });
    const padMat = new MeshStandardMaterial({ color: 0x2b2e35, roughness: 0.7 });
    const padCap = new MeshStandardMaterial({ color: secondary, roughness: 0.5 });
    const pad = kneePad();
    const place = (bone: Bone, obj: Object3D, off: Vector3) => {
      const bp = bone.getWorldPosition(new Vector3());
      const world = new Matrix4().compose(bp.add(off.clone().applyQuaternion(q).multiplyScalar(sc)), q, new Vector3(sc, sc, sc));
      new Matrix4().copy(bone.matrixWorld).invert().multiply(world).decompose(obj.position, obj.quaternion, obj.scale);
      bone.add(obj);
      this.owned.push(obj);
    };
    for (const sfx of ['l', 'r']) {
      const foot = this.bones[`foot_${sfx}` as BoneName];
      const calf = this.bones[`calf_${sfx}` as BoneName];
      if (foot) {
        const shoe = new Group();
        for (const [geo, mat] of [
          [upper, upperMat],
          [sole, soleMat],
        ] as const) {
          const m = new Mesh(geo, mat);
          m.castShadow = true;
          m.frustumCulled = false;
          shoe.add(m);
        }
        // A coloured toe strap across the instep.
        const strap = new Mesh(new BoxGeometry(0.1, 0.012, 0.045), accentMat);
        strap.position.set(0, -0.02, 0.1);
        strap.rotation.x = 0.2;
        shoe.add(strap);
        place(foot, shoe, new Vector3(0, 0, 0));
      }
      // The knee pads are under the loose pants (the pants have a bulge there); no separate pad meshes.
      if (calf && false) {
        const kp = new Group();
        const m = new Mesh(pad, padMat);
        m.castShadow = true;
        kp.add(m);
        const cap = new Mesh(new SphereGeometry(0.05, 10, 8), padCap);
        cap.scale.set(1, 1.1, 0.45);
        cap.position.set(0, 0.02, 0.045);
        kp.add(cap);
        // Knee centre is about 0.05 in front of the calf bone origin and a little below it.
        const sx = sfx === 'l' ? 1 : -1;
        place(calf, kp, new Vector3(0.0 * sx, 0.02, 0.055));
      }
    }
  }

  /** First-person view: the local rider's head, neck and helmet are not drawn for the helmet camera. */
  setFirstPerson(on: boolean, mount: 'helmet' | 'chest' = 'helmet') {
    // 1: helmet camera (head, torso and upper arms hidden); 2: chest camera (the upper arms stay).
    this.hideHead.value = on ? (mount === 'chest' ? 2 : 1) : 0;
    this.helmetObj?.traverse((o) => o.layers.set(on ? HELMET_LAYER : 0));
    this.brace?.traverse((o) => o.layers.set(on ? HELMET_LAYER : 0));
  }

  /** Convert between world space and the bike pivot space. */
  worldToPivot(v: Vector3) {
    return this.pivot.worldToLocal(v);
  }

  pivotToWorld(v: Vector3) {
    return this.pivot.localToWorld(v);
  }

  /** World orientation of the bike pivot (the helmet camera builds on it). */
  pivotQuaternion(out: Quaternion) {
    return this.pivot.getWorldQuaternion(out);
  }

  /** World position and orientation of the head, for the helmet camera. */
  headPose(pos: Vector3, quat: Quaternion): boolean {
    const h = this.bones.Head;
    if (!h) return false;
    h.getWorldPosition(pos);
    h.getWorldQuaternion(quat);
    return true;
  }

  /** World position of the upper back (spine_03), for the chest-mounted camera. */
  chestPose(pos: Vector3): boolean {
    const b = this.bones.spine_03;
    if (!b) return false;
    b.getWorldPosition(pos);
    return true;
  }

  /** A hard landing makes the upper body jolt. */
  impact(amount: number) {
    const a = this.actions.get('Hit_Chest');
    if (!a || amount < 0.55) return;
    a.reset();
    a.setEffectiveWeight(clamp(amount, 0.3, 0.8));
    a.play();
    a.fadeOut(0.45);
  }

  setCelebrate(on: boolean) {
    this.celebrating = on;
  }

  /** Pivot-space seat, attack-position and pedal points from the real bike (it is rigid in the pivot, so once is enough). */
  private initContacts() {
    const C = this.contacts!;
    this.contactInit = true;
    this.pivot.updateMatrixWorld(true);
    const loc = (o: Object3D) => this.pivot.worldToLocal(o.getWorldPosition(new Vector3()));
    this.pedalLocal[0].copy(loc(C.pedalL));
    this.pedalLocal[1].copy(loc(C.pedalR));
    const bb = this.pedalLocal[0].clone().add(this.pedalLocal[1]).multiplyScalar(0.5);
    this.bbRestY = bb.y;
    this.seatLocal.copy(loc(C.seat)).add(new Vector3(0, 0.1, 0.02));
    // Attack position on level cranks: hips low and back, about 0.63 m over the bottom bracket and 0.18 m behind it.
    this.attackLocal.set(0, bb.y + ATTACK_UP, bb.z + ATTACK_BACK);
    // Foot: ankle to ball (from the bind pose), toe up a little. The ball sits 0.045 m above the pedal top (sole and foot).
    const f = this.bones.foot_l;
    const b = this.bones.ball_l;
    if (f && b) {
      this.model.updateMatrixWorld(true);
      this.footVec.copy(b.getWorldPosition(new Vector3())).sub(f.getWorldPosition(new Vector3()));
      this.footVec.applyQuaternion(this.pivot.getWorldQuaternion(new Quaternion()).invert());
    }
    this.footVec.applyAxisAngle(new Vector3(1, 0, 0), 0.1);
    this.ankleOff.set(0, 0.045, 0).sub(this.footVec);
  }

  /** The pedals turn with the cranks and the frame moves on the suspension: the pedal and seat points every frame. */
  private refreshContacts() {
    const C = this.contacts!;
    const loc = (o: Object3D, out: Vector3) => this.pivot.worldToLocal(o.getWorldPosition(out));
    loc(C.pedalL, this.pedalLocal[0]);
    loc(C.pedalR, this.pedalLocal[1]);
    loc(C.seat, this.seatLocal).add(_seatUp);
    const bbY = (this.pedalLocal[0].y + this.pedalLocal[1].y) * 0.5;
    const bbZ = (this.pedalLocal[0].z + this.pedalLocal[1].z) * 0.5;
    // The legs soak up 40 % of the frame's suspension motion: the hips move with the rest.
    this.attackLocal.set(0, this.bbRestY + (bbY - this.bbRestY) * 0.6 + ATTACK_UP, bbZ + ATTACK_BACK);
  }

  /** World position between the two grips. */
  private gripMid(out: Vector3) {
    if (this.contacts) {
      this.contacts.gripL.getWorldPosition(out);
      return out.add(this.contacts.gripR.getWorldPosition(_c)).multiplyScalar(0.5);
    }
    return this.pivotPoint(new Vector3(0, GRIP.y, GRIP.z), out);
  }

  private pivotPoint(v: Vector3, out: Vector3) {
    return this.pivot.localToWorld(out.copy(v));
  }

  private blendWeight(name: string, w: number) {
    this.actions.get(name)?.setEffectiveWeight(w);
  }

  /** Distance to the camera (m) above which the far level of detail is drawn (it switches back 3 m closer). */
  static readonly LOD_FAR = 25;

  /** Show one LOD set of the rider model and hide the other (the nearest set when there is no camera). */
  private updateLod(viewer: Vector3 | undefined) {
    const M = this.mtb;
    if (!M) return;
    let far = M.far;
    if (viewer) {
      const d = this.pivot.getWorldPosition(_p).distanceTo(viewer);
      far = d > CharacterRider.LOD_FAR - (M.far ? 3 : 0);
    } else far = false;
    if (far === M.far && M.lods[0][0]?.visible === !far) return;
    M.far = far;
    for (const o of M.lods[0]) o.visible = !far;
    for (const o of M.lods[1]) o.visible = far;
  }

  /** Close the fingers on the grips: the Grip_Pose rotations replace the clip's finger rotations (after the mixer). */
  private applyGrip() {
    if (!this.mtb || this.ik < 0.5) return;
    for (const [bone, q] of this.mtb.fingers) bone.quaternion.copy(q);
  }

  /** Spring of the goggle strap's back half (model space, metres) and its velocity. */
  private strap = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, lastSpeed: NaN };

  /**
   * Jersey flutter and the goggle strap: the flutter grows with the speed (no flutter below about 4 m/s); the strap is a
   * spring "bone" behind the head that lags the bike's vertical and fore-aft accelerations (landings, braking).
   */
  private updateCloth(p: RiderPose, dt: number, ay: number) {
    const c = this.mtb?.mats.cloth;
    if (!c || dt <= 0) return;
    c.time.value += dt;
    const wind = clamp((p.speed - 4) / 18, 0, 1.2);
    c.amp.value = wind * 0.018;
    const S = this.strap;
    if (Number.isNaN(S.lastSpeed)) S.lastSpeed = p.speed;
    const ax = clamp((p.speed - S.lastSpeed) / Math.max(dt, 1e-3), -15, 15);
    S.lastSpeed = p.speed;
    const k = 220;
    const d = 9;
    S.vy += (-k * S.y - d * S.vy - (p.grounded ? ay : 0) * 0.02) * dt;
    S.vz += (-k * S.z - d * S.vz + ax * 0.02) * dt;
    S.y = clamp(S.y + S.vy * dt, -0.012, 0.012);
    S.z = clamp(S.z + S.vz * dt, -0.012, 0.012);
    // A fine buzz of the strap's tail at speed.
    const buzz = wind * 0.0015 * Math.sin(this.time * 41);
    c.strap.value.set(0, S.y + buzz, S.z - wind * 0.002);
  }

  /** The jersey hem follows the lean of the back (0 upright, 1 attack position). */
  private setDrape(w: number) {
    for (const m of this.mtb?.drape ?? []) {
      const i = m.morphTargetDictionary!.AttackDrape;
      if (m.morphTargetInfluences) m.morphTargetInfluences[i] = w;
    }
  }

  update(p: RiderPose, dt: number, viewer?: Vector3) {
    const show = this.crashShow;
    this.crashShow = null;
    if (show) {
      this.time += dt;
      this.updateLod(viewer);
      this.updateCrash(show);
      this.ptsCount = 0;
      return;
    }
    if (this.inRagdoll) this.endCrash();
    this.updateRide(p, dt, viewer);
    this.capturePoints(dt);
  }

  private updateRide(p: RiderPose, dt: number, viewer?: Vector3) {
    this.time += dt;
    this.updateLod(viewer);
    const crashing = p.crash > 0;
    // ---- clip weights
    if (crashing && !this.crashWas) {
      const death = this.actions.get('Death01');
      if (death) {
        death.reset();
        death.setEffectiveWeight(1);
        death.play();
      }
      this.getUpPlayed = false;
    }
    if (crashing && p.crash > 1.35 && !this.getUpPlayed) {
      const up = this.actions.get('Sitting_Exit');
      const death = this.actions.get('Death01');
      if (up && death) {
        up.reset();
        up.play();
        up.crossFadeFrom(death, 0.35, false);
      }
      this.getUpPlayed = true;
    }
    if (!crashing && this.crashWas) {
      this.actions.get('Death01')?.stop();
      this.actions.get('Sitting_Exit')?.stop();
    }
    this.crashWas = crashing;
    const idleTarget = !crashing && p.speed < 0.6 && p.grounded ? 1 : 0;
    this.idle += (idleTarget - this.idle) * damp(4, dt);
    this.blendWeight('Driving_Loop', crashing ? 0 : 1 - this.idle);
    this.blendWeight('Sitting_Idle_Loop', crashing ? 0 : this.idle);
    this.celebrate += ((this.celebrating ? 1 : 0) - this.celebrate) * damp(3, dt);
    this.ik += ((crashing ? 0 : 1) - this.ik) * damp(crashing ? 14 : 5, dt);

    // ---- holder: on the bike, or thrown forward in a crash (the bike pivot is reset by the view)
    if (crashing) {
      const t = p.crash;
      this.holder.position.set(0.3 * clamp(t * 3, 0, 1), -0.85, -1.3 * clamp(t * 2, 0, 1));
    } else this.holder.position.set(0, 0, 0);

    // Undo last frame's IK first. three.js writes a bone only when its clip value changes from the frame before,
    // so on a steady clip the IK rotations would otherwise add up frame after frame (the torso would spin).
    if (this.hasSaved) {
      for (const [bone, q] of this.saved) bone.quaternion.copy(q);
      this.bones.pelvis?.position.copy(this.savedPelvis);
    }
    this.mixer.update(dt);
    // Fingers closed on the grips, before the IK moves the hands to them.
    this.applyGrip();
    this.pivot.updateMatrixWorld(true);
    if (this.contacts && !this.contactInit) this.initContacts();
    else if (this.contacts) this.refreshContacts();
    if (this.ik < 0.01 || !this.bones.pelvis) {
      this.hasSaved = false;
      this.setDrape(0);
      return;
    }

    const B = this.bones;
    for (const n of BONES) {
      const b = B[n];
      if (!b) continue;
      const q = this.saved.get(b);
      if (q) q.copy(b.quaternion);
      else this.saved.set(b, b.quaternion.clone());
    }
    this.savedPelvis.copy(B.pelvis.position);
    this.hasSaved = true;
    const pelvisPos = this.savedPelvis;

    // ---- body dynamics (see `dyn`)
    const D = this.dyn;
    const h = Math.max(dt, 1e-3);
    if (Number.isNaN(D.lastY) || !p.grounded || dt <= 0) {
      D.lastY = p.y;
      D.lastVy = 0;
    }
    const vy = (p.y - D.lastY) / h;
    // Vertical acceleration of the bike (limited: a respawn or a teleport is not a bump).
    const ay = clamp((vy - D.lastVy) / h, -60, 60);
    D.lastY = p.y;
    D.lastVy = vy;
    // Spring: the pelvis lags the bike; the travel is limited to about 10 cm down and 6 cm up.
    const K = 160;
    const C = 15;
    if (dt > 0) {
      D.vy += (-K * D.y - C * D.vy - (p.grounded ? ay : 0)) * dt;
      D.y = clamp(D.y + D.vy * dt, -0.1, 0.06);
      if (D.y <= -0.1 || D.y >= 0.06) D.vy *= 0.5;
    }
    // Fore-aft acceleration (smoothed): hips back and torso up when braking, forward when pedalling.
    if (Number.isNaN(D.lastSpeed)) D.lastSpeed = p.speed;
    D.acc += (clamp((p.speed - D.lastSpeed) / h, -12, 12) - D.acc) * damp(4, dt);
    D.lastSpeed = p.speed;
    D.z += (clamp(-D.acc * 0.008, -0.04, 0.07) - D.z) * damp(6, dt);
    // Turn rate and roll rate for the head and the limbs.
    if (Number.isNaN(D.lastYaw)) D.lastYaw = p.yaw;
    let dyaw = p.yaw - D.lastYaw;
    dyaw = Math.atan2(Math.sin(dyaw), Math.cos(dyaw));
    D.lastYaw = p.yaw;
    D.yawRate += (clamp(dyaw / h, -2, 2) - D.yawRate) * damp(5, dt);
    if (Number.isNaN(D.lastRoll)) D.lastRoll = p.roll;
    D.rollRate += (clamp((p.roll - D.lastRoll) / h, -4, 4) - D.rollRate) * damp(8, dt);
    D.lastRoll = p.roll;
    // The head leads the turn: it looks toward where the bike will point in about 0.6 s.
    D.look += (clamp(D.yawRate * 0.6, -0.55, 0.55) - D.look) * damp(4, dt);
    this.updateCloth(p, dt, ay);

    // ---- pelvis over the bike: seated when idle, standing attack position when riding
    const crouch = p.crouch;
    const pel = _t.copy(this.seatLocal).lerp(this.attackLocal, 1 - this.idle);
    pel.y -= crouch * 0.16;
    pel.z += crouch * 0.05;
    const ride = 1 - this.idle;
    pel.y += D.y * ride;
    pel.z += D.z * ride;
    const g = p.grab;
    if (g > 0.01 && p.grabKind === 2) pel.y -= 0.12 * g;
    const pelW = this.pivotPoint(pel, new Vector3());
    B.pelvis.position.copy(B.pelvis.parent!.worldToLocal(pelW.clone()));
    B.pelvis.updateMatrixWorld(true);

    // ---- torso: attack position. The back hinges forward at the hips until the shoulders are close enough to the
    // grips for bent elbows; the upper back rounds a little and the head comes back up to look down the trail.
    const side = new Vector3(1, 0, 0).transformDirection(this.pivot.matrixWorld);
    const w = 1 - this.idle;
    if (w > 0.01 && this.rest.size) {
      const torso = ['pelvis', 'spine_01', 'spine_02', 'spine_03', 'neck_01', 'Head'] as const;
      const gm = this.gripMid(new Vector3());
      const sm = new Vector3();
      // Braking (negative acceleration) lifts the torso a little; the compression of the spring folds it forward.
      const extra = crouch * 0.18 + (g > 0.01 && p.grabKind === 0 ? 0.2 * g : 0) + clamp(D.acc * 0.012, -0.12, 0.08) - D.y * 0.8;
      let L = this.lean;
      const pose = (lean: number) => {
        for (const n of torso) {
          const b = B[n];
          const r = b && this.rest.get(b);
          if (r) b.quaternion.copy(r);
        }
        B.pelvis.updateMatrixWorld(true);
        rotateBoneWorld(B.pelvis, side, -lean);
        if (B.spine_02) rotateBoneWorld(B.spine_02, side, -0.1);
        if (B.spine_03) rotateBoneWorld(B.spine_03, side, -0.12);
      };
      for (let it = 0; it < 3; it++) {
        pose(L + extra);
        const ul = B.upperarm_l;
        const ur = B.upperarm_r;
        if (!ul || !ur) break;
        sm.copy(ul.getWorldPosition(_a)).add(ur.getWorldPosition(_b)).multiplyScalar(0.5);
        L = clamp(L + (sm.distanceTo(gm) - this.reach) * 1.6, 0.3, 1.0);
      }
      this.lean = L;
      pose(L + extra);
      // Jersey: the hem follows the lean of the back and the wind presses it on at speed, with a small flutter.
      const wind = clamp((p.speed - 4) / 16, 0, 1);
      const flutter = wind * 0.07 * Math.sin(this.time * 19 + 0.6 * Math.sin(this.time * 7.3));
      this.setDrape(clamp(clamp((L + extra) / 0.8, 0, 1) * 0.8 + wind * 0.3 + flutter, 0, 1) * w);
      // Head up: the face turns back toward the trail ahead (about 20 degrees below the horizon).
      const back = L + extra + 0.22 - 0.35;
      if (B.neck_01) rotateBoneWorld(B.neck_01, side, back * 0.45);
      if (B.Head) rotateBoneWorld(B.Head, side, back * 0.55);
      // Look into the corner (about the bike's up axis; a left turn lowers the yaw).
      const upAxis = _d.set(0, 1, 0).transformDirection(this.pivot.matrixWorld);
      if (B.neck_01) rotateBoneWorld(B.neck_01, upAxis, -D.look * 0.35);
      if (B.Head) rotateBoneWorld(B.Head, upAxis, -D.look * 0.65);
      // Whip (the bike yaws under the rider) and table-top (the bike lies over): the hips go with the bike, the upper
      // body and the head turn back toward the line of flight.
      const whip = p.grounded ? 0 : clamp(p.spin, -1.2, 1.2);
      if (Math.abs(whip) > 0.01) {
        if (B.spine_02) rotateBoneWorld(B.spine_02, upAxis, whip * 0.25);
        if (B.spine_03) rotateBoneWorld(B.spine_03, upAxis, whip * 0.25);
        if (B.Head) rotateBoneWorld(B.Head, upAxis, whip * 0.3);
      }
      const table = p.grounded ? 0 : clamp(p.roll, -1, 1);
      if (Math.abs(table) > 0.01) {
        const fwd = _c.set(0, 0, -1).transformDirection(this.pivot.matrixWorld);
        if (B.spine_02) rotateBoneWorld(B.spine_02, fwd, -table * 0.2);
        if (B.Head) rotateBoneWorld(B.Head, fwd, -table * 0.35);
      }
      if (w < 0.999)
        for (const n of torso) {
          const b = B[n];
          const q = b && this.saved.get(b);
          if (q) b.quaternion.copy(_q.copy(q).slerp(b.quaternion, w));
        }
      B.pelvis.updateMatrixWorld(true);
    }

    // ---- legs to the pedals (cranks level, left foot forward)
    for (const s of [-1, 1] as const) {
      const sfx = s < 0 ? 'l' : 'r';
      const thigh = B[`thigh_${sfx}`];
      const calf = B[`calf_${sfx}`];
      const foot = B[`foot_${sfx}`];
      if (!thigh || !calf || !foot) continue;
      const ped = this.contacts
        ? this.pedalLocal[s < 0 ? 0 : 1].clone().add(this.ankleOff)
        : new Vector3(PEDAL.x * s, PEDAL.y, PEDAL.z + (s < 0 ? -0.14 : 0.14));
      if (g > 0.01 && p.grabKind === 1) ped.lerp(new Vector3(0.18 * s, 0.25, 0.95), g);
      if (g > 0.01 && p.grabKind === 2) ped.lerp(new Vector3(0.24 * s, 0.05, -0.25), g);
      // Dab: the foot on the side the bike tips to comes off the pedal and down to the ground beside the bike.
      if (p.foot > 0.01 && !crashing) {
        const tip = p.roll >= 0 ? -1 : 1;
        if (s === tip) ped.lerp(new Vector3(0.44 * s, -0.78, -0.12), Math.sin(Math.min(1, p.foot) * Math.PI));
      }
      const tgt = this.pivotPoint(ped, new Vector3());
      // Knees forward and a little out over the pedals.
      // Knees forward and out; they open more when the legs absorb a bump and swing against the roll for a moment.
      const kOut = 0.3 + Math.max(0, -D.y) * 2.5 - D.rollRate * 0.05 * s;
      const pole = this.pivotPoint(new Vector3(kOut * s, 0.15, -1.0), new Vector3());
      solveTwoBone(thigh, calf, foot, tgt, pole);
      // Flat foot on the pedal: the foot bone turns so that ankle to ball matches the bike's forward direction.
      const ball = B[`ball_${sfx}`];
      if (ball && this.contacts) {
        const keep = 1 - Math.min(1, g * 1.4);
        foot.getWorldPosition(_a);
        ball.getWorldPosition(_b);
        _c.copy(this.footVec).transformDirection(this.pivot.matrixWorld);
        _d.subVectors(_b, _a);
        const want = _c.multiplyScalar(_d.length()).lerp(_d, 1 - keep);
        rotateBoneToward(foot, _d.clone(), want);
      }
    }

    // ---- arms to the grips (or to the seat, or a fist pump at the finish)
    for (const s of [-1, 1] as const) {
      const sfx = s < 0 ? 'l' : 'r';
      const up = B[`upperarm_${sfx}`];
      const low = B[`lowerarm_${sfx}`];
      const hand = B[`hand_${sfx}`];
      if (!up || !low || !hand) continue;
      const grip = this.contacts ? this.pivot.worldToLocal((s < 0 ? this.contacts.gripL : this.contacts.gripR).getWorldPosition(new Vector3())) : new Vector3(GRIP.x * s, GRIP.y, GRIP.z);
      if (g > 0.01 && p.grabKind === 0 && s > 0) grip.lerp(new Vector3(0.12, 0.05, 0.42), g);
      if (g > 0.01 && p.grabKind === 1) grip.y += 0.04 * g;
      if (this.celebrate > 0.01 && s > 0) grip.lerp(new Vector3(0.28, 1.05 + 0.08 * Math.sin(this.time * 9), -0.05), this.celebrate);
      const tgt = this.pivotPoint(grip, new Vector3());
      // Elbows out and up (attack position), not tucked against the body.
      // Elbows out and up (attack position); they flare more in the compression and lag the roll.
      const eOut = 1.1 + Math.max(0, -D.y) * 4 - D.rollRate * 0.08 * s;
      const pole = this.pivotPoint(new Vector3(eOut * s, 0.3 + Math.max(0, -D.y) * 1.5, 0.2), new Vector3());
      solveTwoBone(up, low, hand, tgt, pole);
    }

    // ---- blend with the clip pose by the IK weight (fades out in a crash, back in after it)
    if (this.ik < 0.999) {
      for (const [bone, q] of this.saved) bone.quaternion.copy(_q.copy(q).slerp(bone.quaternion, this.ik));
      B.pelvis.position.lerpVectors(pelvisPos, B.pelvis.position, this.ik);
    }
  }

  dispose() {
    this.mixer.stopAllAction();
    // The clip bindings of the mixer and the bone texture of each skinned mesh (cloned per rider) stay otherwise.
    this.mixer.uncacheRoot(this.model);
    this.model.traverse((o) => (o as SkinnedMesh).isSkinnedMesh && (o as SkinnedMesh).skeleton?.dispose());
    this.holder.removeFromParent();
    this.kitMat?.dispose();
    this.mtb?.mats.dispose();
    for (const m of this.clothMats) m.dispose();
    for (const root of this.owned) {
      root.removeFromParent();
      root.traverse((o) => {
        const m = o as Mesh;
        if (!m.isMesh) return;
        m.geometry.dispose();
        for (const mat of Array.isArray(m.material) ? m.material : [m.material]) mat.dispose();
      });
    }
    this.owned = [];
  }
}
