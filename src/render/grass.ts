import {
  BufferAttribute,
  BufferGeometry,
  DoubleSide,
  Group,
  InstancedMesh,
  Matrix4,
  MeshStandardNodeMaterial,
  Quaternion,
  Vector3,
  type Material,
} from 'three/webgpu';
import { attribute, cos, float, hash, instanceIndex, mix, positionLocal, sin, time, transformNormalToView, vec3 } from 'three/tsl';
import { Rng } from '../util/rng';

/** One clump of grass blades, about 0.5 m wide. Attribute `blade` is 0 at the root and 1 at the tip. */
function clumpGeometry(): BufferGeometry {
  const rng = new Rng(4242);
  const pos: number[] = [];
  const nrm: number[] = [];
  const bl: number[] = [];
  const BLADES = 9;
  for (let b = 0; b < BLADES; b++) {
    const a = rng.next() * Math.PI * 2;
    const r = Math.sqrt(rng.next()) * 0.22;
    const cx = Math.cos(a) * r;
    const cz = Math.sin(a) * r;
    const h = 0.28 + rng.next() * 0.32;
    const w = 0.022 + rng.next() * 0.018;
    const face = rng.next() * Math.PI;
    const fx = Math.cos(face);
    const fz = Math.sin(face);
    // The blade leans outwards from the clump centre.
    const lean = 0.12 + rng.next() * 0.18;
    const lx = cx === 0 ? 0 : (cx / (r || 1)) * lean;
    const lz = cz === 0 ? 0 : (cz / (r || 1)) * lean;
    const p = (t: number, side: number) => {
      const ww = w * (1 - t) * side;
      return [cx + fx * ww + lx * t * t * h, h * t, cz + fz * ww + lz * t * t * h];
    };
    const v = [p(0, -1), p(0, 1), p(0.55, -1), p(0.55, 1), p(1, 0)];
    const ts = [0, 0, 0.55, 0.55, 1];
    const tri = [0, 1, 2, 1, 3, 2, 2, 3, 4];
    for (const i of tri) {
      pos.push(...v[i]);
      // Up-facing normals: the grass lights like the ground it grows on.
      nrm.push(fz * 0.25, 0.95, -fx * 0.25);
      bl.push(ts[i]);
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('normal', new BufferAttribute(new Float32Array(nrm), 3));
  g.setAttribute('blade', new BufferAttribute(new Float32Array(bl), 1));
  g.computeBoundingSphere();
  return g;
}

function grassMaterial(): Material {
  const m = new MeshStandardNodeMaterial({ side: DoubleSide, roughness: 0.85, metalness: 0 });
  const t = attribute('blade', 'float');
  const rnd = hash(instanceIndex);
  const phase = rnd.mul(6.283);
  // Wind sway grows with the square of the height along the blade.
  const sway = t.mul(t).mul(0.07);
  const wind = vec3(sin(time.mul(1.9).add(phase)).mul(sway), float(0), cos(time.mul(1.4).add(phase.mul(1.3))).mul(sway.mul(0.6)));
  m.positionNode = positionLocal.add(wind);
  const root = vec3(0.05, 0.07, 0.025);
  const tipA = vec3(0.16, 0.24, 0.06);
  const tipB = vec3(0.3, 0.31, 0.1);
  // Some tufts are dry and straw coloured.
  const dry = vec3(0.42, 0.36, 0.18);
  const rnd2 = hash(instanceIndex.add(7919));
  const tip = mix(mix(tipA, tipB, rnd), dry, rnd2.sub(0.72).max(0).mul(3.5));
  m.colorNode = mix(root, tip, t.pow(0.7));
  m.aoNode = mix(float(0.55), float(1), t);
  // Both faces of a blade light like the ground (no dark back faces).
  m.normalNode = transformNormalToView(vec3(0, 1, 0));
  return m;
}

/** Grass clumps near the trail, in chunks that are shown only near the camera. */
export class GrassField {
  readonly group = new Group();
  private chunks: { mesh: InstancedMesh; x: number; z: number }[] = [];
  private static geo: BufferGeometry | null = null;
  private static mat: Material | null = null;
  total = 0;

  constructor(private viewDistance: number) {
    if (!GrassField.geo) {
      GrassField.geo = clumpGeometry();
      GrassField.geo.userData.shared = true;
      GrassField.mat = grassMaterial();
      GrassField.mat.userData.shared = true;
    }
  }

  /** Add one chunk of clumps; `pts` holds x, y, z, scale, rotation per clump. */
  addChunk(pts: number[]) {
    const n = pts.length / 5;
    if (!n) return;
    const im = new InstancedMesh(GrassField.geo!, GrassField.mat!, n);
    const m = new Matrix4();
    const q = new Quaternion();
    const up = new Vector3(0, 1, 0);
    const p = new Vector3();
    const s = new Vector3();
    let cx = 0;
    let cz = 0;
    for (let i = 0; i < n; i++) {
      p.set(pts[i * 5], pts[i * 5 + 1], pts[i * 5 + 2]);
      s.setScalar(pts[i * 5 + 3]);
      q.setFromAxisAngle(up, pts[i * 5 + 4]);
      im.setMatrixAt(i, m.compose(p, q, s));
      cx += p.x;
      cz += p.z;
    }
    im.computeBoundingSphere();
    im.receiveShadow = true;
    im.castShadow = false;
    im.visible = false;
    this.group.add(im);
    this.chunks.push({ mesh: im, x: cx / n, z: cz / n });
    this.total += n;
  }

  update(cam: Vector3) {
    const d2 = this.viewDistance * this.viewDistance;
    for (const c of this.chunks) {
      const dx = c.x - cam.x;
      const dz = c.z - cam.z;
      c.mesh.visible = dx * dx + dz * dz < d2;
    }
  }

  dispose() {
    for (const c of this.chunks) c.mesh.dispose();
    this.group.removeFromParent();
  }
}
