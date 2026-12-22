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
import { mix, mrt, texture, uv, vec2, vec3 } from 'three/tsl';
import type { InstancePart } from '../assets/models';
import type { TreeLods } from '../assets/library';

/** A far-distance stand-in for a tree: two crossed alpha-tested quads with a rendered picture of the tree. */
export interface Impostor {
  geometry: BufferGeometry;
  material: Material;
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
  material.mrtNode = mrt({ velocity: vec2(0, 0) });
  material.userData.shared = true;
  return { geometry, material };
}

interface TreeInstance {
  x: number;
  y: number;
  z: number;
  /** Matrix elements (16 floats). */
  m: Float32Array;
  h: number;
}

/** Distances (metres) where a tree switches to the next level of detail. The last level is the impostor. */
export interface ForestLodSettings {
  distances: [number, number, number];
  shadowLods: number;
}

/**
 * All trees of a world, drawn with instancing in four levels of detail (three meshes and the impostor).
 * The near levels are culled and sorted into buffers every frame; the impostor buffer is refreshed less often.
 */
export class Forest {
  readonly group = new Group();
  private trees: TreeInstance[] = [];
  private lodMeshes: InstancedMesh[][] = [];
  private impostorMesh: InstancedMesh | null = null;
  private frame = 0;
  private lastImpostorPos = new Vector3(1e9, 0, 0);
  private frustum = new Frustum();
  private projView = new Matrix4();
  private sphere = new Sphere();

  constructor(
    private lods: TreeLods,
    private impostor: Impostor | null,
    private settings: ForestLodSettings,
  ) {}

  add(x: number, y: number, z: number, scale: number, rot: number) {
    const m = new Matrix4().compose(new Vector3(x, y, z), new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), rot), new Vector3(scale, scale, scale));
    this.trees.push({ x, y, z, m: new Float32Array(m.elements), h: this.lods.height * scale });
  }

  get count() {
    return this.trees.length;
  }

  /** Create the instanced meshes once all trees are added. */
  build() {
    const n = this.trees.length;
    this.lods.lods.forEach((parts: InstancePart[], level) => {
      const meshes = parts.map((p) => {
        const im = new InstancedMesh(p.geometry, p.material, Math.max(1, n));
        im.instanceMatrix.setUsage(DynamicDrawUsage);
        im.count = 0;
        im.frustumCulled = false;
        im.castShadow = level < this.settings.shadowLods;
        im.receiveShadow = true;
        this.group.add(im);
        return im;
      });
      this.lodMeshes.push(meshes);
    });
    if (this.impostor) {
      const im = new InstancedMesh(this.impostor.geometry, this.impostor.material, Math.max(1, n));
      im.instanceMatrix.setUsage(DynamicDrawUsage);
      im.count = 0;
      im.frustumCulled = false;
      this.group.add(im);
      this.impostorMesh = im;
    }
  }

  /** Re-sort trees into levels for this camera. */
  update(camera: Camera) {
    const cam = camera.position;
    this.projView.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.projView);
    const [d0, d1, d2] = this.settings.distances;
    const lim = [d0 * d0, d1 * d1, d2 * d2];
    const limImp = Math.max(0, d2 - 25) ** 2;
    const counts = this.lodMeshes.map(() => 0);
    const arrays = this.lodMeshes.map((ms) => ms.map((im) => im.instanceMatrix.array as Float32Array));
    const levels = this.lodMeshes.length;
    const refreshImpostors = this.impostorMesh && (this.frame++ % 12 === 0 || cam.distanceToSquared(this.lastImpostorPos) > 400);
    let ic = 0;
    const iarr = this.impostorMesh?.instanceMatrix.array as Float32Array | undefined;
    for (const t of this.trees) {
      const dx = t.x - cam.x;
      const dz = t.z - cam.z;
      const dy = t.y + t.h * 0.5 - cam.y;
      const dd = dx * dx + dy * dy + dz * dz;
      // The impostor band starts a little inside the last mesh level, so no tree goes missing between refreshes.
      if (refreshImpostors && iarr && dd >= limImp) {
        iarr.set(t.m, ic * 16);
        ic++;
      }
      if (dd >= lim[2] || !levels) continue;
      // Generous radius so shadows of trees just outside the view still fall into it.
      this.sphere.center.set(t.x, t.y + t.h * 0.5, t.z);
      this.sphere.radius = t.h * 0.6 + 25;
      if (!this.frustum.intersectsSphere(this.sphere)) continue;
      const level = Math.min(levels - 1, dd < lim[0] ? 0 : dd < lim[1] ? 1 : 2);
      const c = counts[level]++;
      for (const arr of arrays[level]) arr.set(t.m, c * 16);
    }
    this.lodMeshes.forEach((ms, level) => {
      for (const im of ms) {
        im.count = counts[level];
        im.instanceMatrix.clearUpdateRanges();
        im.instanceMatrix.addUpdateRange(0, counts[level] * 16);
        im.instanceMatrix.needsUpdate = true;
      }
    });
    if (refreshImpostors && this.impostorMesh) {
      this.impostorMesh.count = ic;
      this.impostorMesh.instanceMatrix.clearUpdateRanges();
      this.impostorMesh.instanceMatrix.addUpdateRange(0, ic * 16);
      this.impostorMesh.instanceMatrix.needsUpdate = true;
      this.lastImpostorPos.copy(cam);
    }
  }

  setShadowLods(n: number) {
    this.settings.shadowLods = n;
    this.lodMeshes.forEach((ms, level) => ms.forEach((im) => (im.castShadow = level < n)));
  }

  dispose() {
    for (const ms of this.lodMeshes) for (const im of ms) im.dispose();
    this.impostorMesh?.dispose();
    this.group.removeFromParent();
  }
}
