import {
  BufferAttribute,
  BufferGeometry,
  Color,
  CylinderGeometry,
  DoubleSide,
  Group,
  Matrix4,
  Mesh,
  MeshPhysicalNodeMaterial,
  MeshStandardMaterial,
  MeshStandardNodeMaterial,
  SkinnedMesh,
  SphereGeometry,
  TorusGeometry,
  Vector3,
  type Node,
  type Object3D,
} from 'three/webgpu';
import { atan, attribute, faceDirection, float, fract, mix, mx_noise_float, normalView, positionGeometry, positionView, select, smoothstep, step, uniform, vec2, vec3 } from 'three/tsl';

/**
 * Loose downhill kit for the Quaternius body: a baggy long-sleeve jersey and baggy long pants over knee pads.
 * Each garment is a separate skinned mesh on the body's skeleton. It is made from the body triangles of the garment
 * area: smoothed (the muscle shapes go away), pushed out from the limb and spine axes to a minimum radius (straight,
 * loose legs and sleeves), with fabric bunches along the limbs. A procedural fold pattern bends the shading normal.
 */

/** Garment of a vertex from its dominant bone and its bind-pose height (model metres): 1 jersey, 2 pants, 0 none. */
function garmentFor(bone: string, y: number): { jersey: boolean; pants: boolean } {
  const b = bone.toLowerCase();
  // Each area reaches a little past the hem lines; the garment is then cut straight at the hem (see HEM).
  const jersey =
    /^(spine|clavicle|upperarm|lowerarm|pelvis)/.test(b) || (b.startsWith('neck') && y < 1.56) || (b.startsWith('thigh') && y > 0.76) || /^hand/.test(b);
  const pants = /^(pelvis|thigh|calf)/.test(b) || (b.startsWith('spine_01') && y < 1.04) || (b.startsWith('foot') && y > 0.05);
  return { jersey, pants };
}

/** Straight hem lines (model metres): jersey hem, sleeve cuff (|x|), collar; pants cuff and waist. */
const HEM = { jersey: 0.93, cuff: 0.715, collar: 1.53, ankle: 0.1, waist: 1.0 };

/** Bind-pose limb axes of the Quaternius body (model metres, character faces +z, arms along x). */
const ARM_Y = 1.455;
const ARM_Z = -0.07;
const LEG_X = 0.114;
const LEG_Z = -0.036;

const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/**
 * First-person hiding per vertex, from its dominant bone: 0 always drawn; 1 hidden for the helmet and the chest camera
 * (spine, neck, head, pelvis, clavicles); 2 hidden only for the helmet camera (the upper arms, which a chest camera sees).
 */
export function fpValue(bone: string): number {
  if (/^upperarm/i.test(bone)) return 2;
  return /^(spine|neck|head|pelvis|clavicle)/i.test(bone) ? 1 : 0;
}

/** Mask node for the first-person modes: `hide` 0 draws all, 1 hides fpHide >= 1 (helmet), 2 hides fpHide = 1 (chest). */
export function firstPersonMask(hide: ReturnType<typeof uniform<'float'>>) {
  const fp = attribute('fpHide', 'float');
  return hide.lessThan(0.5).or(fp.lessThan(0.5)).or(hide.greaterThan(1.5).and(fp.greaterThan(1.5)));
}

/** Small deterministic hash noise in -1..1 (for the fabric bunches). */
function wobble(a: number, b: number): number {
  const s = Math.sin(a * 12.9898 + b * 78.233) * 43758.5453;
  return (s - Math.floor(s)) * 2 - 1;
}

interface Welded {
  /** Welded id per vertex. */
  id: Int32Array;
  count: number;
  /** Neighbour lists per welded id. */
  nb: number[][];
}

function weld(pos: Float32Array, index: ArrayLike<number>): Welded {
  const n = pos.length / 3;
  const id = new Int32Array(n);
  const map = new Map<string, number>();
  let count = 0;
  for (let i = 0; i < n; i++) {
    const k = `${Math.round(pos[i * 3] * 2000)},${Math.round(pos[i * 3 + 1] * 2000)},${Math.round(pos[i * 3 + 2] * 2000)}`;
    let v = map.get(k);
    if (v === undefined) map.set(k, (v = count++));
    id[i] = v;
  }
  const sets = Array.from({ length: count }, () => new Set<number>());
  for (let t = 0; t < index.length; t += 3) {
    const a = id[index[t]];
    const b = id[index[t + 1]];
    const c = id[index[t + 2]];
    sets[a].add(b).add(c);
    sets[b].add(a).add(c);
    sets[c].add(a).add(b);
  }
  return { id, count, nb: sets.map((s) => [...s]) };
}

/** Taubin smoothing (no shrinking) of welded positions. */
function taubin(p: Float32Array, w: Welded, iterations: number, lock: Uint8Array) {
  const tmp = new Float32Array(p.length);
  for (let it = 0; it < iterations * 2; it++) {
    const f = it % 2 === 0 ? 0.5 : -0.53;
    for (let v = 0; v < w.count; v++) {
      const nb = w.nb[v];
      if (!nb.length || lock[v]) {
        tmp[v * 3] = p[v * 3];
        tmp[v * 3 + 1] = p[v * 3 + 1];
        tmp[v * 3 + 2] = p[v * 3 + 2];
        continue;
      }
      let x = 0;
      let y = 0;
      let z = 0;
      for (const u of nb) {
        x += p[u * 3];
        y += p[u * 3 + 1];
        z += p[u * 3 + 2];
      }
      const k = 1 / nb.length;
      tmp[v * 3] = p[v * 3] + f * (x * k - p[v * 3]);
      tmp[v * 3 + 1] = p[v * 3 + 1] + f * (y * k - p[v * 3 + 1]);
      tmp[v * 3 + 2] = p[v * 3 + 2] + f * (z * k - p[v * 3 + 2]);
    }
    p.set(tmp);
  }
}

/** Area-weighted normals of welded positions. */
function weldedNormals(p: Float32Array, w: Welded, tris: number[]): Float32Array {
  const nrm = new Float32Array(w.count * 3);
  const a = new Vector3();
  const b = new Vector3();
  const c = new Vector3();
  for (let t = 0; t < tris.length; t += 3) {
    const i = tris[t];
    const j = tris[t + 1];
    const k = tris[t + 2];
    a.set(p[i * 3], p[i * 3 + 1], p[i * 3 + 2]);
    b.set(p[j * 3], p[j * 3 + 1], p[j * 3 + 2]).sub(a);
    c.set(p[k * 3], p[k * 3 + 1], p[k * 3 + 2]).sub(a);
    b.cross(c);
    for (const v of [i, j, k]) {
      nrm[v * 3] += b.x;
      nrm[v * 3 + 1] += b.y;
      nrm[v * 3 + 2] += b.z;
    }
  }
  for (let v = 0; v < w.count; v++) {
    a.set(nrm[v * 3], nrm[v * 3 + 1], nrm[v * 3 + 2]).normalize();
    nrm[v * 3] = a.x;
    nrm[v * 3 + 1] = a.y;
    nrm[v * 3 + 2] = a.z;
  }
  return nrm;
}

/**
 * Build one garment from the body mesh. `toModel` maps body geometry positions to model metres (bind pose).
 * Returns a skinned mesh on the body's skeleton in the body's local space, or null when the area is empty.
 */
function buildGarment(body: SkinnedMesh, toModel: Matrix4, kind: 'jersey' | 'pants'): SkinnedMesh | null {
  const g = body.geometry as BufferGeometry;
  const pos = g.getAttribute('position');
  const si = g.getAttribute('skinIndex');
  const sw = g.getAttribute('skinWeight');
  const index = g.index;
  if (!index) return null;
  const bones = body.skeleton.bones;
  const n = pos.count;
  const model = new Float32Array(n * 3);
  const inArea = new Uint8Array(n);
  const boneName: string[] = [];
  const v = new Vector3();
  for (let i = 0; i < n; i++) {
    v.fromBufferAttribute(pos, i).applyMatrix4(toModel);
    model[i * 3] = v.x;
    model[i * 3 + 1] = v.y;
    model[i * 3 + 2] = v.z;
    let best = 0;
    let bi = 0;
    for (let k = 0; k < 4; k++) {
      const wk = sw.getComponent(i, k);
      if (wk > best) {
        best = wk;
        bi = si.getComponent(i, k);
      }
    }
    const name = bones[bi]?.name ?? '';
    boneName[i] = name;
    const ga = garmentFor(name, v.y);
    inArea[i] = (kind === 'jersey' ? ga.jersey : ga.pants) ? 1 : 0;
  }
  // Triangles with any vertex in the area, so the garment reaches over the edge of the area (no gap at the cuffs).
  const src: number[] = [];
  for (let t = 0; t < index.count; t += 3) {
    const a = index.getX(t);
    const b = index.getX(t + 1);
    const c = index.getX(t + 2);
    if (inArea[a] + inArea[b] + inArea[c] >= 2) src.push(a, b, c);
  }
  if (!src.length) return null;
  // Compact the vertex list.
  const remap = new Map<number, number>();
  const verts: number[] = [];
  const tris = src.map((i) => {
    let r = remap.get(i);
    if (r === undefined) {
      remap.set(i, (r = verts.length));
      verts.push(i);
    }
    return r;
  });
  const m = verts.length;
  const p = new Float32Array(m * 3);
  for (let k = 0; k < m; k++) p.set(model.subarray(verts[k] * 3, verts[k] * 3 + 3), k * 3);
  const w = weld(p, tris);
  // Welded positions (first vertex of each id), smoothed so that the muscles do not show through the cloth.
  const wp = new Float32Array(w.count * 3);
  for (let k = 0; k < m; k++) wp.set(p.subarray(k * 3, k * 3 + 3), w.id[k] * 3);
  // Edge vertices of the garment (one triangle fan open) stay in place.
  const edgeCount = new Uint16Array(w.count);
  const triCount = new Uint16Array(w.count);
  for (let t = 0; t < tris.length; t++) triCount[w.id[tris[t]]]++;
  for (let v2 = 0; v2 < w.count; v2++) edgeCount[v2] = w.nb[v2].length > triCount[v2] ? 1 : 0;
  const wTris = tris.map((t) => w.id[t]);
  taubin(wp, w, kind === 'jersey' ? 10 : 8, new Uint8Array(w.count));
  const wn = weldedNormals(wp, w, wTris);
  // Offsets per welded vertex.
  const out = new Float32Array(w.count * 3);
  const c = new Vector3();
  const r = new Vector3();
  for (let k = 0; k < w.count; k++) {
    let x = wp[k * 3];
    let y = wp[k * 3 + 1];
    let z = wp[k * 3 + 2];
    const nx = wn[k * 3];
    const ny = wn[k * 3 + 1];
    const nz = wn[k * 3 + 2];
    const ax = Math.abs(x);
    if (kind === 'jersey') {
      if (ax > 0.2) {
        // Sleeve: round and loose around the arm axis, tighter at the cuff, with fabric bunched along the forearm.
        const along = ax;
        const cuff = smooth(0.6, 0.7, along);
        const rMin = 0.066 - 0.018 * smooth(0.25, 0.5, along) - 0.008 * cuff;
        c.set(x, ARM_Y, ARM_Z);
        r.set(0, y - ARM_Y, z - ARM_Z);
        const rl = Math.max(r.length(), 1e-4);
        const bunch = 1 + 0.07 * Math.sin(along * 48 + wobble(Math.round(along * 40), 1) * 2) * (1 - cuff * 0.6) * smooth(0.3, 0.45, along);
        const rr = Math.max(rl + 0.016 - 0.008 * cuff, rMin) * bunch;
        r.multiplyScalar(rr / rl);
        x = c.x + nx * 0.004;
        y = c.y + r.y;
        z = c.z + r.z;
      } else {
        // Torso: away from the skin along the normal; looser and straight at the hem (the jersey hangs, it does not hug the waist).
        const hem = 1 - smooth(0.9, 1.08, y);
        const off = 0.022 + 0.02 * hem;
        x += nx * off;
        y += ny * off * 0.6;
        z += nz * off;
        // Hang: the hem stands out from the waist like a loose shirt.
        const hx = 0.19 + 0.012 * hem;
        const hz = 0.15;
        const ex = x / hx;
        const ez = (z + 0.02) / hz;
        const e = Math.hypot(ex, ez);
        if (hem > 0 && e < 1) {
          const k2 = 1 + (1 / Math.max(e, 0.3) - 1) * hem * 0.4;
          x *= k2;
          z = (z + 0.02) * k2 - 0.02;
        }
        // Flatten the chest and narrow the shoulders a little: a rider, not a body builder.
        if (y > 1.1 && z > 0.06) z = 0.06 + (z - 0.06) * 0.6;
        // Folds across the back and the belly.
        const f = 1 + 0.025 * Math.sin(y * 55 + x * 9) * smooth(0.95, 1.15, y) * (1 - smooth(1.25, 1.4, y));
        x *= f;
        z = (z + 0.02) * f - 0.02;
      }
    } else {
      const side = x >= 0 ? 1 : -1;
      if (y < 0.86) {
        // Legs: straight, loose tubes around the leg axis; a bulge over the knee pads; a cuff above the shoe.
        const knee = Math.exp(-((y - 0.53) ** 2) / 0.006);
        const cuff = 1 - smooth(0.14, 0.26, y);
        const rMin = 0.098 - 0.02 * smooth(0.55, 0.3, y) * 0 - 0.016 * smooth(0.62, 0.3, y) + 0.014 * knee - 0.012 * cuff;
        c.set(side * LEG_X, y, LEG_Z);
        r.set(x - c.x, 0, z - c.z);
        const rl = Math.max(r.length(), 1e-4);
        // The knee pad pushes the front of the leg forward.
        const front = Math.max(0, r.z / rl);
        const bunch = 1 + 0.06 * Math.sin(y * 42 + side) * smooth(0.12, 0.3, y) * (1 - knee);
        const rr = (Math.max(rl + 0.024, rMin) + 0.03 * knee * front) * bunch;
        r.multiplyScalar(rr / rl);
        // The inner sides of the two legs must not meet: keep the inner edge out of the middle.
        x = c.x + r.x;
        if (side * x < 0.012) x = side * 0.012;
        z = c.z + r.z;
      } else {
        // Seat and waist: closer to the body, so the waist stays under the jersey.
        const off = 0.026 - 0.016 * smooth(0.88, 0.98, y);
        x += nx * off;
        y += ny * off * 0.5;
        z += nz * off;
      }
    }
    out[k * 3] = x;
    out[k * 3 + 1] = y;
    out[k * 3 + 2] = z;
  }
  // A second smoothing pass softens the steps between the parts.
  taubin(out, w, 3, new Uint8Array(w.count));
  // Hems: everything past a hem line is folded onto it, so each hem is one clean line (not the zigzag of the body triangles).
  for (let k = 0; k < w.count; k++) {
    const x = out[k * 3];
    const y = out[k * 3 + 1];
    const ax = Math.abs(x);
    if (kind === 'jersey') {
      if (ax > HEM.cuff) out[k * 3] = Math.sign(x) * HEM.cuff;
      const hemY = HEM.jersey + 0.006 * Math.sin(x * 14);
      if (ax < 0.3 && y < hemY) out[k * 3 + 1] = hemY;
      if (ax < 0.12 && y > HEM.collar) out[k * 3 + 1] = HEM.collar;
    } else {
      if (y < HEM.ankle) out[k * 3 + 1] = HEM.ankle;
      if (y > HEM.waist) out[k * 3 + 1] = HEM.waist;
    }
  }
  // Skin weights: a hem that reaches past its own body part must not follow the next one (the jersey hem would
  // swing with the thighs, the cuffs with the hands, the pants cuffs with the feet).
  const boneIndex = (n: string) => bones.findIndex((b) => b.name === n);
  const boneRemap = new Map<number, number>();
  bones.forEach((b, i) => {
    const n = b.name.toLowerCase();
    const sfx = n.endsWith('_l') ? 'l' : n.endsWith('_r') ? 'r' : '';
    let to = -1;
    if (kind === 'jersey' && n.startsWith('thigh')) to = boneIndex('pelvis');
    else if (kind === 'jersey' && sfx && /^(hand|index|middle|ring|pinky|thumb)/.test(n)) to = boneIndex(`lowerarm_${sfx}`);
    else if (kind === 'pants' && sfx && /^(foot|ball)/.test(n)) to = boneIndex(`calf_${sfx}`);
    if (to >= 0) boneRemap.set(i, to);
  });
  const remapBone = (i: number) => boneRemap.get(i) ?? i;
  // Back to the body's local space, one vertex per source vertex.
  const inv = new Matrix4().copy(toModel).invert();
  const P = new Float32Array(m * 3);
  const rest = new Float32Array(m * 3);
  const SI = new Float32Array(m * 4);
  const SW = new Float32Array(m * 4);
  const fp = new Float32Array(m);
  for (let k = 0; k < m; k++) {
    const id = w.id[k];
    v.set(out[id * 3], out[id * 3 + 1], out[id * 3 + 2]);
    rest.set([v.x, v.y, v.z], k * 3);
    v.applyMatrix4(inv);
    P.set([v.x, v.y, v.z], k * 3);
    const src0 = verts[k];
    for (let j = 0; j < 4; j++) {
      SI[k * 4 + j] = remapBone(si.getComponent(src0, j));
      SW[k * 4 + j] = sw.getComponent(src0, j);
    }
    // The helmet camera does not draw the shoulders, the torso and the upper sleeves (it sees the forearms).
    fp[k] = /^thigh/i.test(boneName[src0]) ? 1 : fpValue(boneName[src0]);
  }
  // Welded positions share one normal, so the garment has no seams.
  const geo = new BufferGeometry();
  geo.setAttribute('position', new BufferAttribute(P, 3));
  geo.setAttribute('rest', new BufferAttribute(rest, 3));
  geo.setAttribute('skinIndex', new BufferAttribute(new Uint16Array(SI), 4));
  geo.setAttribute('skinWeight', new BufferAttribute(SW, 4));
  geo.setAttribute('fpHide', new BufferAttribute(fp, 1));
  // Index on welded ids would merge skin weights; keep the source vertices and average normals by welded id instead.
  geo.setIndex(tris);
  const tmpNormals = weldedNormals(out, w, wTris);
  const N = new Float32Array(m * 3);
  const det = toModel.determinant() < 0 ? -1 : 1;
  const nm = new Matrix4().copy(inv).transpose();
  for (let k = 0; k < m; k++) {
    const id = w.id[k];
    v.set(tmpNormals[id * 3], tmpNormals[id * 3 + 1], tmpNormals[id * 3 + 2]).applyMatrix4(nm).normalize().multiplyScalar(det);
    N.set([v.x, v.y, v.z], k * 3);
  }
  geo.setAttribute('normal', new BufferAttribute(N, 3));
  geo.computeBoundingSphere();
  geo.userData.shared = true;
  const mesh = new SkinnedMesh(geo);
  mesh.name = kind === 'jersey' ? 'KitJersey' : 'KitPants';
  mesh.position.copy(body.position);
  mesh.quaternion.copy(body.quaternion);
  mesh.scale.copy(body.scale);
  mesh.bind(body.skeleton, body.bindMatrix);
  mesh.frustumCulled = false;
  mesh.castShadow = true;
  return mesh;
}

/**
 * Matrix from the body geometry to model metres in the bind pose. The pipeline quantizes the skinned positions and
 * moves the dequantization into the inverse bind matrices, so the node matrix alone is not enough: in the bind pose,
 * bone world matrix x bone inverse x bind matrix is the same for every bone and gives the full transform.
 */
export function bindToModel(sm: SkinnedMesh): Matrix4 {
  const sk = sm.skeleton;
  if (!sk.bones.length) return sm.matrixWorld.clone();
  return new Matrix4().multiplyMatrices(sk.bones[0].matrixWorld, sk.boneInverses[0]).multiply(sm.bindMatrix);
}

/** Add the garments to the character template once (SkeletonUtils.clone copies them with the body). */
export function prepareKit(template: Object3D) {
  if (template.userData.kit) return;
  template.userData.kit = true;
  template.updateMatrixWorld(true);
  const bodies: SkinnedMesh[] = [];
  template.traverse((o) => {
    const sm = o as SkinnedMesh;
    if (sm.isSkinnedMesh && sm.geometry.getAttribute('skinIndex')) bodies.push(sm);
  });
  for (const body of bodies) {
    const toModel = bindToModel(body);
    for (const kind of ['pants', 'jersey'] as const) {
      const gm = buildGarment(body, toModel, kind);
      if (gm) body.parent!.add(gm);
    }
  }
}

/** Height field of the fabric folds (metres) and the bent shading normal from its screen-space slope. */
function foldNormal(h: Node<'float'>) {
  const dh = vec2(h.dFdx(), h.dFdy());
  const sx = positionView.dFdx();
  const sy = positionView.dFdy();
  const n = normalView;
  const r1 = sy.cross(n);
  const r2 = n.cross(sx);
  const det = sx.dot(r1).mul(faceDirection);
  const grad = det.sign().mul(dh.x.mul(r1).add(dh.y.mul(r2)));
  return det.abs().mul(n).sub(grad).normalize();
}

/**
 * Cloth material: team colours, a fold pattern in the shading normal, sheen, and a darker inside (the back faces show
 * at the open cuffs and the hem). `hide` hides the vertices with fpHide = 1 (helmet camera).
 */
export function clothMaterial(kind: 'jersey' | 'pants', primary: Color, secondary: Color, hide: ReturnType<typeof uniform<'float'>>) {
  const m = new MeshPhysicalNodeMaterial({ roughness: 0.86, metalness: 0, side: DoubleSide });
  const rest = attribute('rest', 'vec3');
  const P = uniform(primary.clone());
  const S = uniform(secondary.clone());
  const ax = rest.x.abs();
  if (kind === 'jersey') {
    // Body in the team colour; sleeves with a panel in the accent colour; cuffs and collar in the accent colour.
    const sleeve = smoothstep(0.24, 0.26, ax);
    const panel = sleeve.mul(smoothstep(0.006, 0.0, rest.y.sub(1.455).sub(0.05).abs().sub(0.006)));
    const cuff = smoothstep(0.645, 0.66, ax);
    const collar = smoothstep(1.47, 1.49, rest.y).mul(float(1).sub(sleeve));
    // A diagonal stripe across the chest and the back.
    const stripe = smoothstep(0.008, 0.0, rest.y.sub(1.24).add(rest.x.mul(0.35)).abs().sub(0.012)).mul(float(1).sub(sleeve)).mul(smoothstep(0.0, 0.04, rest.z));
    const accent = panel.max(cuff).max(collar).max(stripe);
    m.colorNode = mix(P, S, accent);
    // Folds: rings around the sleeves, loose diagonal folds on the body.
    const foldS = mx_noise_float(vec3(ax.mul(26), rest.y.mul(4), rest.z.mul(4))).mul(0.004);
    const foldT = mx_noise_float(vec3(rest.x.mul(7), rest.y.mul(19).add(rest.x.mul(6)), rest.z.mul(7))).mul(0.0035);
    const h = mix(foldT, foldS, sleeve);
    m.normalNode = foldNormal(h);
  } else {
    // Dark baggy pants with a panel of the team colour over the knee and a lighter seat panel.
    const dark = vec3(0.06, 0.063, 0.07);
    // A thin stripe of the team colour down the outside of each leg, a slightly lighter knee panel.
    const sideStripe = smoothstep(0.006, 0.0, rest.z.sub(-0.036).abs().sub(0.008)).mul(smoothstep(0.16, 0.2, rest.x.abs())).mul(smoothstep(0.9, 0.85, rest.y));
    const knee = smoothstep(0.07, 0.04, rest.y.sub(0.54).abs()).mul(smoothstep(0.0, 0.04, rest.z.add(0.01)));
    m.colorNode = mix(mix(dark, dark.mul(1.6), knee), P, sideStripe);
    const fold = mx_noise_float(vec3(rest.x.mul(6), rest.y.mul(24), rest.z.mul(6))).mul(0.0045);
    m.normalNode = foldNormal(fold);
  }
  // Cloth: soft sheen at grazing angles, no gloss; the inside is darker.
  m.sheen = 1;
  m.sheenRoughness = 0.8;
  m.sheenNode = mix(vec3(0.06, 0.06, 0.06), m.colorNode, 0.35);
  m.colorNode = select(faceDirection.greaterThan(0), m.colorNode, m.colorNode.mul(0.35));
  m.maskNode = firstPersonMask(hide);
  return m;
}

/**
 * Full-face downhill helmet in the model space of a character facing +z (head centre at the origin, metres): a long
 * shell with a chin bar that sticks out forward and down, a dark eye port, a large peak, goggles with a wide strap
 * round the back of the shell, vents in the chin bar, and a two-colour paint scheme.
 */
export function dhHelmet(primary: Color, secondary: Color): Group {
  const g = new Group();
  const shellGeo = new SphereGeometry(0.155, 48, 32);
  const p = shellGeo.getAttribute('position');
  const v = new Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    // Longer than wide, a flatter top, the back drawn down over the neck.
    v.x *= 0.94;
    v.z *= 1.12;
    if (v.y > 0) v.y *= 0.92;
    const back = smooth(0.0, -0.17, v.z);
    if (v.y < 0) v.y *= 1 + 0.35 * back;
    // Chin bar: the lower front sticks out forward and down.
    const front = smooth(0.0, 0.16, v.z);
    const low = smooth(-0.01, -0.13, v.y);
    v.z += 0.075 * front * low;
    v.y -= 0.035 * front * low;
    // The sides of the chin bar are flatter.
    v.x *= 1 - 0.12 * low * front;
    p.setXYZ(i, v.x, v.y, v.z);
  }
  shellGeo.computeVertexNormals();
  const shell = new MeshStandardNodeMaterial({ roughness: 0.28, metalness: 0.05 });
  const P = uniform(primary.clone());
  const S = uniform(secondary.clone());
  const pg = positionGeometry;
  // Paint: accent colour on the shell, a wide stripe of the team colour over the top and down the back, team colour on the chin bar.
  const stripe = smoothstep(0.045, 0.035, pg.x.abs()).mul(smoothstep(-0.02, 0.02, pg.y.add(pg.z.mul(0.3))));
  const chin = smoothstep(-0.05, -0.08, pg.y).mul(smoothstep(0.04, 0.1, pg.z));
  const sideFlash = smoothstep(0.004, 0.0, pg.y.add(pg.z.mul(0.55)).sub(-0.035).abs().sub(0.012)).mul(smoothstep(0.08, 0.12, pg.x.abs()));
  // Eye port (dark) in the front between the peak and the chin bar.
  const port = smoothstep(0.07, 0.11, pg.z).mul(smoothstep(-0.07, -0.045, pg.y)).mul(smoothstep(0.065, 0.035, pg.y)).mul(smoothstep(0.125, 0.1, pg.x.abs()));
  // Vents: slots in the chin bar.
  const vent = smoothstep(0.17, 0.18, pg.z).mul(smoothstep(0.012, 0.006, pg.y.add(0.105).abs())).mul(smoothstep(0.05, 0.045, pg.x.abs()));
  const paint = mix(mix(S, P, stripe.max(chin).max(sideFlash)), vec3(0.015, 0.015, 0.017), port.max(vent));
  shell.colorNode = paint;
  shell.roughnessNode = mix(float(0.3), float(0.8), port.max(vent));
  const add = (geo: BufferGeometry, mat: MeshStandardNodeMaterial | MeshStandardMaterial) => {
    const m = new Mesh(geo, mat);
    m.castShadow = true;
    g.add(m);
    return m;
  };
  add(shellGeo, shell);
  // Peak: a curved plate over the eye port, tilted up.
  const peakGeo = new CylinderGeometry(0.17, 0.17, 0.008, 24, 1, false, -0.85, 1.7);
  peakGeo.scale(1, 1, 1.25);
  const peakMat = new MeshStandardMaterial({ color: primary, roughness: 0.4 });
  const peak = add(peakGeo, peakMat);
  peak.position.set(0, 0.085, 0.06);
  peak.rotation.x = -0.28;
  // Goggles: frame and mirror lens in the eye port, strap round the back of the shell.
  const frame = new MeshStandardMaterial({ color: 0x18191c, roughness: 0.6 });
  const lens = new MeshStandardMaterial({ color: 0xb8541c, roughness: 0.08, metalness: 0.85 });
  const gogFrame = add(new CylinderGeometry(0.163, 0.163, 0.068, 28, 1, true, -0.62, 1.24), frame);
  gogFrame.scale.set(0.98, 1, 1.24);
  gogFrame.position.set(0, 0.012, -0.004);
  frame.side = DoubleSide;
  const gogLens = add(new CylinderGeometry(0.166, 0.166, 0.05, 28, 1, true, -0.55, 1.1), lens);
  gogLens.scale.set(0.98, 1, 1.24);
  gogLens.position.set(0, 0.012, -0.004);
  const strapMat = new MeshStandardNodeMaterial({ roughness: 0.9, side: DoubleSide });
  // Woven strap: white with blocks of the team colour.
  const ang = atan(positionGeometry.x, positionGeometry.z);
  strapMat.colorNode = mix(vec3(0.82, 0.82, 0.8), P, step(0.82, fract(ang.mul(5))).max(step(positionGeometry.y.abs(), 0.006).mul(0.0)));
  const strap = add(new CylinderGeometry(0.152, 0.152, 0.042, 40, 1, true, 0.75, Math.PI * 2 - 1.5), strapMat);
  strap.scale.set(1.02, 1, 1.2);
  strap.position.set(0, 0.012, -0.012);
  return g;
}

/** Neck brace: a flat collar resting on the shoulders round the base of the neck (model space, origin at the neck base). */
export function neckBrace(primary: Color): Group {
  const g = new Group();
  const geo = new TorusGeometry(0.105, 0.028, 10, 32);
  geo.rotateX(Math.PI / 2);
  geo.scale(1, 0.75, 1.05);
  const pos = geo.getAttribute('position');
  for (let i = 0; i < pos.count; i++) {
    // Lower at the front (chest) and higher at the back, like the real braces.
    const z = pos.getZ(i);
    pos.setY(i, pos.getY(i) - 0.035 * Math.max(0, z / 0.13));
  }
  geo.computeVertexNormals();
  const mat = new MeshStandardNodeMaterial({ roughness: 0.5 });
  const P = uniform(primary.clone());
  mat.colorNode = mix(vec3(0.03, 0.03, 0.035), P, smoothstep(0.012, 0.018, positionGeometry.y));
  const m = new Mesh(geo, mat);
  m.castShadow = true;
  g.add(m);
  return g;
}
