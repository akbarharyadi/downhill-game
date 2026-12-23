import { Matrix4, Quaternion, Vector3, type Bone, type Object3D } from 'three/webgpu';
import { J, RAG_BONES, RN } from '../motion/ragdoll';

const _m = new Matrix4();
const _u = new Vector3();
const _r = new Vector3();
const _f = new Vector3();
const _a = new Vector3();
const _b = new Vector3();
const _q = new Quaternion();
const _q2 = new Quaternion();
const _pq = new Quaternion();
const _fp = new Quaternion();
const _fc = new Quaternion();
const _fh = new Quaternion();

/** Rotation whose y axis is `up` and whose x axis is `right` made square to it. */
function basis(up: Vector3, right: Vector3, out: Quaternion): Quaternion {
  _u.copy(up).normalize();
  _r.copy(right).addScaledVector(_u, -right.dot(_u));
  if (_r.lengthSq() < 1e-10) _r.set(1, 0, 0).addScaledVector(_u, -_u.x);
  _r.normalize();
  _f.crossVectors(_r, _u);
  _m.makeBasis(_r, _u, _f);
  return out.setFromRotationMatrix(_m);
}

function pt(p: ArrayLike<number>, i: number, out: Vector3): Vector3 {
  return out.set(p[i * 3], p[i * 3 + 1], p[i * 3 + 2]);
}

/** The three torso frames from ragdoll points: pelvis (hips), chest (shoulders) and head (neck direction). */
function frames(p: ArrayLike<number>, fp: Quaternion, fc: Quaternion, fh: Quaternion) {
  const up = pt(p, J.Chest, new Vector3()).sub(pt(p, J.Pelvis, _a));
  basis(up, pt(p, J.HiR, new Vector3()).sub(pt(p, J.HiL, _a)), fp);
  const sh = pt(p, J.ShR, new Vector3()).sub(pt(p, J.ShL, _a));
  basis(up, sh, fc);
  basis(pt(p, J.Head, new Vector3()).sub(pt(p, J.Chest, _a)), sh, fh);
}

/** Set a bone's world rotation (its parent's world matrix must be current). */
function setWorldQuat(bone: Object3D, q: Quaternion) {
  bone.parent!.getWorldQuaternion(_pq);
  bone.quaternion.copy(_pq.invert().multiply(q));
  bone.updateMatrixWorld(true);
}

/** Rotate a bone in world space so that direction `from` turns to `to` (the smallest rotation). */
function aim(bone: Object3D, from: Vector3, to: Vector3) {
  if (from.lengthSq() < 1e-10 || to.lengthSq() < 1e-10) return;
  _q.setFromUnitVectors(from.normalize(), to.normalize());
  bone.getWorldQuaternion(_q2);
  _q2.premultiply(_q);
  setWorldQuat(bone, _q2);
}

/**
 * Maps the ragdoll's joint points onto the skeleton. The torso bones take their rotation from frames built on the
 * points (pelvis from the hips, chest from the shoulders, head from the neck), with offsets measured once in the bind
 * pose, so the mapping does not depend on the pose at the crash. The limb bones turn the smallest way toward their
 * child point (their twist stays as it was). Hands and feet keep their own rotation (the grip, the flat foot).
 */
export class RagdollSkeleton {
  private bones: (Bone | undefined)[];
  private spine: (Bone | undefined)[];
  /** Bind offsets: pelvis to the pelvis frame; spine_01/02 to both frames; spine_03 to the chest frame; neck and head to the head frame. */
  private off = new Map<string, Quaternion>();
  ok = false;

  constructor(find: (name: string) => Bone | undefined) {
    this.bones = RAG_BONES.map((n) => find(n));
    this.spine = ['spine_01', 'spine_02', 'neck_01'].map((n) => find(n));
  }

  /** Measure the offsets. Call once with the skeleton in its bind pose and the world matrices current. */
  bind() {
    if (this.bones.some((b) => !b)) return;
    const p = new Float32Array(RN * 3);
    this.capture(p);
    frames(p, _fp, _fc, _fh);
    const wq = (b: Bone) => b.getWorldQuaternion(new Quaternion());
    const rel = (frame: Quaternion, b: Bone | undefined) => (b ? frame.clone().invert().multiply(wq(b)) : new Quaternion());
    const B = this.bones as Bone[];
    this.off.set('pelvis', rel(_fp, B[J.Pelvis]));
    this.off.set('sp1p', rel(_fp, this.spine[0]));
    this.off.set('sp1c', rel(_fc, this.spine[0]));
    this.off.set('sp2p', rel(_fp, this.spine[1]));
    this.off.set('sp2c', rel(_fc, this.spine[1]));
    this.off.set('chest', rel(_fc, B[J.Chest]));
    this.off.set('neck', rel(_fh, this.spine[2]));
    this.off.set('head', rel(_fh, B[J.Head]));
    this.ok = true;
  }

  /** World positions of the ragdoll joints (RN x 3). */
  capture(out: Float32Array) {
    for (let i = 0; i < RN; i++) {
      const b = this.bones[i];
      if (!b) continue;
      b.getWorldPosition(_a);
      out[i * 3] = _a.x;
      out[i * 3 + 1] = _a.y;
      out[i * 3 + 2] = _a.z;
    }
  }

  /** Pose the skeleton from ragdoll points (world space). */
  apply(p: ArrayLike<number>) {
    if (!this.ok) return;
    const B = this.bones as Bone[];
    const O = this.off;
    frames(p, _fp, _fc, _fh);
    const pel = B[J.Pelvis];
    pel.parent!.updateMatrixWorld(true);
    pel.position.copy(pel.parent!.worldToLocal(pt(p, J.Pelvis, _b)));
    setWorldQuat(pel, _q.copy(_fp).multiply(O.get('pelvis')!));
    const sp = (b: Bone | undefined, kp: string, kc: string, t: number) => {
      if (!b) return;
      const a = _fp.clone().multiply(O.get(kp)!);
      const c = _fc.clone().multiply(O.get(kc)!);
      setWorldQuat(b, a.slerp(c, t));
    };
    sp(this.spine[0], 'sp1p', 'sp1c', 0.33);
    sp(this.spine[1], 'sp2p', 'sp2c', 0.67);
    setWorldQuat(B[J.Chest], _q.copy(_fc).multiply(O.get('chest')!));
    if (this.spine[2]) setWorldQuat(this.spine[2], _q.copy(_fh).multiply(O.get('neck')!));
    setWorldQuat(B[J.Head], _q.copy(_fh).multiply(O.get('head')!));
    // Limbs: each bone turns toward the point of its child joint.
    for (const [a, b, c] of [
      [J.ShL, J.ElL, J.HaL],
      [J.ShR, J.ElR, J.HaR],
      [J.HiL, J.KnL, J.FoL],
      [J.HiR, J.KnR, J.FoR],
    ]) {
      const up = B[a];
      const low = B[b];
      up.getWorldPosition(_a);
      low.getWorldPosition(_b);
      aim(up, _b.clone().sub(_a), pt(p, b, new Vector3()).sub(_a));
      low.getWorldPosition(_a);
      B[c].getWorldPosition(_b);
      aim(low, _b.clone().sub(_a), pt(p, c, new Vector3()).sub(_a));
    }
  }
}
