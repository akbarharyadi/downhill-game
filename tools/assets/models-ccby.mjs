// CC BY 4.0 models: three trees, a fern and the bike. Run through build.mjs (--steps=models) or on its own:
//   node tools/assets/models-ccby.mjs [--raw=<assets-raw>] [--only=conifer_sereib,pine_wenedi,birch_evolveduk,fern_polypody,bike_enduro_dh]
//
// The sources are Sketchfab exports (a few nodes deep, Y-up after the node transforms, sizes in odd units).
// Every mesh node is baked to world space first, so the output has flat, identity-transform nodes.
import fs from 'node:fs';
import path from 'node:path';
import { KHRTextureBasisu } from '@gltf-transform/extensions';
import { compactPrimitive, prune, transformMesh, transformPrimitive } from '@gltf-transform/functions';
import sharp from 'sharp';
import { CCBY_BIKE, CCBY_FERN, CCBY_TREES } from './catalog.mjs';
import { OUT, ensureDir, kb, parseArgs, rawDir } from './config.mjs';
import { encodeRgba } from './ktx.mjs';
import { finish, io, sceneTris, simplifyFoliage, triCount } from './models.mjs';

// ---------------------------------------------------------------- matrices (column-major, like glTF)

const I4 = () => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const mul = (a, b) => {
  const o = new Array(16).fill(0);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
  return o;
};
const T4 = (x, y, z) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1];
const S4 = (x, y, z) => [x, 0, 0, 0, 0, y, 0, 0, 0, 0, z, 0, 0, 0, 0, 1];
const RX = (a) => [1, 0, 0, 0, 0, Math.cos(a), Math.sin(a), 0, 0, -Math.sin(a), Math.cos(a), 0, 0, 0, 0, 1];
const RY = (a) => [Math.cos(a), 0, -Math.sin(a), 0, 0, 1, 0, 0, Math.sin(a), 0, Math.cos(a), 0, 0, 0, 0, 1];
const RZ = (a) => [Math.cos(a), Math.sin(a), 0, 0, -Math.sin(a), Math.cos(a), 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const apply = (m, v) => [
  m[0] * v[0] + m[4] * v[1] + m[8] * v[2] + m[12],
  m[1] * v[0] + m[5] * v[1] + m[9] * v[2] + m[13],
  m[2] * v[0] + m[6] * v[1] + m[10] * v[2] + m[14],
];

// ---------------------------------------------------------------- reading and baking

/** Read a Sketchfab glTF; `patch(json)` may change the JSON first (the images and buffers load from disk). */
async function readPatched(dir, patch) {
  const json = JSON.parse(fs.readFileSync(path.join(dir, 'scene.gltf'), 'utf8'));
  patch?.(json);
  const resources = {};
  for (const b of json.buffers ?? []) resources[b.uri] = new Uint8Array(fs.readFileSync(path.join(dir, b.uri)));
  for (const i of json.images ?? []) if (i.uri && !i.uri.startsWith('data:')) resources[i.uri] = new Uint8Array(fs.readFileSync(path.join(dir, decodeURI(i.uri))));
  return io.readJSON({ json, resources });
}

/** Bake `pre * world matrix` into the vertices of every mesh node; the mesh nodes become identity children of the scene. */
function bakeWorld(doc, pre = I4()) {
  const scene = doc.getRoot().listScenes()[0];
  const nodes = doc.getRoot().listNodes().filter((n) => n.getMesh());
  for (const n of nodes) transformMesh(n.getMesh(), mul(pre, n.getWorldMatrix()));
  for (const n of nodes) {
    n.setTranslation([0, 0, 0]).setRotation([0, 0, 0, 1]).setScale([1, 1, 1]);
    scene.addChild(n);
  }
  for (const c of scene.listChildren()) if (!nodes.includes(c)) c.dispose();
  return nodes;
}

function positions(prim) {
  const a = prim.getAttribute('POSITION');
  const out = [];
  for (let i = 0; i < a.getCount(); i++) out.push(a.getElement(i, [0, 0, 0]));
  return out;
}

function boundsOf(prims) {
  const mn = [Infinity, Infinity, Infinity];
  const mx = [-Infinity, -Infinity, -Infinity];
  for (const p of prims)
    for (const v of positions(p))
      for (let k = 0; k < 3; k++) {
        mn[k] = Math.min(mn[k], v[k]);
        mx[k] = Math.max(mx[k], v[k]);
      }
  return { mn, mx, ctr: mn.map((a, k) => (a + mx[k]) / 2), size: mx.map((a, k) => a - mn[k]) };
}

/** Move the vertices of primitives by a matrix, in place (positions and normals). Each primitive must own its accessors. */
function transformPrims(prims, m) {
  for (const p of prims) transformPrimitive(p, m);
}

/** Connected pieces of a primitive (vertices that share a position are the same point). Returns one list of triangle numbers per piece. */
function pieces(prim) {
  const pos = positions(prim);
  const idx = prim.getIndices().getArray();
  const par = pos.map((_, i) => i);
  const find = (a) => {
    while (par[a] !== a) a = par[a] = par[par[a]];
    return a;
  };
  const seen = new Map();
  pos.forEach((v, i) => {
    const k = v.map((x) => Math.round(x * 4000)).join(',');
    if (seen.has(k)) par[find(i)] = find(seen.get(k));
    else seen.set(k, i);
  });
  for (let t = 0; t < idx.length; t += 3) {
    par[find(idx[t + 1])] = find(idx[t]);
    par[find(idx[t + 2])] = find(idx[t]);
  }
  const groups = new Map();
  for (let t = 0; t < idx.length; t += 3) {
    const r = find(idx[t]);
    if (!groups.has(r)) groups.set(r, []);
    groups.get(r).push(t / 3);
  }
  return [...groups.values()];
}

/** A new primitive with only the given triangles (same material and attributes). */
function subPrimitive(doc, prim, tris) {
  const idx = prim.getIndices().getArray();
  const out = new Uint32Array(tris.length * 3);
  tris.forEach((t, i) => out.set(idx.subarray(t * 3, t * 3 + 3), i * 3));
  const q = doc.createPrimitive().setMaterial(prim.getMaterial()).setMode(prim.getMode());
  for (const sem of prim.listSemantics()) q.setAttribute(sem, prim.getAttribute(sem).clone());
  q.setIndices(doc.createAccessor().setType('SCALAR').setArray(out).setBuffer(prim.getIndices().getBuffer()));
  compactPrimitive(q);
  return q;
}

function triBounds(prim, tris) {
  const idx = prim.getIndices().getArray();
  const pos = prim.getAttribute('POSITION');
  const mn = [Infinity, Infinity, Infinity];
  const mx = [-Infinity, -Infinity, -Infinity];
  const v = [0, 0, 0];
  for (const t of tris)
    for (let k = 0; k < 3; k++) {
      pos.getElement(idx[t * 3 + k], v);
      for (let a = 0; a < 3; a++) {
        mn[a] = Math.min(mn[a], v[a]);
        mx[a] = Math.max(mx[a], v[a]);
      }
    }
  return { mn, mx };
}

// ---------------------------------------------------------------- textures

/**
 * Fill the colour of fully transparent texels with the colour of the nearest opaque texels. Without it, mip levels
 * and filtering pull in the (often black) colour under the transparent area and the leaf edges turn dark.
 */
function dilateColour(rgba, w, h, passes = 24) {
  let valid = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) valid[i] = rgba[i * 4 + 3] > 12 ? 1 : 0;
  for (let n = 0; n < passes; n++) {
    const next = valid.slice();
    let changed = 0;
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        if (valid[i]) continue;
        let r = 0;
        let g = 0;
        let b = 0;
        let c = 0;
        for (let dy = -1; dy <= 1; dy++)
          for (let dx = -1; dx <= 1; dx++) {
            const xx = x + dx;
            const yy = y + dy;
            if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
            const j = yy * w + xx;
            if (!valid[j]) continue;
            r += rgba[j * 4];
            g += rgba[j * 4 + 1];
            b += rgba[j * 4 + 2];
            c++;
          }
        if (!c) continue;
        rgba[i * 4] = r / c;
        rgba[i * 4 + 1] = g / c;
        rgba[i * 4 + 2] = b / c;
        next[i] = 1;
        changed++;
      }
    valid = next;
    if (!changed) break;
  }
}

/**
 * Keep only the colour texture of each material (the game lights the foliage itself and sets roughness in code),
 * then encode every texture as KTX2 (ETC1S, sRGB, with the alpha channel). `sizeFor(material)` gives the texture size.
 */
async function encodeColourTextures(doc, sizeFor) {
  const root = doc.getRoot();
  const jobs = [];
  for (const mat of root.listMaterials()) {
    mat.setNormalTexture(null).setOcclusionTexture(null).setMetallicRoughnessTexture(null).setEmissiveTexture(null);
    mat.setMetallicFactor(0);
    const tex = mat.getBaseColorTexture();
    if (tex && !jobs.some((j) => j.tex === tex)) jobs.push({ tex, mat });
  }
  for (const { tex, mat } of jobs) {
    const img = tex.getImage();
    const meta = await sharp(img).metadata();
    const size = Math.min(sizeFor(mat), Math.max(meta.width ?? 1024, meta.height ?? 1024));
    const { data, info } = await sharp(img).resize(size, size, { fit: 'fill' }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const rgba = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    const foliage = mat.getAlphaMode() !== 'OPAQUE';
    if (foliage) dilateColour(rgba, info.width, info.height);
    else for (let i = 3; i < rgba.length; i += 4) rgba[i] = 255;
    const ktx = await encodeRgba(rgba, info.width, info.height, 'etc1s-srgb');
    tex.setImage(ktx).setMimeType('image/ktx2');
    if (tex.getURI()) tex.setURI(tex.getURI().replace(/\.(png|jpe?g|webp)$/i, '.ktx2'));
  }
  for (const tex of root.listTextures()) if (!jobs.some((j) => j.tex === tex)) tex.dispose();
  if (jobs.length) doc.createExtension(KHRTextureBasisu).setRequired(true);
}

function foliageMaterial(mat, cutoff = 0.4) {
  mat.setAlphaMode('MASK').setAlphaCutoff(cutoff).setDoubleSided(true).setMetallicFactor(0).setRoughnessFactor(0.9);
}

// ---------------------------------------------------------------- trees

async function buildTree(raw, t, outDir) {
  const dir = path.join(raw, t.dir);
  if (!fs.existsSync(path.join(dir, 'scene.gltf'))) return console.log(`model ${t.id}: source not found, skipped`);
  const doc = await readPatched(dir);
  const root = doc.getRoot();
  const scene = root.listScenes()[0];
  bakeWorld(doc);
  const prims = root.listMeshes().flatMap((m) => m.listPrimitives());
  for (const p of prims) {
    for (const sem of p.listSemantics()) if (!['POSITION', 'NORMAL', 'TEXCOORD_0'].includes(sem)) p.setAttribute(sem, null);
    const mat = p.getMaterial();
    if (mat.getAlphaMode() !== 'OPAQUE') foliageMaterial(mat, mat.getAlphaMode() === 'MASK' ? Math.max(0.3, mat.getAlphaCutoff()) : 0.4);
    else mat.setDoubleSided(false).setRoughnessFactor(0.95);
    mat.setBaseColorFactor([1, 1, 1, 1]).setRoughnessFactor(0.9);
  }
  // Ground at y = 0, trunk base at x = z = 0, height and crown width as configured.
  const bark = prims.filter((p) => p.getMaterial().getAlphaMode() === 'OPAQUE');
  const all = boundsOf(prims);
  const trunk = boundsOf(bark);
  const base = positions(bark[0]).filter((v) => v[1] < trunk.mn[1] + 0.05 * trunk.size[1]);
  const bx = base.reduce((a, v) => a + v[0], 0) / base.length;
  const bz = base.reduce((a, v) => a + v[2], 0) / base.length;
  const k = t.height / (all.mx[1] - trunk.mn[1]);
  const fix = mul(S4(k * t.squeeze, k, k * t.squeeze), T4(-bx, -trunk.mn[1], -bz));
  for (const m of root.listMeshes()) transformMesh(m, fix);
  const srcPrims = root.listMeshes().flatMap((m) => m.listPrimitives());
  const lodNodes = [];
  t.lods.forEach((lod, i) => {
    const mesh = doc.createMesh(`LOD${i}`);
    for (const p of srcPrims) {
      const q = doc.createPrimitive().setMaterial(p.getMaterial()).setMode(p.getMode());
      for (const sem of p.listSemantics()) q.setAttribute(sem, p.getAttribute(sem).clone());
      q.setIndices(p.getIndices().clone());
      const isBark = p.getMaterial().getAlphaMode() === 'OPAQUE';
      const ratio = isBark ? lod.bark : lod.leaf;
      if (ratio < 1) simplifyFoliage(doc, q, ratio, lod.error ?? 0.1, !!lod.sloppy && !isBark);
      mesh.addPrimitive(q);
    }
    lodNodes.push(doc.createNode(`LOD${i}`).setMesh(mesh));
  });
  for (const n of scene.listChildren()) scene.removeChild(n);
  for (const n of lodNodes) scene.addChild(n);
  await doc.transform(prune({ keepLeaves: true }));
  await encodeColourTextures(doc, (m) => (m.getAlphaMode() === 'OPAQUE' ? t.barkSize : t.foliageSize));
  const file = path.join(outDir, `${t.id}.glb`);
  const size = await finish(doc, file);
  const tris = lodNodes.map((n) => n.getMesh().listPrimitives().reduce((a, p) => a + triCount(p), 0));
  console.log(`model ${t.id.padEnd(24)} LODs ${tris.join(' / ')} tris  ${kb(size)}`);
}

// ---------------------------------------------------------------- fern

async function buildFern(raw, f, outDir) {
  const dir = path.join(raw, f.dir);
  if (!fs.existsSync(path.join(dir, 'scene.gltf'))) return console.log(`model ${f.id}: source not found, skipped`);
  // The source uses KHR_materials_pbrSpecularGlossiness; take its diffuse texture as the base colour.
  const doc = await readPatched(dir, (json) => {
    for (const m of json.materials ?? []) {
      const sg = m.extensions?.KHR_materials_pbrSpecularGlossiness;
      m.pbrMetallicRoughness = { baseColorTexture: sg?.diffuseTexture, metallicFactor: 0, roughnessFactor: 0.85 };
      delete m.extensions;
      delete m.normalTexture;
      delete m.occlusionTexture;
    }
    delete json.extensionsUsed;
    delete json.extensionsRequired;
  });
  bakeWorld(doc);
  const prims = doc.getRoot().listMeshes().flatMap((m) => m.listPrimitives());
  for (const p of prims) {
    for (const sem of p.listSemantics()) if (!['POSITION', 'NORMAL', 'TEXCOORD_0'].includes(sem)) p.setAttribute(sem, null);
    foliageMaterial(p.getMaterial(), 0.4);
  }
  const b = boundsOf(prims);
  const k = f.size / Math.max(b.size[0], b.size[2]);
  for (const m of doc.getRoot().listMeshes()) transformMesh(m, mul(S4(k, k, k), T4(-b.ctr[0], -b.mn[1], -b.ctr[2])));
  await doc.transform(prune({ keepLeaves: true }));
  await encodeColourTextures(doc, () => f.textureSize);
  const file = path.join(outDir, `${f.id}.glb`);
  const size = await finish(doc, file);
  console.log(`model ${f.id.padEnd(24)} ${sceneTris(doc)} tris  ${kb(size)}`);
}

// ---------------------------------------------------------------- bike

/**
 * Bike layout (game space: forward is -z, right is +x, y up, ground at y = 0, origin between the wheels):
 *   Frame (front triangle, seat, cables), Chain (the source chain; the game draws a moving one instead),
 *   Swingarm (main pivot) > { SwingarmMesh, WheelR, SeatstayPivot (rear axle) > Seatstay },
 *   Rocker (frame pivot) > RockerMesh, Shock (lower eye, +y along the shock) > ShockMesh,
 *   Cranks (bottom bracket; cranks level, left pedal forward) > { CranksMesh, PedalBodyL/R (spindle) > { mesh, PedalL/R } },
 *   ForkPivot > Steer > { Fork (bars, crowns, stanchions), Lowers > { LowersMesh (lowers, front caliper), WheelF }, GripL, GripR }.
 * ForkPivot sits at the front axle and leans back along the steering axis; rotate Steer about its y axis to steer and
 * move Lowers along its y axis for the fork travel. Turn Swingarm about x for the rear travel (src/render/bikeRig.ts).
 * Meshes are on leaf nodes only (the quantization of meshopt moves the mesh nodes). Anchors: PedalL, PedalR (top centre
 * of the pedal platforms), Seat (top of the saddle), and the linkage points EyeFront, EyeRear and SeatstayTop.
 */
async function buildBike(raw, B, outDir) {
  const dir = path.join(raw, B.dir);
  if (!fs.existsSync(path.join(dir, 'scene.gltf'))) return console.log(`model ${B.id}: source not found, the game keeps the procedural bike`);
  const doc = await readPatched(dir, (json) => {
    // Clearcoat is dropped (the game's material has no use for it).
    for (const m of json.materials ?? []) delete m.extensions;
    delete json.extensionsUsed;
  });
  const root = doc.getRoot();
  const scene = root.listScenes()[0];
  const s = B.scale;
  // The model faces +x; the game faces -z.
  bakeWorld(doc, mul(S4(s, s, s), RY(Math.PI / 2)));
  const nodes = scene.listChildren();
  const byName = (re) => nodes.filter((n) => re.test(n.getName()));
  const prim = (n) => n.getMesh().listPrimitives()[0];
  const wheelR = byName(/^Wheel_B/);
  const wheelF = byName(/^Wheel_F/);
  const bR = boundsOf(wheelR.map(prim));
  const bF = boundsOf(wheelF.map(prim));
  // Ground contact and the middle between the axles.
  const gy = Math.min(bR.mn[1], bF.mn[1]);
  const midZ = (bR.ctr[2] + bF.ctr[2]) / 2;
  const toGround = T4(0, -gy, -midZ);
  const rearAxle = [0, bR.ctr[1] - gy, bR.ctr[2] - midZ];
  const frontAxle = [0, bF.ctr[1] - gy, bF.ctr[2] - midZ];
  for (const n of nodes) transformMesh(n.getMesh(), toGround);

  // Split the "Steer" mesh: the handlebar, stem and front fork (in front of the head tube) versus the cables and bits at the back.
  const steerNode = byName(/^Steer/)[0];
  const steerPrim = prim(steerNode);
  const forkTris = [];
  const restTris = [];
  // Pieces that start in front of x = 0.2 (model units) belong to the fork; the brake cable to the rear wheel stays on the frame.
  const forkLimitZ = -0.2 * s - midZ;
  for (const tris of pieces(steerPrim)) (triBounds(steerPrim, tris).mx[2] < forkLimitZ ? forkTris : restTris).push(...tris);
  const forkPrim = subPrimitive(doc, steerPrim, forkTris);
  const steerRest = subPrimitive(doc, steerPrim, restTris);
  // Steering axis: from the front axle to the middle of the handlebar.
  const forkBox = boundsOf([forkPrim]);
  const top = positions(forkPrim).filter((v) => Math.abs(v[0]) < 0.03 && v[1] > forkBox.mx[1] - 0.06 * s);
  const barCtr = [0, 1, 2].map((a) => top.reduce((acc, v) => acc + v[a], 0) / top.length);
  const axis = [0, barCtr[1] - frontAxle[1], barCtr[2] - frontAxle[2]];
  const tilt = Math.atan2(axis[2], axis[1]); // positive: the top leans back (+z)
  const toFork = mul(RX(-tilt), T4(-frontAxle[0], -frontAxle[1], -frontAxle[2]));

  // Grip anchors: average of the handlebar vertices in the grip zone (still in bike space).
  const grips = {};
  for (const sx of [-1, 1]) {
    const zone = positions(forkPrim).filter((v) => v[0] * sx > 0.17 * s && v[0] * sx < 0.285 * s && v[1] > forkBox.mx[1] - 0.05 * s);
    grips[sx] = [0, 1, 2].map((a) => zone.reduce((acc, v) => acc + v[a], 0) / zone.length);
  }
  transformPrims([forkPrim], toFork);
  for (const n of wheelF) transformMesh(n.getMesh(), toFork);

  // Cranks: turn the crank set about the bottom bracket so that the pedals are level, the left one forward.
  const crankNodes = byName(/^Pedal/);
  const crankSet = crankNodes.find((n) => n.getName() === 'Pedal_Textures_0');
  const crankBox = boundsOf([prim(crankSet)]);
  const bb = crankBox.ctr;
  const pedL = boundsOf([prim(crankNodes.find((n) => n.getName() === 'Pedal_L_Textures_0'))]).ctr;
  // Left of the rider is -x in game space; forward is -z. Angle of the left pedal about the bottom bracket in the y-z plane (x lateral).
  const ang = Math.atan2(pedL[2] - bb[2], pedL[1] - bb[1]); // polar angle in the (y, z) plane
  const rotCranks = mul(T4(0, bb[1], bb[2]), mul(RX(-Math.PI / 2 - ang), T4(0, -bb[1], -bb[2])));
  for (const n of crankNodes) transformMesh(n.getMesh(), rotCranks);

  // Letters on the frame (flat decals) are removed.
  const bodyTex = byName(/^Body_Textures/)[0];
  const bodyPrim = prim(bodyTex);
  const keep = [];
  let letters = 0;
  for (const tris of pieces(bodyPrim)) {
    const bbx = triBounds(bodyPrim, tris);
    const flat = bbx.mx[0] - bbx.mn[0] < 1e-4 && tris.length <= 60;
    if (flat) letters += tris.length;
    else keep.push(...tris);
  }
  const bodyClean = subPrimitive(doc, bodyPrim, keep);
  // Saddle: the highest piece of the body.
  let seat = [0, 0, 0];
  {
    let best = -1;
    for (const tris of pieces(bodyClean)) {
      const bbx = triBounds(bodyClean, tris);
      if (bbx.mx[1] > best) {
        best = bbx.mx[1];
        seat = [0, bbx.mx[1], (bbx.mn[2] + bbx.mx[2]) / 2];
      }
    }
  }

  // ---- suspension and drivetrain parts (moved by the game, see src/render/bikeRig.ts)
  // Pieces by their bounds (bike space, metres): the stays and the rear axle parts swing about the main pivot, the
  // rocker turns on the frame, the shock shortens, the front caliper and the fork lowers slide with the front wheel.
  const split = (p, label) => {
    const out = new Map();
    for (const tris of pieces(p)) {
      const l = label(triBounds(p, tris), tris);
      if (!out.has(l)) out.set(l, []);
      out.get(l).push(...tris);
    }
    return out;
  };
  const sub = (p, tris) => (tris?.length ? subPrimitive(doc, p, tris) : null);
  const bodyMatPrim = prim(byName(/^Body_Mat/)[0]);
  const matParts = split(bodyMatPrim, (b) => (b.mn[2] > 0.1 && b.mx[2] > 0.6 ? (b.mx[1] > 0.5 ? 'seatstay' : 'chainstay') : 'frame'));
  const texParts = split(bodyClean, (b, tris) => {
    const size = b.mx.map((v, k) => v - b.mn[k]);
    if (tris.length > 1000 && size[0] < 0.012) return 'chain';
    if (b.mx[2] < -0.45) return 'frontBrake';
    if (b.mn[2] > 0.45) return 'rear';
    if (b.mn[1] > 0.38 && b.mx[1] > 0.6 && b.mn[2] > 0.05 && b.mx[2] < 0.2 && size[0] < 0.06) return 'shock';
    if (b.mn[1] > 0.55 && b.mx[1] < 0.66 && b.mn[2] > 0.08 && b.mx[2] < 0.31) return 'rocker';
    return 'frame';
  });
  // Fork: the lowers (below the arch) slide; the legs are cut at the top of the lowers (a ring of the mesh at 0.41 m).
  const LOWERS_TOP = 0.42;
  const forkParts = new Map([
    ['fork', []],
    ['lowers', []],
  ]);
  {
    const idx = forkPrim.getIndices().getArray();
    const P = forkPrim.getAttribute('POSITION');
    const v = [0, 0, 0];
    for (const tris of pieces(forkPrim)) {
      const b = triBounds(forkPrim, tris);
      const leg = b.mn[1] < 0.1 && b.mx[1] > 0.6 && b.mx[0] - b.mn[0] < 0.06;
      if (!leg) {
        forkParts.get(b.mx[1] < LOWERS_TOP + 0.03 ? 'lowers' : 'fork').push(...tris);
        continue;
      }
      for (const t of tris) {
        let y = 0;
        for (let k = 0; k < 3; k++) y += P.getElement(idx[t * 3 + k], v)[1] / 3;
        forkParts.get(y < LOWERS_TOP ? 'lowers' : 'fork').push(t);
      }
    }
  }
  // Pivots (bike space): main pivot by the bottom bracket, rocker pivot on the seat tube, rocker eyes, shock eyes.
  const P_MAIN = [0, 0.36, 0.17];
  const P_ROCKER = [0, 0.574, 0.253];
  const EYE_FRONT = [0, 0.625, 0.105];
  const EYE_REAR = [0, 0.57, 0.28];
  const SHOCK_LOW = [0, 0.4, 0.155];
  const shockAngle = Math.atan2(EYE_FRONT[2] - SHOCK_LOW[2], EYE_FRONT[1] - SHOCK_LOW[1]);
  const neg = (p) => T4(-p[0], -p[1], -p[2]);

  // ---- assemble
  const meshOf = (name, prims) => {
    const m = doc.createMesh(name);
    for (const p of prims) if (p) m.addPrimitive(p);
    return m;
  };
  const frameMesh = meshOf('Frame', [sub(bodyMatPrim, matParts.get('frame')), sub(bodyClean, texParts.get('frame')), steerRest]);
  // Swing arm: chainstays and the rear axle parts, relative to the main pivot.
  const swingPrims = [sub(bodyMatPrim, matParts.get('chainstay')), sub(bodyClean, texParts.get('rear'))].filter(Boolean);
  transformPrims(swingPrims, neg(P_MAIN));
  // Seatstays: relative to the rear axle (they turn about it to follow the rocker).
  const seatPrims = [sub(bodyMatPrim, matParts.get('seatstay'))].filter(Boolean);
  transformPrims(seatPrims, neg(rearAxle));
  const rockerPrims = [sub(bodyClean, texParts.get('rocker'))].filter(Boolean);
  transformPrims(rockerPrims, neg(P_ROCKER));
  // Shock: local +y along the shock from its lower eye.
  const shockPrims = [sub(bodyClean, texParts.get('shock'))].filter(Boolean);
  transformPrims(shockPrims, mul(RX(-shockAngle), neg(SHOCK_LOW)));
  const chainPrims = [sub(bodyClean, texParts.get('chain'))].filter(Boolean);
  // Fork: the crowns, stanchions and bars stay on the steerer; the lowers and the front caliper slide.
  const forkUpper = subPrimitive(doc, forkPrim, forkParts.get('fork'));
  const forkLower = subPrimitive(doc, forkPrim, forkParts.get('lowers'));
  const brakeF = sub(bodyClean, texParts.get('frontBrake'));
  if (brakeF) transformPrims([brakeF], toFork);
  // Cranks: the crank arms and the chainring turn about the bottom bracket; the pedal bodies about their spindles.
  const pedalNodeL = crankNodes.find((n) => n.getName() === 'Pedal_L_Textures_0');
  const pedalNodeR = crankNodes.find((n) => n.getName() === 'Pedal_R_Textures_0');
  const bbAxle = [0, bb[1], bb[2]];
  const pedLb = boundsOf([prim(pedalNodeL)]);
  const pedRb = boundsOf([prim(pedalNodeR)]);
  transformPrims(crankSet.getMesh().listPrimitives(), neg(bbAxle));
  transformPrims(pedalNodeL.getMesh().listPrimitives(), neg(pedLb.ctr));
  transformPrims(pedalNodeR.getMesh().listPrimitives(), neg(pedRb.ctr));
  // Brake rotors: their own shiny material (they are part of the wheel's palette primitive in the source).
  const rotorMat = doc.createMaterial('Mat_Rotor').setBaseColorFactor([0.62, 0.63, 0.66, 1]).setMetallicFactor(0.9).setRoughnessFactor(0.28);
  const splitRotor = (list) => {
    for (const n of list)
      for (const p of n.getMesh().listPrimitives()) {
        if (p.getMaterial()?.getName() !== 'Textures') continue;
        const parts = split(p, (b) => {
          const size = b.mx.map((v, k) => v - b.mn[k]);
          return size[0] < 0.01 && size[1] > 0.15 && size[1] < 0.26 && size[2] > 0.15 ? 'rotor' : 'rest';
        });
        if (!parts.get('rotor')) continue;
        const rotor = subPrimitive(doc, p, parts.get('rotor')).setMaterial(rotorMat);
        const rest = subPrimitive(doc, p, parts.get('rest'));
        n.getMesh().removePrimitive(p);
        n.getMesh().addPrimitive(rest).addPrimitive(rotor);
      }
  };
  // Wheels turn about their own centre: shift the vertices to the axle and put the axle in the node.
  transformPrims(wheelR.flatMap((n) => n.getMesh().listPrimitives()), T4(-rearAxle[0], -rearAxle[1], -rearAxle[2]));
  splitRotor(wheelR);
  splitRotor(wheelF);
  const meshR = meshOf('WheelR', wheelR.flatMap((n) => n.getMesh().listPrimitives()));
  const meshF = meshOf('WheelF', wheelF.flatMap((n) => n.getMesh().listPrimitives()));

  for (const n of scene.listChildren()) scene.removeChild(n);
  const q = (rx) => [Math.sin(rx / 2), 0, 0, Math.cos(rx / 2)];
  const rel = (p, o) => p.map((v, k) => v - o[k]);
  const frame = doc.createNode('Frame').setMesh(frameMesh);
  const chain = doc.createNode('Chain').setMesh(meshOf('Chain', chainPrims));
  // Swing arm (empty) > SwingarmMesh, WheelR, SeatstayPivot (at the rear axle) > Seatstay.
  const swing = doc.createNode('Swingarm').setTranslation(P_MAIN);
  swing.addChild(doc.createNode('SwingarmMesh').setMesh(meshOf('Swingarm', swingPrims)));
  const wr = doc.createNode('WheelR').setMesh(meshR).setTranslation(rel(rearAxle, P_MAIN));
  const stayPivot = doc.createNode('SeatstayPivot').setTranslation(rel(rearAxle, P_MAIN));
  stayPivot.addChild(doc.createNode('Seatstay').setMesh(meshOf('Seatstay', seatPrims)));
  swing.addChild(wr).addChild(stayPivot);
  const rocker = doc.createNode('Rocker').setTranslation(P_ROCKER);
  rocker.addChild(doc.createNode('RockerMesh').setMesh(meshOf('Rocker', rockerPrims)));
  const shock = doc.createNode('Shock').setTranslation(SHOCK_LOW).setRotation(q(shockAngle));
  shock.addChild(doc.createNode('ShockMesh').setMesh(meshOf('Shock', shockPrims)));
  // Linkage points for the game (bike space): the rocker eyes and the top of the seatstays.
  const marks = [
    ['EyeFront', EYE_FRONT],
    ['EyeRear', EYE_REAR],
    ['SeatstayTop', [0, 0.578, 0.25]],
  ].map(([n, p]) => doc.createNode(n).setTranslation(p));
  const pivot = doc.createNode('ForkPivot').setTranslation(frontAxle).setRotation(q(tilt));
  const steer = doc.createNode('Steer');
  const fork = doc.createNode('Fork').setMesh(meshOf('Fork', [forkUpper]));
  // Lowers (empty, slides along the steering axis) > LowersMesh, WheelF.
  const lowers = doc.createNode('Lowers');
  lowers.addChild(doc.createNode('LowersMesh').setMesh(meshOf('Lowers', [forkLower, brakeF])));
  lowers.addChild(doc.createNode('WheelF').setMesh(meshF));
  const gl = doc.createNode('GripL').setTranslation(apply(toFork, grips[-1]));
  const gr = doc.createNode('GripR').setTranslation(apply(toFork, grips[1]));
  steer.addChild(fork).addChild(lowers).addChild(gl).addChild(gr);
  pivot.addChild(steer);
  // Cranks (empty, at the bottom bracket) > CranksMesh, PedalBodyL/R (at the spindles) > PedalMesh, PedalL/R anchor.
  const cranksNode = doc.createNode('Cranks').setTranslation(bbAxle);
  cranksNode.addChild(doc.createNode('CranksMesh').setMesh(meshOf('Cranks', crankSet.getMesh().listPrimitives())));
  const anchors = {};
  for (const [side, node, b] of [
    ['L', pedalNodeL, pedLb],
    ['R', pedalNodeR, pedRb],
  ]) {
    const body = doc.createNode(`PedalBody${side}`).setTranslation(rel(b.ctr, bbAxle));
    body.addChild(doc.createNode(`PedalMesh${side}`).setMesh(meshOf(`Pedal${side}`, node.getMesh().listPrimitives())));
    // Anchor: top centre of the platform (the rider's foot), relative to the spindle.
    anchors[side] = doc.createNode(`Pedal${side}`).setTranslation([0, b.mx[1] - b.ctr[1], 0]);
    body.addChild(anchors[side]);
    cranksNode.addChild(body);
  }
  const st = doc.createNode('Seat').setTranslation(seat);
  for (const n of [frame, chain, swing, rocker, shock, ...marks, cranksNode, pivot, st]) scene.addChild(n);

  // ---- materials
  for (const m of root.listMaterials()) {
    m.setDoubleSided(false).setBaseColorFactor(m.getName() === 'Mat_Wheel' ? [0.03, 0.03, 0.03, 1] : [1, 1, 1, 1]);
    if (m.getName() === 'Mat_Body') m.setRoughnessFactor(0.38).setMetallicFactor(0.2);
    else if (m.getName() === 'Mat_Wheel') m.setRoughnessFactor(0.92).setMetallicFactor(0);
    else m.setRoughnessFactor(0.5).setMetallicFactor(0.35);
  }
  await doc.transform(prune({ keepLeaves: true }));
  // The palette texture is tiny (128 px); one ETC1S level keeps it crisp enough.
  const tex = root.listTextures()[0];
  if (tex) {
    const { data, info } = await sharp(tex.getImage()).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const ktx = await encodeRgba(new Uint8Array(data.buffer, data.byteOffset, data.byteLength), info.width, info.height, 'etc1s-srgb');
    tex.setImage(ktx).setMimeType('image/ktx2').setURI('palette.ktx2');
    doc.createExtension(KHRTextureBasisu).setRequired(true);
  }
  const file = path.join(outDir, `${B.id}.glb`);
  const size = await finish(doc, file);
  const f2 = (a) => a.map((v) => v.toFixed(3)).join(',');
  console.log(`model ${B.id.padEnd(24)} ${sceneTris(doc)} tris (${letters} letter tris removed)  ${kb(size)}`);
  console.log(`  wheelbase ${(frontAxle[2] - rearAxle[2]).toFixed(3)}  wheel dia ${(bR.size[1]).toFixed(3)}  tilt ${((tilt * 180) / Math.PI).toFixed(1)} deg`);
  console.log(`  grips ${f2(grips[-1])} | ${f2(grips[1])}  pedals ${f2(pedLb.ctr)} | ${f2(pedRb.ctr)}  seat ${f2(seat)}`);
  console.log(`  parts: swing ${swingPrims.length}, seatstays ${seatPrims.length}, rocker ${rockerPrims.length}, shock ${shockPrims.length}, chain ${chainPrims.length}, front brake ${brakeF ? 1 : 0}, lowers ${forkParts.get('lowers').length} tris`);
}

export async function buildCcbyModels(args = parseArgs()) {
  const raw = rawDir(args);
  const outDir = ensureDir(path.join(OUT, 'models'));
  const only = args.only ? new Set(String(args.only).split(',')) : null;
  const want = (id) => !only || only.has(id);
  for (const t of CCBY_TREES) if (want(t.id)) await buildTree(raw, t, outDir);
  if (want(CCBY_FERN.id)) await buildFern(raw, CCBY_FERN, outDir);
  if (want(CCBY_BIKE.id)) await buildBike(raw, CCBY_BIKE, outDir);
}

if (process.argv[1]?.endsWith('models-ccby.mjs')) {
  buildCcbyModels().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
