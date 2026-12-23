// Terrain texture sets: albedo (ETC1S sRGB) and packed normal/roughness/AO (UASTC linear) as KTX2.
// Usage: node tools/assets/textures.mjs [--raw=<assets-raw>] [--size=2048] [--only=trail,mud]
import fs from 'node:fs';
import path from 'node:path';
import { unzipSync } from 'fflate';
import { TEXTURES } from './catalog.mjs';
import { OUT, ensureDir, kb, parseArgs, rawDir } from './config.mjs';
import { encodeRgba, readChannel, readRgba } from './ktx.mjs';

/** Find the source maps for a texture set. Returns file paths or Buffers. */
function sourceMaps(raw, src) {
  if (src.ph) {
    const dir = path.join(raw, 'polyhaven', 'textures', src.ph, '2k');
    const f = (m) => path.join(dir, `${src.ph}_${m}_2k.jpg`);
    return { albedo: f('diff'), normal: f('nor_gl'), rough: f('rough'), ao: f('ao') };
  }
  if (src.phModel) {
    const dir = path.join(raw, 'polyhaven', 'models', src.phModel, '2k', 'textures');
    const f = (m) => path.join(dir, `${src.phModel}_${m}_2k.jpg`);
    // ARM map: R = AO, G = roughness.
    return { albedo: f('diff'), normal: f('nor_gl'), arm: f('arm') };
  }
  if (src.manual) {
    // Our own bakes (PNG): <prefix>_albedo.png, _normal.png (OpenGL), _rough.png; no AO map (white).
    const f = (m) => path.join(raw, 'manual', `${src.manual}_${m}.png`);
    return { albedo: f('albedo'), normal: f('normal'), rough: f('rough'), ao: null };
  }
  if (src.acg) {
    const zip = path.join(raw, 'ambientcg', `${src.acg}_2K-JPG.zip`);
    const files = unzipSync(fs.readFileSync(zip), { filter: (e) => /\.jpg$/i.test(e.name) });
    const get = (suffix) => {
      const name = Object.keys(files).find((n) => n.endsWith(`_${suffix}.jpg`));
      if (!name) throw new Error(`${zip}: no ${suffix} map`);
      return Buffer.from(files[name]);
    };
    return { albedo: get('Color'), normal: get('NormalGL'), rough: get('Roughness'), ao: get('AmbientOcclusion') };
  }
  throw new Error(`Unknown texture source ${JSON.stringify(src)}`);
}

export async function buildTextures(args = parseArgs()) {
  const raw = rawDir(args);
  const outDir = ensureDir(path.join(OUT, 'textures'));
  const only = args.only ? new Set(String(args.only).split(',')) : null;
  const written = [];
  for (const t of TEXTURES) {
    if (only && !only.has(t.id)) continue;
    const size = Number(args.size) || t.size || 2048;
    const maps = sourceMaps(raw, t.src);
    const t0 = Date.now();

    const albedo = await readRgba(maps.albedo, size);
    const albedoKtx = await encodeRgba(albedo.data, size, size, 'etc1s-srgb');

    const nrm = await readRgba(maps.normal, size);
    const rough = maps.arm ? await readChannel(maps.arm, size, 1) : await readChannel(maps.rough, size, 0);
    const ao = maps.arm ? await readChannel(maps.arm, size, 0) : maps.ao ? await readChannel(maps.ao, size, 0) : new Uint8Array(size * size).fill(255);
    const nra = new Uint8Array(size * size * 4);
    for (let i = 0; i < size * size; i++) {
      nra[i * 4] = nrm.data[i * 4];
      nra[i * 4 + 1] = nrm.data[i * 4 + 1];
      nra[i * 4 + 2] = rough[i];
      nra[i * 4 + 3] = ao[i];
    }
    const nraKtx = await encodeRgba(nra, size, size, 'uastc-linear');

    const a = path.join(outDir, `${t.id}_albedo.ktx2`);
    const n = path.join(outDir, `${t.id}_nra.ktx2`);
    fs.writeFileSync(a, albedoKtx);
    fs.writeFileSync(n, nraKtx);
    written.push(a, n);
    console.log(`texture ${t.id.padEnd(8)} ${size}px  albedo ${kb(albedoKtx.length)}  nra ${kb(nraKtx.length)}  (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
  }
  return written;
}

if (process.argv[1]?.endsWith("textures.mjs")) {
  buildTextures().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
