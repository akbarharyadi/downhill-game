import {
  BufferAttribute,
  Color,
  MeshPhysicalNodeMaterial,
  Quaternion,
  type AnimationClip,
  type BufferGeometry,
  type Material,
  type MeshPhysicalMaterial,
  type MeshStandardMaterial,
  type Object3D,
  type SkinnedMesh,
} from 'three/webgpu';
import { mix, texture, uniform } from 'three/tsl';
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
      if (jersey && /^(upperarm|lowerarm)/i.test(name)) out[i] = 1;
    }
    g.setAttribute('fpHide', new BufferAttribute(out, 1));
  });
}

type FloatUniform = ReturnType<typeof uniform<'float'>>;
type ColorUniform = ReturnType<typeof uniform<'color'>>;

/** The grey of the primary team-colour areas in the textures (linear). */
const MASK_GREY = 0.62;

export interface RiderMaterials {
  /** The source material in the file to the material of this rider. */
  map: Map<Material, Material>;
  dispose(): void;
}

/**
 * One node material per source material for one rider: the team colour in the primary areas (blue channel of the ORM
 * texture, `mix(base, base * team / 0.62, mask)`), and the first-person mask (`hide`).
 */
export function riderMaterials(template: Object3D, team: Color, hide: FloatUniform): RiderMaterials {
  const teamU = uniform(team.clone());
  const map = new Map<Material, Material>();
  template.traverse((o) => {
    const m = o as SkinnedMesh;
    if (!m.isSkinnedMesh) return;
    for (const src of Array.isArray(m.material) ? m.material : [m.material]) {
      if (!map.has(src)) map.set(src, nodeMaterial(src as MeshPhysicalMaterial, teamU, hide));
    }
  });
  return {
    map,
    dispose() {
      for (const m of map.values()) m.dispose();
    },
  };
}

function nodeMaterial(src: MeshPhysicalMaterial, team: ColorUniform, hide: FloatUniform): MeshPhysicalNodeMaterial {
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
  if (base && orm) {
    const c = texture(base).rgb;
    m.colorNode = mix(c, c.mul(team.div(MASK_GREY)), texture(orm).b);
  } else if (base) {
    m.map = base;
  }
  m.maskNode = firstPersonMask(hide);
  return m;
}
