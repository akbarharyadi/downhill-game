// Models: simplify, KTX2 textures, meshopt compression, one .glb per model.
// Usage: node tools/assets/models.mjs [--raw=<assets-raw>] [--only=rock_07,rider_body,rider_anims]
import fs from 'node:fs';
import path from 'node:path';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS, KHRTextureBasisu } from '@gltf-transform/extensions';
import { compactPrimitive, dedup, meshopt, prune, resample, simplifyPrimitive, weld, weldPrimitive, listTextureSlots } from '@gltf-transform/functions';
import { MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';
import sharp from 'sharp';
import { MODELS, RIDER, RIDER_ANIMS, RIDER_MTB, TRAIL_ROCKS } from './catalog.mjs';
import { OUT, ensureDir, kb, parseArgs, rawDir } from './config.mjs';
import { encodeRgba } from './ktx.mjs';

await MeshoptEncoder.ready;
await MeshoptSimplifier.ready;

export const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.encoder': MeshoptEncoder });

export function triCount(prim) {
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
export async function texturesToKtx2(doc, maxSize, dataMode = 'etc1s-linear') {
  const textures = doc.getRoot().listTextures();
  for (const tex of textures) {
    const img = tex.getImage();
    if (!img || tex.getMimeType() === 'image/ktx2') continue;
    const slots = listTextureSlots(tex);
    const meta = await sharp(img).metadata();
    const size = Math.min(maxSize, meta.width ?? maxSize);
    // Keep the aspect ratio of a non-square map (the venue mesh fence is 1:2); the size stays a multiple of 4.
    const h = Math.max(4, Math.round(((meta.height ?? size) * size) / (meta.width ?? size) / 4) * 4);
    const { data, info } = await sharp(img).resize(size, h, { fit: 'fill' }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const rgba = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    const mode = slots.some((s) => /normal/i.test(s)) ? 'uastc-linear' : slots.some((s) => /baseColor|emissive/i.test(s)) ? 'etc1s-srgb' : dataMode;
    const ktx = await encodeRgba(rgba, info.width, info.height, mode);
    tex.setImage(ktx).setMimeType('image/ktx2');
    if (tex.getURI()) tex.setURI(tex.getURI().replace(/\.(png|jpe?g|webp)$/i, '.ktx2'));
  }
  if (textures.length) doc.createExtension(KHRTextureBasisu).setRequired(true);
}

export async function finish(doc, file) {
  await doc.transform(dedup(), prune({ keepLeaves: true }), meshopt({ encoder: MeshoptEncoder, level: 'medium' }));
  await io.write(file, doc);
  return fs.statSync(file).size;
}

export function sceneTris(doc) {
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
export function simplifyFoliage(doc, prim, ratio, error, sloppy) {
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

/**
 * The new rider (our own Blender model on CC0 MakeHuman and Quaternius assets): kept as built, with its LOD0/LOD1 meshes,
 * the AttackDrape morph target, the Grip_Pose clip and the extras. Only the textures are re-encoded as KTX2
 * (UASTC for normals and for the ORM maps, because the blue channel is the team-colour mask) and the meshes get meshopt.
 */
async function buildRiderMtb(args, outDir) {
  const src = path.resolve(String(args['rider-mtb'] || path.join(rawDir(args), RIDER_MTB.src)));
  if (!fs.existsSync(src)) return console.log(`model ${RIDER_MTB.id}: source not found (${src}), the game keeps the old rider`);
  const doc = await io.read(src);
  const root = doc.getRoot();
  await texturesToKtx2(doc, 2048, 'uastc-linear');
  const out = path.join(outDir, `${RIDER_MTB.id}.glb`);
  const size = await finish(doc, out);
  console.log(`model ${RIDER_MTB.id.padEnd(24)} ${sceneTris(doc)} tris, ${root.listSkins()[0]?.listJoints().length ?? 0} joints, clips ${root.listAnimations().map((a) => a.getName()).join(', ')}  ${kb(size)}`);
}

/** The baked trail rocks (Blender, tools/blender/trail_detail.py): KTX2 textures and meshopt, the four meshes kept. */
async function buildTrailRocks(raw, outDir) {
  const src = path.join(raw, TRAIL_ROCKS.src);
  if (!fs.existsSync(src)) return console.log(`model ${TRAIL_ROCKS.id}: source not found, the trail stones use the rock models`);
  const doc = await io.read(src);
  await texturesToKtx2(doc, TRAIL_ROCKS.size, 'etc1s-linear');
  const out = path.join(outDir, `${TRAIL_ROCKS.id}.glb`);
  const size = await finish(doc, out);
  console.log(`model ${TRAIL_ROCKS.id.padEnd(24)} ${sceneTris(doc)} tris, ${doc.getRoot().listMeshes().length} meshes  ${kb(size)}`);
}

export async function buildModels(args = parseArgs()) {
  const mtbOnly = args['rider-mtb'] && args.only === RIDER_MTB.id;
  const raw = mtbOnly ? '' : rawDir(args);
  const outDir = ensureDir(path.join(OUT, 'models'));
  const only = args.only ? new Set(String(args.only).split(',')) : null;
  const want = (id) => !only || only.has(id);
  for (const m of MODELS) if (want(m.id)) await buildPolyHaven(raw, m, outDir);
  if (want(RIDER.id)) await buildRider(raw, outDir);
  if (want(RIDER_ANIMS.id)) await buildAnims(raw, outDir);
  if (want(RIDER_MTB.id)) await buildRiderMtb(args, outDir);
  if (want(TRAIL_ROCKS.id)) await buildTrailRocks(raw, outDir);
}

if (process.argv[1]?.endsWith('models.mjs')) {
  buildModels().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
