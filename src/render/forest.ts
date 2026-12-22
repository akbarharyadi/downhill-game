import {
  Box3,
  BufferAttribute,
  BufferGeometry,
  DoubleSide,
  DynamicDrawUsage,
  Frustum,
  Group,
  InstancedMesh,
  LinearMipmapLinearFilter,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshStandardNodeMaterial,
  OrthographicCamera,
  Quaternion,
  RenderTarget,
  Scene,
  Sphere,
  Vector3,
  type Camera,
  type Material,
  type MeshStandardMaterial,
  type Texture,
  type WebGPURenderer,
} from 'three/webgpu';
import { mix, mrt, texture, uv, vec3 } from 'three/tsl';
import type { InstancePart } from '../assets/models';
import type { TreeLods } from '../assets/library';
import { cameraVelocity, registerCutout } from './materials';

/** A far-distance stand-in for a tree: two crossed alpha-tested quads with a rendered picture of the tree. */
export interface Impostor {
  geometry: BufferGeometry;
  material: Material;
  /** Free the picture, the quads and the material (when the trees it shows are replaced). */
  dispose(): void;
}

/**
 * Render the most detailed tree level into a texture (albedo only, linear) and build crossed quads with it.
 * Call once after the renderer is ready; the result is shared by every world.
 */
export function bakeImpostor(renderer: WebGPURenderer, trees: TreeLods): Impostor {
  const scene = new Scene();
  const parts = trees.lods[0];
  const box = new Box3();
  for (const p of parts) {
    const src = p.material as MeshStandardMaterial;
    const mat = new MeshBasicMaterial({ map: src.map ?? null, color: src.color, side: DoubleSide, alphaTest: src.alphaTest || 0 });
    const m = new Mesh(p.geometry, mat);
    scene.add(m);
    p.geometry.computeBoundingBox();
    box.union(p.geometry.boundingBox!);
  }
  const w = Math.max(box.max.x - box.min.x, box.max.z - box.min.z) * 1.02;
  const h = (box.max.y - box.min.y) * 1.02;
  const cam = new OrthographicCamera(-w / 2, w / 2, box.max.y + h * 0.01, box.min.y - h * 0.01, 0.1, w * 4);
  cam.position.set(0, 0, w * 2);
  cam.lookAt(0, 0, 0);
  cam.position.y = 0;
  const rt = new RenderTarget(256, Math.round((256 * h) / w / 4) * 4 || 512, { generateMipmaps: true, minFilter: LinearMipmapLinearFilter, depthBuffer: true });
  const prevTarget = renderer.getRenderTarget();
  const prevAlpha = renderer.getClearAlpha();
  renderer.setClearAlpha(0);
  renderer.setRenderTarget(rt);
  renderer.clear();
  renderer.render(scene, cam);
  renderer.setRenderTarget(prevTarget);
  renderer.setClearAlpha(prevAlpha);
  scene.traverse((o) => {
    const m = o as Mesh;
    if (m.isMesh) (m.material as Material).dispose();
  });

  // Two crossed quads from ground to tree top.
  const pos: number[] = [];
  const nrm: number[] = [];
  const uvs: number[] = [];
  const quad = (ax: number, az: number) => {
    const x0 = -ax * w * 0.5;
    const z0 = -az * w * 0.5;
    const x1 = ax * w * 0.5;
    const z1 = az * w * 0.5;
    const y0 = box.min.y;
    const y1 = box.max.y;
    pos.push(x0, y0, z0, x1, y0, z1, x1, y1, z1, x0, y0, z0, x1, y1, z1, x0, y1, z0);
    uvs.push(0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1);
    // Mostly-up normals: the quads light like a soft crown instead of a flat card.
    const n = new Vector3(-az * 0.35, 0.94, ax * 0.35).normalize();
    for (let i = 0; i < 6; i++) nrm.push(n.x, n.y, n.z);
  };
  quad(1, 0);
  quad(0, 1);
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  geometry.setAttribute('normal', new BufferAttribute(new Float32Array(nrm), 3));
  geometry.setAttribute('uv', new BufferAttribute(new Float32Array(uvs), 2));
  geometry.userData.shared = true;
  const tex: Texture = rt.texture;
  const material = new MeshStandardNodeMaterial({ side: DoubleSide, roughness: 0.95, metalness: 0, alphaTest: 0.5 });
  const sample = texture(tex, uv());
  // Darker low in the crown, like self-shadowing.
  material.colorNode = sample.rgb.mul(mix(vec3(0.55, 0.55, 0.55), vec3(1, 1, 1), uv().y));
  material.opacityNode = sample.a;
  material.mrtNode = mrt({ velocity: cameraVelocity() });
  registerCutout(material);
  material.userData.shared = true;
  return {
    geometry,
    material,
    dispose() {
      geometry.dispose();
      material.dispose();
      rt.dispose();
    },
  };
}

interface TreeInstance {
  x: number;
  y: number;
  z: number;
  /** Matrix elements (16 floats). */
  m: Float32Array;
  h: number;
  species: number;
}

/** Distances (metres) where a tree switches to the next level of detail. The last level is the impostor. */
export interface ForestLodSettings {
  distances: [number, number, number];
  shadowLods: number;
}

/** Instanced meshes of one species. */
interface SpeciesMeshes {
  lods: TreeLods;
  impostor: Impostor | null;
  lodMeshes: InstancedMesh[][];
  impostorMesh: InstancedMesh | null;
}

/**
 * All trees of a world, drawn with instancing in levels of detail (the meshes of each species and the impostor).
 * Each species has its own instanced meshes. The near levels are culled and sorted into buffers every frame;
 * the impostor buffers are refreshed less often.
 */
export class Forest {
  readonly group = new Group();
  private trees: TreeInstance[] = [];
  private species: SpeciesMeshes[];
  private frame = 0;
  private lastImpostorPos = new Vector3(1e9, 0, 0);
  private frustum = new Frustum();
  private projView = new Matrix4();
  private sphere = new Sphere();

  constructor(
    species: TreeLods[],
    impostors: (Impostor | null)[],
    private settings: ForestLodSettings,
  ) {
    this.species = species.map((lods, i) => ({ lods, impostor: impostors[i] ?? null, lodMeshes: [], impostorMesh: null }));
  }

  /** Add a tree of species number `species` (an index into the list given to the constructor). */
  add(x: number, y: number, z: number, scale: number, rot: number, species = 0) {
    const sp = Math.min(species, this.species.length - 1);
    const m = new Matrix4().compose(new Vector3(x, y, z), new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), rot), new Vector3(scale, scale, scale));
    this.trees.push({ x, y, z, m: new Float32Array(m.elements), h: this.species[sp].lods.height * scale, species: sp });
  }

  get count() {
    return this.trees.length;
  }

  /** Create the instanced meshes once all trees are added. */
  build() {
    const per = this.species.map(() => 0);
    for (const t of this.trees) per[t.species]++;
    this.species.forEach((sp, si) => {
      const n = Math.max(1, per[si]);
      sp.lods.lods.forEach((parts: InstancePart[], level) => {
        const meshes = parts.map((p) => {
          const im = new InstancedMesh(p.geometry, p.material, n);
          im.instanceMatrix.setUsage(DynamicDrawUsage);
          im.count = 0;
          im.frustumCulled = false;
          im.castShadow = level < this.settings.shadowLods;
          im.receiveShadow = true;
          this.group.add(im);
          return im;
        });
        sp.lodMeshes.push(meshes);
      });
      if (sp.impostor) {
        const im = new InstancedMesh(sp.impostor.geometry, sp.impostor.material, n);
        im.instanceMatrix.setUsage(DynamicDrawUsage);
        im.count = 0;
        im.frustumCulled = false;
        this.group.add(im);
        sp.impostorMesh = im;
      }
    });
  }

  /** Re-sort trees into levels for this camera. */
  update(camera: Camera) {
    const cam = camera.position;
    this.projView.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.projView);
    const [d0, d1, d2] = this.settings.distances;
    const lim = [d0 * d0, d1 * d1, d2 * d2];
    const limImp = Math.max(0, d2 - 25) ** 2;
    const sps = this.species;
    const counts = sps.map((sp) => sp.lodMeshes.map(() => 0));
    const arrays = sps.map((sp) => sp.lodMeshes.map((ms) => ms.map((im) => im.instanceMatrix.array as Float32Array)));
    const refreshImpostors = this.frame++ % 12 === 0 || cam.distanceToSquared(this.lastImpostorPos) > 400;
    const ic = sps.map(() => 0);
    const iarr = sps.map((sp) => sp.impostorMesh?.instanceMatrix.array as Float32Array | undefined);
    for (const t of this.trees) {
      const dx = t.x - cam.x;
      const dz = t.z - cam.z;
      const dy = t.y + t.h * 0.5 - cam.y;
      const dd = dx * dx + dy * dy + dz * dz;
      const si = t.species;
      const levels = sps[si].lodMeshes.length;
      // The impostor band starts a little inside the last mesh level, so no tree goes missing between refreshes.
      const ia = iarr[si];
      if (refreshImpostors && ia && dd >= limImp) {
        ia.set(t.m, ic[si] * 16);
        ic[si]++;
      }
      if (dd >= lim[2] || !levels) continue;
      // Generous radius so shadows of trees just outside the view still fall into it.
      this.sphere.center.set(t.x, t.y + t.h * 0.5, t.z);
      this.sphere.radius = t.h * 0.6 + 25;
      if (!this.frustum.intersectsSphere(this.sphere)) continue;
      const level = Math.min(levels - 1, dd < lim[0] ? 0 : dd < lim[1] ? 1 : 2);
      const c = counts[si][level]++;
      for (const arr of arrays[si][level]) arr.set(t.m, c * 16);
    }
    sps.forEach((sp, si) => {
      sp.lodMeshes.forEach((ms, level) => {
        for (const im of ms) {
          im.count = counts[si][level];
          im.instanceMatrix.clearUpdateRanges();
          im.instanceMatrix.addUpdateRange(0, counts[si][level] * 16);
          im.instanceMatrix.needsUpdate = true;
        }
      });
      if (refreshImpostors && sp.impostorMesh) {
        sp.impostorMesh.count = ic[si];
        sp.impostorMesh.instanceMatrix.clearUpdateRanges();
        sp.impostorMesh.instanceMatrix.addUpdateRange(0, ic[si] * 16);
        sp.impostorMesh.instanceMatrix.needsUpdate = true;
      }
    });
    if (refreshImpostors) this.lastImpostorPos.copy(cam);
  }

  setShadowLods(n: number) {
    this.settings.shadowLods = n;
    for (const sp of this.species) sp.lodMeshes.forEach((ms, level) => ms.forEach((im) => (im.castShadow = level < n)));
  }

  dispose() {
    for (const sp of this.species) {
      for (const ms of sp.lodMeshes) for (const im of ms) im.dispose();
      sp.impostorMesh?.dispose();
    }
    this.group.removeFromParent();
  }
}
