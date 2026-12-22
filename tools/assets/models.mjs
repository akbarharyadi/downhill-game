// Models: simplify, KTX2 textures, meshopt compression, one .glb per model.
// Usage: node tools/assets/models.mjs [--raw=<assets-raw>] [--only=rock_07,scots_pine,rider_body,rider_anims]
import fs from 'node:fs';
import path from 'node:path';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS, KHRTextureBasisu } from '@gltf-transform/extensions';
import { compactPrimitive, dedup, meshopt, prune, resample, simplifyPrimitive, weld, weldPrimitive, listTextureSlots } from '@gltf-transform/functions';
import { MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';
import sharp from 'sharp';
import { MODELS, PINE, RIDER, RIDER_ANIMS } from './catalog.mjs';
import { OUT, ensureDir, kb, parseArgs, rawDir } from './config.mjs';
import { encodeRgba } from './ktx.mjs';

await MeshoptEncoder.ready;
await MeshoptSimplifier.ready;

const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.encoder': MeshoptEncoder });

function triCount(prim) {
  const idx = prim.getIndices();
  return (idx ? idx.getCount() : prim.getAttribute('POSITION').getCount()) / 3;
}

/** Simplify every primitive to about `target` triangles. */
function simplifyTo(doc, target, error = 0.05) {
  for (const mesh of doc.getRoot().listMeshes())
    for (const prim of mesh.listPrimitives()) {
      const tris = triCount(prim);
      if (tris <= target) continue;
      simplifyPrimitive(prim, { simplifier: MeshoptSimplifier, ratio: target / tris, error, lockBorder: false });
    }
}

/** Re-encode every texture as KTX2: colour ETC1S sRGB, normals UASTC, other data ETC1S linear. */
async function texturesToKtx2(doc, maxSize) {
  const textures = doc.getRoot().listTextures();
  for (const tex of textures) {
    const img = tex.getImage();
    if (!img || tex.getMimeType() === 'image/ktx2') continue;
    const slots = listTextureSlots(tex);
    const meta = await sharp(img).metadata();
    const size = Math.min(maxSize, meta.width ?? maxSize);
    const { data, info } = await sharp(img).resize(size, size, { fit: 'fill' }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const rgba = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    const mode = slots.some((s) => /normal/i.test(s)) ? 'uastc-linear' : slots.some((s) => /baseColor|emissive/i.test(s)) ? 'etc1s-srgb' : 'etc1s-linear';
    const ktx = await encodeRgba(rgba, info.width, info.height, mode);
    tex.setImage(ktx).setMimeType('image/ktx2');
    if (tex.getURI()) tex.setURI(tex.getURI().replace(/\.(png|jpe?g|webp)$/i, '.ktx2'));
  }
  if (textures.length) doc.createExtension(KHRTextureBasisu).setRequired(true);
}

async function finish(doc, file) {
  await doc.transform(dedup(), prune({ keepLeaves: true }), meshopt({ encoder: MeshoptEncoder, level: 'medium' }));
  await io.write(file, doc);
  return fs.statSync(file).size;
}

function sceneTris(doc) {
  let n = 0;
  for (const mesh of doc.getRoot().listMeshes()) for (const p of mesh.listPrimitives()) n += triCount(p);
  return n;
}

async function buildPolyHaven(raw, m, outDir) {
  const src = path.join(raw, 'polyhaven', 'models', m.src.phModel, '1k', `${m.src.phModel}_1k.gltf`);
  const doc = await io.read(src);
  const before = sceneTris(doc);
  for (const mesh of doc.getRoot().listMeshes())
    for (const p of mesh.listPrimitives()) {
      // Scan vertex colours are not used by the materials; drop them so instancing stays simple.
      const c = p.getAttribute('COLOR_0');
      if (c) p.setAttribute('COLOR_0', null);
    }
  await doc.transform(weld());
  simplifyTo(doc, m.target);
  await texturesToKtx2(doc, 1024);
  const file = path.join(outDir, `${m.id}.glb`);
  const size = await finish(doc, file);
  console.log(`model ${m.id.padEnd(24)} ${before} -> ${sceneTris(doc)} tris  ${kb(size)}`);
}

/**
 * Aggressive simplification for far LODs of foliage made from many small disconnected pieces.
 * 'sloppy' merges vertices on a grid; otherwise the regular simplifier may delete whole small pieces (Prune).
 */
function simplifyFoliage(doc, prim, ratio, error, sloppy) {
  weldPrimitive(prim);
  const pos = prim.getAttribute('POSITION').getArray();
  const indices = new Uint32Array(prim.getIndices().getArray());
  const target = Math.floor((indices.length * ratio) / 3) * 3;
  const [out] = sloppy
    ? MeshoptSimplifier.simplifySloppy(indices, pos, 3, null, target, error)
    : MeshoptSimplifier.simplify(indices, pos, 3, target, error, ['Prune', 'Permissive']);
  prim.setIndices(doc.createAccessor().setType('SCALAR').setArray(out).setBuffer(prim.getIndices().getBuffer()));
  compactPrimitive(prim);
}

/** One file with three LOD meshes (nodes LOD0, LOD1, LOD2) that share one material. */
async function buildPine(raw, outDir) {
  const src = path.join(raw, PINE.src);
  if (!fs.existsSync(src)) return console.log('model scots_pine: source not found, the game keeps the procedural pines');
  const doc = await io.read(src);
  const root = doc.getRoot();
  const scene = root.listScenes()[0];
  const srcPrims = root.listMeshes().flatMap((m) => m.listPrimitives());
  for (const p of srcPrims) p.setAttribute('TANGENT', null);
  for (const mat of root.listMaterials()) mat.setMetallicFactor(0);
  const lodNodes = [];
  PINE.lods.forEach((lod, i) => {
    const mesh = doc.createMesh(`LOD${i}`);
    for (const p of srcPrims) {
      const q = doc.createPrimitive().setMaterial(p.getMaterial()).setMode(p.getMode());
      for (const sem of p.listSemantics()) q.setAttribute(sem, p.getAttribute(sem).clone());
      if (p.getIndices()) q.setIndices(p.getIndices().clone());
      if (lod.ratio < 1) simplifyFoliage(doc, q, lod.ratio, lod.error, !!lod.sloppy);
      mesh.addPrimitive(q);
    }
    const node = doc.createNode(`LOD${i}`).setMesh(mesh);
    lodNodes.push(node);
  });
  // Replace the source hierarchy with the LOD nodes (the source has an identity transform).
  for (const n of scene.listChildren()) scene.removeChild(n);
  for (const n of lodNodes) scene.addChild(n);
  await doc.transform(prune({ keepLeaves: true }));
  await texturesToKtx2(doc, PINE.textureSize);
  const file = path.join(outDir, `${PINE.id}.glb`);
  const size = await finish(doc, file);
  const tris = lodNodes.map((n) => n.getMesh().listPrimitives().reduce((a, p) => a + triCount(p), 0));
  console.log(`model ${PINE.id.padEnd(24)} LODs ${tris.join(' / ')} tris  ${kb(size)}`);
}

/** The rider body: only the body mesh and its skeleton; the game colours the kit per body part. */
async function buildRider(raw, outDir) {
  const dir = path.join(raw, RIDER.dir);
  const file = path.join(dir, RIDER.file);
  if (!fs.existsSync(file)) return console.log('model rider_body: source not found, the game keeps the procedural rider');
  const json = JSON.parse(fs.readFileSync(file, 'utf8'));
  // The kit is coloured in code, so the images are not needed (some image URIs in the source point to missing files).
  delete json.images;
  delete json.textures;
  delete json.samplers;
  for (const m of json.materials ?? []) {
    delete m.normalTexture;
    delete m.occlusionTexture;
    if (m.pbrMetallicRoughness) {
      delete m.pbrMetallicRoughness.baseColorTexture;
      delete m.pbrMetallicRoughness.metallicRoughnessTexture;
    }
  }
  const resources = {};
  for (const b of json.buffers ?? []) resources[b.uri] = new Uint8Array(fs.readFileSync(path.join(dir, b.uri)));
  const doc = await io.readJSON({ json, resources });
  for (const node of doc.getRoot().listNodes()) {
    if (node.getMesh() && !RIDER.keepMesh.test(node.getName()) && !RIDER.keepMesh.test(node.getMesh().getName())) node.setMesh(null);
  }
  await doc.transform(prune({ keepLeaves: true }));
  const out = path.join(outDir, `${RIDER.id}.glb`);
  const size = await finish(doc, out);
  console.log(`model ${RIDER.id.padEnd(24)} ${sceneTris(doc)} tris, ${doc.getRoot().listSkins()[0]?.listJoints().length ?? 0} joints  ${kb(size)}`);
}

/** Only the animation clips the game uses, without the preview mesh. */
async function buildAnims(raw, outDir) {
  const src = path.join(raw, RIDER_ANIMS.src);
  if (!fs.existsSync(src)) return console.log('model rider_anims: source not found, the rider is posed in code only');
  const doc = await io.read(src);
  const root = doc.getRoot();
  for (const a of root.listAnimations()) if (!RIDER_ANIMS.keep.includes(a.getName())) a.dispose();
  for (const n of root.listNodes()) {
    n.setMesh(null);
    n.setSkin(null);
  }
  for (const s of root.listSkins()) s.dispose();
  await doc.transform(resample(), prune({ keepLeaves: true }));
  const out = path.join(outDir, `${RIDER_ANIMS.id}.glb`);
  const size = await finish(doc, out);
  console.log(`model ${RIDER_ANIMS.id.padEnd(24)} clips ${root.listAnimations().map((a) => a.getName()).join(', ')}  ${kb(size)}`);
}

export async function buildModels(args = parseArgs()) {
  const raw = rawDir(args);
  const outDir = ensureDir(path.join(OUT, 'models'));
  const only = args.only ? new Set(String(args.only).split(',')) : null;
  const want = (id) => !only || only.has(id);
  for (const m of MODELS) if (want(m.id)) await buildPolyHaven(raw, m, outDir);
  if (want(PINE.id)) await buildPine(raw, outDir);
  if (want(RIDER.id)) await buildRider(raw, outDir);
  if (want(RIDER_ANIMS.id)) await buildAnims(raw, outDir);
}

if (process.argv[1]?.endsWith('models.mjs')) {
  buildModels().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
