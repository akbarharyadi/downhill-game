import {
  AnimationMixer,
  ClampToEdgeWrapping,
  Frustum,
  Group,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshStandardNodeMaterial,
  Object3D,
  PlaneGeometry,
  Sphere,
  type AnimationAction,
  type AnimationClip,
  type Camera,
  type Material,
  type SkinnedMesh,
  type Texture,
  Vector3,
} from 'three/webgpu';
import { attribute, atan, cameraPosition, clamp, cos, float, floor, fract, mix, mod, positionGeometry, round, sin, texture, time, uv, vec2, vec3 } from 'three/tsl';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';
import type { VenueFiles } from '../assets/library';
import { ACTIVE_CLIPS, BODY_ORDER, ROW_SECONDS, impostorRow, type CrowdPlan } from './crowdPlan';
import { registerCutout } from './materials';
import type { Quality } from './renderer';
import { venueMaterial, venueTeam } from './venueMaterials';

/**
 * The crowd. Spectators within about 30 m of the camera are skinned characters (at most `skinned` of them, the nearest ones),
 * from crowd_spectators.glb: one clone with its own animation mixer per slot, a random phase and speed. All others are
 * impostor cards from the atlas (one InstancedMesh, one draw call): the card turns about Y toward the camera, and the
 * fragment shader picks the view direction and the animation frame from the atlas (USAGE.md of the venue assets).
 *
 * The crowd is off on Low and on every quality level it does not know (mobile classes); Medium has fewer.
 */

/** Atlas cell 64 x 128 px in a 4096 x 2560 atlas: 64 columns (8 directions x 8 frames) and 20 rows. */
const CELL_W = 64;
const CELL_H = 128;
const ATLAS_W = 4096;
const ATLAS_H = 2560;
/** Card size and the feet offset (m). */
const CARD_W = 1.3;
const CARD_H = 2.6;
const FEET = 0.05;
const MASK_GREY = 0.62;
const _pv = new Matrix4();
const _frustum = new Frustum();
const _sphere = new Sphere(new Vector3(), 1.6);

/** Distance (m) within which a spectator is a skinned character (up to the budget). */
const NEAR = 30;
/** A spectator that already has a character keeps it this much farther out. */
const KEEP = 4;
/** How many of the nearest characters cast shadows. */
const SHADOW_NEAR = 8;
/** Seconds a cheer lasts when the rider passes. */
const CHEER_TIME = 3.6;

/** What the crowd shows at a quality level. */
export interface CrowdBudget {
  /** Skinned characters at most. */
  skinned: number;
  /** Share of the planned spectators that are drawn. */
  share: number;
  shadows: boolean;
}

export function crowdBudget(q: { level: string }): CrowdBudget | null {
  switch (q.level) {
    case 'medium':
      return { skinned: 12, share: 0.5, shadows: false };
    case 'high':
      return { skinned: 30, share: 1, shadows: true };
    case 'ultra':
      return { skinned: 40, share: 1, shadows: true };
    // 'low' and every mobile-class level: no crowd.
    default:
      return null;
  }
}

/** Prop of each clip (props are skinned to hand_r; USAGE.md). */
const PROP_OF_CLIP: Record<string, string> = {
  Ring_Cowbell: 'prop_cowbell',
  Cheer_ArmsUp: 'prop_airhorn',
  Wave_Flag: 'prop_flag',
  Film_Phone: 'prop_phone',
};
/** Seconds of one atlas cycle of a clip: the near characters play at this speed too, so near and far agree. */
const ATLAS_SECONDS: Record<string, number> = { Idle_Sway: 1.6, Wave_Flag: 1.6, Ring_Cowbell: 0.64, Film_Phone: 1.6, Cheer_ArmsUp: 0.96, Clap: 0.8 };

interface Slot {
  body: number;
  root: Object3D;
  mixer: AnimationMixer;
  actions: Map<string, AnimationAction>;
  props: Map<string, Object3D>;
  spec: number;
  clip: string;
  cheerUntil: number;
  passed: boolean;
  tick: number;
  speed: number;
  shadow: boolean;
}

export class Crowd {
  readonly group = new Group();
  private slots: Slot[] = [];
  private templates: Object3D[] = [];
  private clips = new Map<string, AnimationClip>();
  private materials = new Map<Material, Material>();
  private own: Material[] = [];
  private impostors: InstancedMesh | null = null;
  private hide: InstancedBufferAttribute | null = null;
  private assigned = new Int32Array(0);
  private timer = 0;
  private now = 0;
  private spotCentre: { x: number; z: number; r: number; ids: number[] }[] = [];
  private perBody: number;
  private frameNo = 0;

  /** The crowd for this track and quality, or null when it is off or no crowd file loaded. */
  static create(files: VenueFiles, plan: CrowdPlan, quality: Quality): Crowd | null {
    const budget = crowdBudget(quality);
    if (!budget || !plan.spectators.length) return null;
    if (!files.crowd && !(files.impostorAlbedo && files.impostorNormal)) return null;
    return new Crowd(files, plan, budget);
  }

  private constructor(
    files: VenueFiles,
    private plan: CrowdPlan,
    private budget: CrowdBudget,
  ) {
    const n = plan.spectators.length;
    this.assigned = new Int32Array(n).fill(-1);
    this.perBody = Math.max(2, Math.ceil(budget.skinned / 6));
    // Spots: a bounding circle of the spectators of each spot, so that far spots are skipped quickly.
    const bySpot = new Map<number, number[]>();
    plan.spectators.forEach((s, i) => {
      if (!this.kept(i)) return;
      const list = bySpot.get(s.spot);
      if (list) list.push(i);
      else bySpot.set(s.spot, [i]);
    });
    for (const ids of bySpot.values()) {
      let cx = 0;
      let cz = 0;
      for (const i of ids) {
        cx += plan.spectators[i].x;
        cz += plan.spectators[i].z;
      }
      cx /= ids.length;
      cz /= ids.length;
      let r = 0;
      for (const i of ids) r = Math.max(r, Math.hypot(plan.spectators[i].x - cx, plan.spectators[i].z - cz));
      this.spotCentre.push({ x: cx, z: cz, r, ids });
    }
    if (files.impostorAlbedo && files.impostorNormal) this.buildImpostors(files.impostorAlbedo, files.impostorNormal);
    if (files.crowd) this.buildTemplates(files.crowd);
  }

  /** Medium draws every second spectator. */
  private kept(i: number): boolean {
    return this.budget.share >= 1 || i % 2 === 0;
  }

  // ------------------------------------------------------------------ impostors

  private buildImpostors(albedo: Texture, normal: Texture) {
    const sp = this.plan.spectators;
    const n = sp.length;
    for (const t of [albedo, normal]) {
      t.wrapS = t.wrapT = ClampToEdgeWrapping;
      t.anisotropy = 1;
    }
    const geo = new PlaneGeometry(CARD_W, CARD_H);
    geo.translate(0, CARD_H / 2, 0);
    const pos = new Float32Array(n * 4);
    const dat = new Float32Array(n * 4);
    const rate = new Float32Array(n);
    sp.forEach((s, i) => {
      const row = impostorRow(s.body, s.active);
      pos.set([s.x, s.y, s.z, s.scale], i * 4);
      dat.set([s.yaw, row, s.phase, this.kept(i) ? 0 : 1], i * 4);
      rate[i] = 1 / ROW_SECONDS[row];
    });
    this.hide = new InstancedBufferAttribute(dat, 4);
    geo.setAttribute('iPos', new InstancedBufferAttribute(pos, 4));
    geo.setAttribute('iData', this.hide);
    geo.setAttribute('iRate', new InstancedBufferAttribute(rate, 1));

    const iPos = attribute('iPos', 'vec4');
    const iData = attribute('iData', 'vec4');
    const iRate = attribute('iRate', 'float');
    const mat = new MeshStandardNodeMaterial({ roughness: 1, metalness: 0 });
    mat.alphaTest = 0.5;
    mat.envMapIntensity = 0.5;

    // Vertex: the card turns about Y toward the camera. Hidden instances (a skinned character stands there) collapse.
    const scale = iPos.w.mul(float(1).sub(iData.w));
    const toCam = cameraPosition.sub(iPos.xyz);
    const f2 = vec2(toCam.x, toCam.z).normalize();
    const right = vec3(f2.y, 0, f2.x.negate());
    mat.positionNode = iPos.xyz.add(right.mul(positionGeometry.x.mul(scale))).add(vec3(0, positionGeometry.y.sub(FEET).mul(scale), 0));

    // Fragment: direction and frame from the atlas. dir = round(atan2(local.x, local.z) / 45 deg) mod 8, where local is the
    // camera direction in the spectator's frame (the spectator faces +Z, rotated by yaw about Y).
    const cy = cos(iData.x);
    const sy = sin(iData.x);
    const lx = toCam.x.mul(cy).sub(toCam.z.mul(sy));
    const lz = toCam.x.mul(sy).add(toCam.z.mul(cy));
    const deg = atan(lx, lz).mul(180 / Math.PI);
    const dir = mod(round(deg.div(45)).add(8), 8);
    const frame = floor(fract(time.mul(iRate).add(iData.z)).mul(8));
    const col = dir.mul(8).add(frame);
    // Half a texel inside the cell, so that the neighbours do not bleed in.
    const px = clamp(uv().x.mul(CELL_W), 0.5, CELL_W - 0.5);
    const py = clamp(float(1).sub(uv().y).mul(CELL_H), 0.5, CELL_H - 0.5);
    const cellUv = vec2(col.mul(CELL_W).add(px).div(ATLAS_W), iData.y.mul(CELL_H).add(py).div(ATLAS_H));
    const a = texture(albedo, cellUv);
    const nrm = texture(normal, cellUv);
    // The team mask is in the alpha of the normal atlas (the 0.62 rule).
    mat.colorNode = mix(a.rgb, a.rgb.mul(venueTeam.div(MASK_GREY)), nrm.a);
    mat.opacityNode = a.a;
    mat.normalNode = nrm.rgb.mul(2).sub(1).normalize();
    registerCutout(mat, false);
    this.own.push(mat);

    const mesh = new InstancedMesh(geo, mat, n);
    const id = new Matrix4();
    for (let i = 0; i < n; i++) mesh.setMatrixAt(i, id);
    mesh.frustumCulled = false;
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    mesh.name = 'crowd_impostors';
    this.impostors = mesh;
    this.group.add(mesh);
  }

  // ------------------------------------------------------------------ skinned characters

  private convert(root: Object3D) {
    root.traverse((o) => {
      const m = o as Mesh;
      if (!m.isMesh) return;
      const src = m.material as Material;
      let conv = this.materials.get(src);
      if (!conv) {
        // Jackets and skin: matte (the first review render showed glossy plastic).
        conv = venueMaterial(src, { matte: true });
        this.materials.set(src, conv);
        this.own.push(conv);
      }
      m.material = conv;
      m.castShadow = this.budget.shadows;
      m.receiveShadow = true;
    });
  }

  private buildTemplates(gltf: { scene: Object3D; animations: AnimationClip[] }) {
    for (const c of gltf.animations) this.clips.set(c.name, c);
    for (let b = 0; b < BODY_ORDER.length; b++) {
      const t = cloneSkinned(gltf.scene);
      const keep = `spectator_${String(BODY_ORDER[b]).padStart(2, '0')}`;
      const drop: Object3D[] = [];
      t.traverse((o) => {
        if (/^spectator_\d\d$/.test(o.name) && o.name !== keep) drop.push(o);
      });
      for (const o of drop) o.removeFromParent();
      this.convert(t);
      this.templates.push(t);
    }
  }

  private makeSlot(body: number): Slot | null {
    const t = this.templates[body];
    if (!t) return null;
    const root = cloneSkinned(t);
    root.visible = false;
    this.group.add(root);
    const props = new Map<string, Object3D>();
    // The body, the hair and the props are bound to the same 65 joints, but the clone made one skeleton for each mesh: share
    // the first one, so each character updates its bones once and not three or four times.
    let first: SkinnedMesh | null = null;
    root.traverse((o) => {
      if (/^prop_/.test(o.name)) props.set(o.name, o);
      const sm = o as SkinnedMesh;
      if (!sm.isSkinnedMesh) return;
      if (!first) first = sm;
      else if (first.skeleton.bones.length === sm.skeleton.bones.length && first.skeleton.bones.every((b, i) => b.name === sm.skeleton.bones[i].name)) sm.bind(first.skeleton, sm.bindMatrix);
    });
    const slot: Slot = { body, root, mixer: new AnimationMixer(root), actions: new Map(), props, spec: -1, clip: '', cheerUntil: 0, passed: false, tick: 0, speed: 1, shadow: false };
    this.slots.push(slot);
    return slot;
  }

  private playClip(slot: Slot, name: string, fade: number, phase = -1) {
    const clip = this.clips.get(name);
    if (!clip || slot.clip === name) return;
    let act = slot.actions.get(name);
    if (!act) {
      act = slot.mixer.clipAction(clip);
      slot.actions.set(name, act);
    }
    const old = slot.clip ? slot.actions.get(slot.clip) : undefined;
    act.reset();
    act.timeScale = (clip.duration / (ATLAS_SECONDS[name] ?? clip.duration)) * slot.speed;
    // A new clip starts at the given phase, or at a phase of the character's own (a cheer must not start in step for everyone).
    act.time = (phase >= 0 ? phase : (slot.spec * 0.61803) % 1) * clip.duration;
    act.play();
    if (old && fade > 0) {
      act.fadeIn(fade);
      old.fadeOut(fade);
    } else if (old) old.stop();
    slot.clip = name;
    const prop = PROP_OF_CLIP[name];
    for (const [pn, po] of slot.props) po.visible = pn === prop;
  }

  private assignSlot(slot: Slot, i: number) {
    const s = this.plan.spectators[i];
    slot.spec = i;
    slot.passed = false;
    slot.cheerUntil = 0;
    slot.speed = 0.92 + ((i * 2654435761) % 1000) / 1000 * 0.16;
    slot.root.position.set(s.x, s.y, s.z);
    slot.root.rotation.y = s.yaw;
    slot.root.scale.setScalar(s.scale);
    slot.root.visible = true;
    this.assigned[i] = this.slots.indexOf(slot);
    slot.clip = '';
    slot.actions.forEach((a) => a.stop());
    this.playClip(slot, s.active ? ACTIVE_CLIPS[s.body] : 'Idle_Sway', 0, s.phase);
    this.setHide(i, 1);
  }

  private releaseSlot(slot: Slot) {
    if (slot.spec >= 0) {
      this.assigned[slot.spec] = -1;
      this.setHide(slot.spec, 0);
    }
    slot.spec = -1;
    slot.root.visible = false;
  }

  private setHide(i: number, v: number) {
    if (!this.hide) return;
    this.hide.setW(i, this.kept(i) ? v : 1);
    this.hide.needsUpdate = true;
  }

  /** Choose the nearest spectators within reach for the skinned slots. */
  private assign(camera: Camera) {
    if (!this.templates.length) return;
    const sp = this.plan.spectators;
    const cx = camera.position.x;
    const cz = camera.position.z;
    const cand: { i: number; d: number }[] = [];
    for (const c of this.spotCentre) {
      if (Math.hypot(c.x - cx, c.z - cz) > c.r + NEAR + KEEP) continue;
      for (const i of c.ids) {
        const d = Math.hypot(sp[i].x - cx, sp[i].z - cz);
        const had = this.assigned[i] >= 0;
        if (d < NEAR + (had ? KEEP : 0)) cand.push({ i, d: had ? d - KEEP : d });
      }
    }
    cand.sort((a, b) => a.d - b.d);
    const chosen = new Map<number, number>();
    for (let k = 0; k < Math.min(cand.length, this.budget.skinned); k++) chosen.set(cand[k].i, k);
    for (const slot of this.slots) if (slot.spec >= 0 && !chosen.has(slot.spec)) this.releaseSlot(slot);
    for (const i of chosen.keys()) {
      if (this.assigned[i] >= 0) continue;
      const body = sp[i].body;
      let slot = this.slots.find((s) => s.body === body && s.spec < 0);
      if (!slot && this.slots.filter((s) => s.body === body).length < this.perBody) slot = this.makeSlot(body) ?? undefined;
      if (slot) this.assignSlot(slot, i);
    }
    // Only the nearest characters cast shadows (each one is up to three more draws in the shadow pass).
    for (const slot of this.slots) {
      if (slot.spec < 0) continue;
      const want = this.budget.shadows && (chosen.get(slot.spec) ?? 99) < SHADOW_NEAR;
      if (want === slot.shadow) continue;
      slot.shadow = want;
      slot.root.traverse((o) => {
        if ((o as Mesh).isMesh) o.castShadow = want;
      });
    }
  }

  /** Per rendered frame. */
  update(dt: number, camera: Camera, riderS: number, moving: boolean) {
    this.now += dt;
    this.frameNo++;
    camera.updateMatrixWorld();
    _pv.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    _frustum.setFromProjectionMatrix(_pv);
    this.timer -= dt;
    if (this.timer <= 0) {
      this.timer = 0.2;
      this.assign(camera);
    }
    const cx = camera.position.x;
    const cz = camera.position.z;
    for (const slot of this.slots) {
      if (slot.spec < 0) continue;
      const s = this.plan.spectators[slot.spec];
      // The rider passes: cheer harder for a few seconds.
      const rel = riderS - s.s;
      if (moving && !slot.passed && rel > -8 && rel < 8) {
        slot.passed = true;
        slot.cheerUntil = this.now + CHEER_TIME + (slot.spec % 7) * 0.12;
        this.playClip(slot, ACTIVE_CLIPS[s.body] === 'Ring_Cowbell' ? 'Ring_Cowbell' : 'Cheer_ArmsUp', 0.25);
      } else if (slot.passed && rel < -20) slot.passed = false;
      if (slot.cheerUntil > 0 && this.now > slot.cheerUntil) {
        slot.cheerUntil = 0;
        this.playClip(slot, s.active ? ACTIVE_CLIPS[s.body] : 'Idle_Sway', 0.4);
      }
      // Characters out of the picture keep their pose; far characters update every second or third frame (with the time they missed).
      _sphere.center.set(s.x, s.y + 0.9, s.z);
      if (!_frustum.intersectsSphere(_sphere)) continue;
      const d = Math.hypot(s.x - cx, s.z - cz);
      const every = d > 24 ? 3 : d > 14 ? 2 : 1;
      slot.tick += dt;
      if (this.frameNo % every === 0) {
        slot.mixer.update(slot.tick);
        slot.tick = 0;
      }
    }
  }

  /** Debug: change how many skinned characters may be shown (0 shows impostors only). */
  debugSkinned(n: number) {
    this.budget = { ...this.budget, skinned: n };
    this.timer = 0;
  }

  debugInfo() {
    return {
      skinnedActive: this.slots.filter((s) => s.spec >= 0).length,
      slots: this.slots.length,
      impostors: this.plan.spectators.length,
      budget: this.budget,
    };
  }

  dispose() {
    for (const slot of this.slots) slot.mixer.stopAllAction();
    this.impostors?.dispose();
    this.impostors?.geometry.dispose();
    for (const m of this.own) m.dispose();
    this.group.removeFromParent();
  }
}
