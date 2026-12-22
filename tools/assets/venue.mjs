// Race venue: start, finish, course dressing, crowd spectators (glTF, KTX2, meshopt) and the crowd impostor atlas (KTX2).
// Usage: node tools/assets/venue.mjs [--raw=<assets-raw>] [--only=venue_start,...]   (also a step of build.mjs "models")
import fs from 'node:fs';
import path from 'node:path';
import { EXTMeshoptCompression } from '@gltf-transform/extensions';
import { dedup, prune, quantize, reorder } from '@gltf-transform/functions';
import { MeshoptEncoder } from 'meshoptimizer';
import sharp from 'sharp';
import { VENUE } from './catalog.mjs';
import { OUT, ensureDir, kb, parseArgs, rawDir } from './config.mjs';
import { encodeRgba } from './ktx.mjs';
import { io, sceneTris, texturesToKtx2 } from './models.mjs';

/**
 * Like finish() in models.mjs, but the positions stay float. The game takes the meshes of course_dressing.glb by name and
 * places them itself, so a position quantizer must not move the mesh offset into the node transform.
 */
async function finishVenue(doc, file) {
  await MeshoptEncoder.ready;
  await doc.transform(
    dedup(),
    // keepAttributes: the clock display and the board screen have no texture in the file, but the game puts a canvas on them (UV needed).
    prune({ keepLeaves: true, keepAttributes: true }),
    reorder({ encoder: MeshoptEncoder, target: 'size' }),
    quantize({ pattern: /^(NORMAL|TEXCOORD_\d+)$/, quantizeNormal: 10, quantizeTexcoord: 14 }),
  );
  doc.createExtension(EXTMeshoptCompression).setRequired(true).setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.QUANTIZE });
  await io.write(file, doc);
  return fs.statSync(file).size;
}

/** Files over this size fail the Cloudflare Pages upload (25 MiB each). */
const MAX_FILE = 25 * 1024 * 1024;

async function buildModel(raw, m, outDir) {
  const src = path.join(raw, VENUE.dir, m.file);
  if (!fs.existsSync(src)) return console.log(`model ${m.id}: source not found (${src}), the game keeps the code-made props`);
  const doc = await io.read(src);
  await texturesToKtx2(doc, m.size, 'uastc-linear');
  const out = path.join(outDir, `${m.id}.glb`);
  const size = await finishVenue(doc, out);
  if (size > MAX_FILE) throw new Error(`${m.id}.glb is ${kb(size)}, over the 25 MB Pages limit`);
  console.log(`model ${m.id.padEnd(24)} ${sceneTris(doc)} tris  ${kb(size)}`);
}

async function buildAtlas(raw, a, outDir) {
  const src = path.join(raw, VENUE.dir, a.file);
  if (!fs.existsSync(src)) return console.log(`texture ${a.id}: source not found, the game draws no impostors`);
  const { data, info } = await sharp(src).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const ktx = await encodeRgba(new Uint8Array(data.buffer, data.byteOffset, data.byteLength), info.width, info.height, a.mode);
  const out = path.join(outDir, `${a.id}.ktx2`);
  fs.writeFileSync(out, ktx);
  if (ktx.byteLength > MAX_FILE) throw new Error(`${a.id}.ktx2 is ${kb(ktx.byteLength)}, over the 25 MB Pages limit`);
  console.log(`texture ${a.id.padEnd(24)} ${info.width}x${info.height}  ${kb(ktx.byteLength)}`);
}

export async function buildVenue(args = parseArgs()) {
  const raw = rawDir(args);
  const outDir = ensureDir(path.join(OUT, 'models'));
  const only = args.only ? new Set(String(args.only).split(',')) : null;
  for (const m of VENUE.models) if (!only || only.has(m.id)) await buildModel(raw, m, outDir);
  for (const a of Object.values(VENUE.impostor)) if (!only || only.has(a.id)) await buildAtlas(raw, a, outDir);
}

if (process.argv[1]?.endsWith('venue.mjs')) {
  buildVenue().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
