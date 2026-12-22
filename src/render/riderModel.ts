import {
  BufferAttribute,
  InterleavedBuffer,
  InterleavedBufferAttribute,
  Color,
  Matrix4,
  MeshPhysicalNodeMaterial,
  Quaternion,
  type AnimationClip,
  type BufferGeometry,
  type Material,
  type MeshPhysicalMaterial,
  type MeshStandardMaterial,
  type Object3D,
  type SkinnedMesh,
  Vector3,
} from 'three/webgpu';
import { attribute, dot, float, fract, mix, positionLocal, screenCoordinate, sin, smoothstep, texture, uniform, vec2, vec3 } from 'three/tsl';
import { firstPersonMask, fpValue } from './riderKit';

/**
 * The Blender rider model (public/assets/models/rider_mtb.glb): one skeleton (the Quaternius rig), the meshes LOD0_* and
 * LOD1_* in the same bind pose, three materials with their own textures (M_Cloth, M_Gear, M_Body) and the lens
 * material, one morph target `AttackDrape` on the jersey and the clip `Grip_Pose` for the fingers.
 * RIG_AND_MATERIALS.md of the model describes them. This file holds what the game needs to use it:
 * per-rider materials with the team colour from the mask, the first-person hiding values and the grip pose.
 */

/** The model is usable when it has the LOD meshes, the jersey and the grip clip. */
export function isRiderModel(scene: Object3D, clips: AnimationClip[]): boolean {
  let jersey = false;
  let lod1 = false;
  scene.traverse((o) => {
    if (o.name === 'LOD0_Jersey') jersey = true;
    if (o.name.startsWith('LOD1_')) lod1 = true;
  });
  return jersey && lod1 && clips.some((c) => c.name === 'Grip_Pose');
}

/** Local finger rotations of the clip Grip_Pose (its first keyframe), by bone name. */
export function gripPose(clips: AnimationClip[]): Map<string, Quaternion> {
  const out = new Map<string, Quaternion>();
  const clip = clips.find((c) => c.name === 'Grip_Pose');
  for (const t of clip?.tracks ?? []) {
    const dot = t.name.lastIndexOf('.');
    if (t.name.slice(dot + 1) !== 'quaternion' || t.values.length < 4) continue;
    const q = new Quaternion(t.values[0], t.values[1], t.values[2], t.values[3]);
    // A channel that is all zeros is not a rotation (it would break the finger): keep the clip's own value.
    if (!(q.lengthSq() >= 0.5)) continue;
    out.set(t.name.slice(0, dot), q);
  }
  return out;
}

/**
 * Vertex attribute `fpHide` per mesh (once, on the shared geometry): what the first-person cameras do not draw,
 * from the bone that moves each vertex most (see fpValue). The shorts also hide the thighs, like the old loose pants.
 */
export function addFirstPersonValues(template: Object3D) {
  template.traverse((o) => {
    const sm = o as SkinnedMesh;
    if (!sm.isSkinnedMesh) return;
    const g = sm.geometry as BufferGeometry;
    if (g.getAttribute('fpHide')) return;
    const idx = g.getAttribute('skinIndex');
    const wt = g.getAttribute('skinWeight');
    const out = new Float32Array(g.getAttribute('position').count);
    const shorts = /Shorts/.test(sm.name);
    const jersey = /Jersey/.test(sm.name);
    // `fpFade`: for the forearm sleeve of the jersey, the place along the forearm (0 at the elbow, 1 at the wrist, from
    // the bind pose); 1 elsewhere. The first-person cameras draw the sleeve from mid-forearm on with a soft, dithered
    // edge (a cut per vertex would be ragged).
    const fade = new Float32Array(out.length).fill(1);
    const bones = sm.skeleton.bones;
    const inv = sm.skeleton.boneInverses;
    const pos = g.getAttribute('position');
    const bindPos = (bi: number) => new Vector3().setFromMatrixPosition(new Matrix4().copy(inv[bi]).invert());
    const handOf = new Map<number, number>();
    bones.forEach((b, k) => {
      const m = /^lowerarm_(l|r)$/i.exec(b.name);
      if (m) handOf.set(k, bones.findIndex((x) => x.name.toLowerCase() === `hand_${m[1].toLowerCase()}`));
    });
    const _v = new Vector3();
    for (let i = 0; i < out.length; i++) {
      let best = 0;
      let bi = 0;
      for (let k = 0; k < 4; k++) {
        const w = wt.getComponent(i, k);
        if (w > best) {
          best = w;
          bi = idx.getComponent(i, k);
        }
      }
      const name = sm.skeleton.bones[bi]?.name ?? '';
      out[i] = shorts && /^thigh/i.test(name) ? 1 : fpValue(name);
      // Both cameras sit close to the arms and the wide lens makes the sleeves huge, with a ragged cut: the sleeve is
      // not drawn at all (a partial cut looks ragged from inside); the gloves stay. Shadows keep them.
      if (jersey) {
        // The jersey is cut by `fpFade` alone (the fpHide rule passes everywhere): -1 (never drawn) on the torso and
        // the upper arm, the place along the forearm on the forearm, 1 on the hand. A triangle between them is cut
        // where the interpolated value crosses the threshold, so the edge is a clean line.
        out[i] = 0;
        const hand = handOf.get(bi) ?? -1;
        if (hand >= 0) {
          const A = bindPos(bi);
          const H = bindPos(hand).sub(A);
          _v.fromBufferAttribute(pos, i).applyMatrix4(sm.bindMatrix).sub(A);
          fade[i] = Math.max(-1, Math.min(1, _v.dot(H) / Math.max(1e-6, H.lengthSq())));
        } else fade[i] = /^hand|^(thumb|index|middle|ring|pinky)/i.test(name) ? 1 : -1;
      }
    }
    g.setAttribute('fpFade', new BufferAttribute(fade, 1));
    g.setAttribute('fpHide', new BufferAttribute(out, 1));
  });
}

/**
 * Vertex attributes for the secondary motion (once, on the shared geometry): `flap` (0..1) where the jersey may flutter
 * in the wind (the hem and the back most, the sleeves a little) and `strap` (0..1) on the back part of the goggle strap
 * (it follows a spring "bone" behind the head). Every skinned mesh gets both (zeros where they do not apply), because
 * the meshes share their materials.
 */
export function addClothValues(template: Object3D) {
  template.traverse((o) => {
    const sm = o as SkinnedMesh;
    if (!sm.isSkinnedMesh) return;
    const g = sm.geometry as BufferGeometry;
    if (g.getAttribute('flap')) return;
    const pos = g.getAttribute('position');
    const flap = new Float32Array(pos.count);
    const strap = new Float32Array(pos.count);
    const jersey = /Jersey/.test(sm.name);
    const isStrap = /GoggleStrap/.test(sm.name);
    const idx = g.getAttribute('skinIndex');
    const wt = g.getAttribute('skinWeight');
    const v = new Vector3();
    // Bind pose in the model: y up, the rider faces +z; the head is near y 1.6 to 1.7.
    let headZ = 0;
    if (isStrap) {
      let n = 0;
      for (let i = 0; i < pos.count; i++) {
        headZ += v.fromBufferAttribute(pos, i).applyMatrix4(sm.bindMatrix).z;
        n++;
      }
      headZ /= Math.max(1, n);
    }
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(sm.bindMatrix);
      if (jersey) {
        let best = 0;
        let bi = 0;
        for (let k = 0; k < 4; k++) {
          const w = wt.getComponent(i, k);
          if (w > best) {
            best = w;
            bi = idx.getComponent(i, k);
          }
        }
        const name = sm.skeleton.bones[bi]?.name ?? '';
        const hem = Math.min(1, Math.max(0, (1.2 - v.y) / 0.22));
        const back = v.z < 0 ? 1 : 0.45;
        flap[i] = /arm/i.test(name) ? 0.35 : hem * hem * back;
      }
      // The strap's back half (behind the middle of the head) swings; the front at the goggles stays.
      if (isStrap) strap[i] = Math.min(1, Math.max(0, (headZ - v.z) / 0.06));
    }
    // One interleaved vertex buffer for the four per-vertex values (WebGPU allows only 8 vertex buffers per pipeline;
    // the skinned meshes already use position, normal, uv, tangent, skin index and skin weight).
    const fpHide = g.getAttribute('fpHide');
    const fpFade = g.getAttribute('fpFade');
    const data = new Float32Array(pos.count * 4);
    for (let i = 0; i < pos.count; i++) {
      data[i * 4] = fpHide ? fpHide.getX(i) : 0;
      data[i * 4 + 1] = fpFade ? fpFade.getX(i) : 1;
      data[i * 4 + 2] = flap[i];
      data[i * 4 + 3] = strap[i];
    }
    const ib = new InterleavedBuffer(data, 4);
    g.setAttribute('fpHide', new InterleavedBufferAttribute(ib, 1, 0));
    g.setAttribute('fpFade', new InterleavedBufferAttribute(ib, 1, 1));
    g.setAttribute('flap', new InterleavedBufferAttribute(ib, 1, 2));
    g.setAttribute('strap', new InterleavedBufferAttribute(ib, 1, 3));
  });
}

type FloatUniform = ReturnType<typeof uniform<'float'>>;
type ColorUniform = ReturnType<typeof uniform<'color'>>;

/** The grey of the primary team-colour areas in the textures (linear). */
const MASK_GREY = 0.62;

/** Per-rider values of the secondary motion: jersey flutter (time, amplitude) and the strap's offset (model space). */
export interface ClothUniforms {
  time: FloatUniform;
  amp: FloatUniform;
  strap: ReturnType<typeof uniform<'vec3'>>;
}

export interface RiderMaterials {
  /** The source material in the file to the material of this rider. */
  map: Map<Material, Material>;
  cloth: ClothUniforms;
  /** The gloves: all of the glove is in the team colour (the file has grey gloves). */
  glove: Material | null;
  dispose(): void;
}

/**
 * One node material per source material for one rider: the team colour in the primary areas (blue channel of the ORM
 * texture, `mix(base, base * team / 0.62, mask)`), and the first-person mask (`hide`).
 */
export function riderMaterials(template: Object3D, team: Color, hide: FloatUniform, clothOn = true): RiderMaterials {
  const teamU = uniform(team.clone());
  const cloth: ClothUniforms = { time: uniform(0), amp: uniform(0), strap: uniform(new Vector3()) };
  const map = new Map<Material, Material>();
  let glove: Material | null = null;
  template.traverse((o) => {
    const m = o as SkinnedMesh;
    if (!m.isSkinnedMesh) return;
    for (const src of Array.isArray(m.material) ? m.material : [m.material]) {
      if (!map.has(src)) map.set(src, nodeMaterial(src as MeshPhysicalMaterial, teamU, hide, false, clothOn ? cloth : null));
      if (!glove && /Gloves/.test(m.name)) glove = nodeMaterial(src as MeshPhysicalMaterial, teamU, hide, true, null);
    }
  });
  return {
    map,
    cloth,
    glove,
    dispose() {
      for (const m of map.values()) m.dispose();
      glove?.dispose();
    },
  };
}

/**
 * First-person mask of the rider model: the `fpHide` rule of firstPersonMask, and the sleeve from mid-forearm on (the
 * attribute `fpFade`, see addFirstPersonValues) with a soft edge from screen-space dither noise (TRAA smooths it).
 */
function modelMask(hide: FloatUniform) {
  const fade = attribute('fpFade', 'float');
  const noise = fract(fract(dot(screenCoordinate.xy, vec2(0.06711056, 0.00583715))).mul(52.9829189));
  // Helmet camera (hide 1): from mid-forearm on. Chest camera (hide 2): most of the forearm (it sees the elbows).
  const cut = hide.greaterThan(1.5).select(float(0.3), float(0.45));
  const sleeve = smoothstep(cut, cut.add(0.1), fade).greaterThan(noise);
  return firstPersonMask(hide).and(hide.lessThan(0.5).or(sleeve));
}

function nodeMaterial(src: MeshPhysicalMaterial, team: ColorUniform, hide: FloatUniform, glove: boolean, cloth: ClothUniforms | null): MeshPhysicalNodeMaterial {
  const m = new MeshPhysicalNodeMaterial();
  m.name = src.name;
  m.side = src.side;
  m.roughness = src.roughness;
  m.metalness = src.metalness;
  m.color.copy(src.color);
  m.emissive.copy(src.emissive);
  m.emissiveIntensity = src.emissiveIntensity;
  m.normalMap = src.normalMap;
  m.normalScale.copy(src.normalScale);
  m.roughnessMap = src.roughnessMap;
  m.metalnessMap = src.metalnessMap;
  m.aoMap = src.aoMap;
  m.aoMapIntensity = src.aoMapIntensity;
  m.envMapIntensity = src.envMapIntensity;
  if (src.sheen > 0) {
    m.sheen = src.sheen;
    m.sheenColor.copy(src.sheenColor);
    m.sheenRoughness = src.sheenRoughness;
  }
  // ORM: R occlusion, G roughness, B the team-colour mask (metalnessFactor is 0, so B never acts as metalness).
  const base = (src as MeshStandardMaterial).map;
  const orm = src.metalnessMap ?? src.aoMap;
  if (base && orm && glove) {
    // Gloves: the team colour over the whole glove. The detail of the texture (dark seams and pads) stays as shade;
    // the factor is capped so a bright texel does not push the colour past the team colour (it overexposed in sunlight).
    const c = texture(base).rgb;
    m.colorNode = c.div(MASK_GREY).clamp(0.3, 0.9).mul(team);
  } else if (base && orm) {
    const c = texture(base).rgb;
    m.colorNode = mix(c, c.mul(team.div(MASK_GREY)), texture(orm).b);
  } else if (base) {
    m.map = base;
  }
  m.maskNode = modelMask(hide);
  if (cloth) {
    // After skinning, in the model's own space (forward +z): the jersey hem and the back flutter backward and up and
    // down in waves that run along the body; the goggle strap's back half follows its spring offset.
    const p = positionLocal;
    const flap = attribute('flap', 'float');
    const strap = attribute('strap', 'float');
    const ph = cloth.time.mul(21).add(p.y.mul(9)).add(p.x.mul(5));
    const wave = sin(ph).mul(0.65).add(sin(ph.mul(1.73).add(1.3)).mul(0.35));
    const a = cloth.amp.mul(flap);
    const off = vec3(sin(ph.mul(0.7)).mul(a).mul(0.25), wave.mul(a).mul(0.45), wave.abs().mul(a).negate());
    m.positionNode = p.add(off).add(cloth.strap.mul(strap));
  }
  return m;
}
