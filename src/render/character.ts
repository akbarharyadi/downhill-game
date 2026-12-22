import {
  AnimationMixer,
  BoxGeometry,
  BufferAttribute,
  Color,
  CylinderGeometry,
  Group,
  LoopOnce,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  MeshStandardNodeMaterial,
  Quaternion,
  SphereGeometry,
  TorusGeometry,
  Vector3,
  type AnimationAction,
  type Bone,
  type BufferGeometry,
  type Object3D,
  type SkinnedMesh,
} from 'three/webgpu';
import { attribute, select, uniform } from 'three/tsl';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';
import type { RiderCharacter } from '../assets/library';
import type { RiderPose } from '../physics/bike';
import { clamp, damp } from '../util/math';

/**
 * Body regions for the kit colours, from the bone that moves each vertex most.
 * 0 skin, 1 jersey, 2 jersey accent, 3 gloves, 4 pants, 5 knee pads, 6 shoes.
 */
function regionFor(bone: string, y: number): number {
  const b = bone.toLowerCase();
  if (b.startsWith('head') || b.startsWith('neck')) return 0;
  if (/hand|index|middle|ring|pinky|thumb/.test(b)) return 3;
  if (b.startsWith('foot') || b.startsWith('ball')) return 6;
  if (b.startsWith('calf')) return y > 0.4 ? 5 : 6;
  if (b.startsWith('thigh') || b.startsWith('pelvis')) return 4;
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
    out[i] = regionFor(bones[bi]?.name ?? '', v.y);
  }
  g.setAttribute('region', new BufferAttribute(out, 1));
}

function kitMaterial(primary: Color, secondary: Color) {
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
  return m;
}

/** Full-face downhill helmet with visor and goggles, in model space of a character facing +z (head centre at origin). */
function helmet(primary: Color, secondary: Color): Group {
  const g = new Group();
  const shellMat = new MeshStandardMaterial({ color: secondary, roughness: 0.35, metalness: 0.1 });
  const stripeMat = new MeshStandardMaterial({ color: primary, roughness: 0.4 });
  const dark = new MeshStandardMaterial({ color: 0x15161a, roughness: 0.5 });
  const lens = new MeshStandardMaterial({ color: 0xff9a2a, roughness: 0.08, metalness: 0.6, emissive: 0x331200 });
  const shell = new Mesh(new SphereGeometry(0.155, 20, 14), shellMat);
  shell.scale.set(1, 1.05, 1.18);
  shell.position.set(0, 0.02, -0.01);
  const stripe = new Mesh(new SphereGeometry(0.157, 20, 14, 0, Math.PI * 2, 0, Math.PI * 0.35), stripeMat);
  stripe.scale.set(0.35, 1.05, 1.19);
  stripe.position.copy(shell.position);
  // Chin bar wraps the front of the face.
  const chin = new Mesh(new TorusGeometry(0.115, 0.034, 8, 18, Math.PI), shellMat);
  chin.rotation.set(Math.PI / 2, 0, 0);
  chin.position.set(0, -0.08, 0.03);
  const visor = new Mesh(new BoxGeometry(0.2, 0.02, 0.12), stripeMat);
  visor.position.set(0, 0.1, 0.17);
  visor.rotation.x = -0.35;
  const goggle = new Mesh(new CylinderGeometry(0.155, 0.155, 0.05, 18, 1, true, -1.1, 2.2), dark);
  goggle.position.set(0, 0.0, 0.0);
  goggle.scale.set(1.04, 1, 1.22);
  const glass = new Mesh(new BoxGeometry(0.17, 0.045, 0.02), lens);
  glass.position.set(0, 0.0, 0.18);
  for (const m of [shell, stripe, chin, visor, goggle, glass]) {
    m.castShadow = true;
    g.add(m);
  }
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

// Bike contact points in the rider pivot space (see proceduralRider: pivot is 0.85 m above the ground, forward is -z).
const GRIP = new Vector3(0.31, 0.24, -0.36);
const PEDAL = new Vector3(0.17, -0.44, 0.06);
const SEAT = new Vector3(0, 0.1, 0.3);
const ATTACK = new Vector3(0, 0.25, 0.36);

/**
 * A skinned character riding the procedural bike. Animation clips (when present) give the base pose
 * and the crash, idle and landing motions; code bends it into the riding position: pelvis over the
 * bike, spine lean, two-bone IK for the arms to the grips and the legs to the pedals, and trick poses.
 */
export class CharacterRider {
  readonly holder = new Group();
  private model: Object3D;
  private mixer: AnimationMixer;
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

  constructor(
    ch: RiderCharacter,
    primary: Color,
    secondary: Color,
    private pivot: Object3D,
  ) {
    // Regions are computed once on the shared template geometry (in metres, from the bind pose).
    ch.template.updateMatrixWorld(true);
    ch.template.traverse((o) => {
      const sm = o as SkinnedMesh;
      if (sm.isSkinnedMesh) addRegions(sm, sm.matrixWorld);
    });
    this.model = cloneSkinned(ch.template);
    this.model.scale.setScalar(ch.scale);
    // The character faces +z; the bike faces -z.
    this.model.rotation.y = Math.PI;
    this.holder.add(this.model);
    const mat = kitMaterial(primary, secondary);
    this.model.traverse((o) => {
      const sm = o as SkinnedMesh;
      if (sm.isSkinnedMesh) {
        sm.material = mat;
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
      const h = helmet(primary, secondary);
      const world = new Matrix4().compose(
        hp.add(new Vector3(0, 0.085, 0.015).applyQuaternion(this.model.quaternion).multiplyScalar(ch.scale)),
        this.model.getWorldQuaternion(new Quaternion()),
        new Vector3(1, 1, 1).multiplyScalar(ch.scale * 1.08),
      );
      const local = _m.copy(head.matrixWorld).invert().multiply(world);
      local.decompose(h.position, h.quaternion, h.scale);
      head.add(h);
    }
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

  private pivotPoint(v: Vector3, out: Vector3) {
    return this.pivot.localToWorld(out.copy(v));
  }

  private blendWeight(name: string, w: number) {
    this.actions.get(name)?.setEffectiveWeight(w);
  }

  update(p: RiderPose, dt: number) {
    this.time += dt;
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

    this.mixer.update(dt);
    this.pivot.updateMatrixWorld(true);
    if (this.ik < 0.01 || !this.bones.pelvis) return;

    const B = this.bones;
    for (const n of BONES) if (B[n]) this.saved.set(B[n], B[n].quaternion.clone());
    const pelvisPos = B.pelvis.position.clone();

    // ---- pelvis over the bike: seated when idle, standing attack position when riding
    const crouch = p.crouch;
    const pel = _t.copy(SEAT).lerp(ATTACK, 1 - this.idle);
    pel.y -= crouch * 0.16;
    pel.z += crouch * 0.05;
    const g = p.grab;
    if (g > 0.01 && p.grabKind === 2) pel.y -= 0.12 * g;
    const pelW = this.pivotPoint(pel, new Vector3());
    B.pelvis.position.copy(B.pelvis.parent!.worldToLocal(pelW.clone()));
    B.pelvis.updateMatrixWorld(true);

    // ---- spine lean and head up
    const side = new Vector3(1, 0, 0).transformDirection(this.pivot.matrixWorld);
    const lean = (0.85 + crouch * 0.25) * (1 - this.idle * 0.6) + (g > 0.01 && p.grabKind === 0 ? 0.2 * g : 0);
    for (const n of ['spine_01', 'spine_02', 'spine_03'] as const) if (B[n]) rotateBoneWorld(B[n], side, -lean / 3);
    if (B.neck_01) rotateBoneWorld(B.neck_01, side, lean * 0.45);
    if (B.Head) rotateBoneWorld(B.Head, side, lean * 0.3);

    // ---- legs to the pedals (cranks level, left foot forward)
    for (const s of [-1, 1] as const) {
      const sfx = s < 0 ? 'l' : 'r';
      const thigh = B[`thigh_${sfx}`];
      const calf = B[`calf_${sfx}`];
      const foot = B[`foot_${sfx}`];
      if (!thigh || !calf || !foot) continue;
      const ped = new Vector3(PEDAL.x * s, PEDAL.y, PEDAL.z + (s < 0 ? -0.14 : 0.14));
      if (g > 0.01 && p.grabKind === 1) ped.lerp(new Vector3(0.18 * s, 0.25, 0.95), g);
      if (g > 0.01 && p.grabKind === 2) ped.lerp(new Vector3(0.24 * s, 0.05, -0.25), g);
      const tgt = this.pivotPoint(ped, new Vector3());
      const pole = this.pivotPoint(new Vector3(0.35 * s, 0.1, -0.7), new Vector3());
      solveTwoBone(thigh, calf, foot, tgt, pole);
    }

    // ---- arms to the grips (or to the seat, or a fist pump at the finish)
    for (const s of [-1, 1] as const) {
      const sfx = s < 0 ? 'l' : 'r';
      const up = B[`upperarm_${sfx}`];
      const low = B[`lowerarm_${sfx}`];
      const hand = B[`hand_${sfx}`];
      if (!up || !low || !hand) continue;
      const grip = new Vector3(GRIP.x * s, GRIP.y, GRIP.z);
      if (g > 0.01 && p.grabKind === 0 && s > 0) grip.lerp(new Vector3(0.12, 0.05, 0.42), g);
      if (g > 0.01 && p.grabKind === 1) grip.y += 0.04 * g;
      if (this.celebrate > 0.01 && s > 0) grip.lerp(new Vector3(0.28, 1.05 + 0.08 * Math.sin(this.time * 9), -0.05), this.celebrate);
      const tgt = this.pivotPoint(grip, new Vector3());
      const pole = this.pivotPoint(new Vector3(0.75 * s, -0.15, 0.45), new Vector3());
      solveTwoBone(up, low, hand, tgt, pole);
    }

    // ---- blend with the clip pose by the IK weight (fades out in a crash, back in after it)
    if (this.ik < 0.999) {
      for (const [bone, q] of this.saved) bone.quaternion.copy(q.slerp(bone.quaternion, this.ik));
      B.pelvis.position.lerpVectors(pelvisPos, B.pelvis.position, this.ik);
    }
  }

  dispose() {
    this.mixer.stopAllAction();
    this.holder.removeFromParent();
  }
}
