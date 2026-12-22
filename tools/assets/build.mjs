// Full asset pipeline: raw downloads -> public/assets (KTX2 textures, meshopt glTF, HDRI, Opus/MP3) + manifest.json.
//
//   node tools/assets/build.mjs [--raw=<assets-raw>] [--steps=textures,models,hdri,audio] [--hdri-4k]
//   node tools/assets/build.mjs --steps=manifest      (only rewrite manifest.json and check sizes)
//
// The raw folder defaults to ../assets-raw next to the repo, or the ASSETS_RAW environment variable.
import fs from 'node:fs';
import path from 'node:path';
import { CCBY_BIKE, CCBY_FERN, CCBY_TREES, HDRI, MODELS, RIDER, RIDER_ANIMS, RIDER_MTB, SOUNDS, TEXTURES, TRAIL_ROCKS } from './catalog.mjs';
import { OUT, kb, parseArgs } from './config.mjs';
import { SCANS, scanScale } from './scan-bake.mjs';

const MAX_FILE = 50 * 1024 * 1024;
const MAX_TOTAL = 250 * 1024 * 1024;

/** In-game size of each model group: the longest horizontal side in metres (trees: height). */
const GROUP_SIZE = { rock: 2.2, stump: 1.4, trunk: 5.5, root: 2.4, branch: 1.5, fern: 1.1, trailrock: 1 };

function exists(rel) {
  return fs.existsSync(path.join(OUT, rel));
}

export function writeManifest(args = parseArgs()) {
  const hdri4k = `hdri/${HDRI.id}_4k.hdr`;
  const hdri2k = `hdri/${HDRI.id}_2k.hdr`;
  const textures = {};
  for (const t of TEXTURES) {
    const albedo = `textures/${t.id}_albedo.ktx2`;
    const nra = `textures/${t.id}_nra.ktx2`;
    if (exists(albedo) && exists(nra)) textures[t.id] = { albedo, nra, scale: t.scale };
  }
  // Trail detail baked from the CC BY photogrammetry scans (scan-bake.mjs).
  for (const sc of SCANS) {
    const albedo = `textures/${sc.id}_albedo.ktx2`;
    const nra = `textures/${sc.id}_nra.ktx2`;
    if (exists(albedo) && exists(nra)) textures[sc.id] = { albedo, nra, scale: scanScale(sc.id) };
  }
  const models = { tree: [], rock: [], rider: null, bike: null };
  for (const m of MODELS) {
    const url = `models/${m.id}.glb`;
    if (!exists(url)) continue;
    (models[m.group] ??= []).push({ url, size: GROUP_SIZE[m.group], ...(m.split ? { split: true } : {}) });
  }
  // Trees: each file has the nodes LOD0, LOD1, ... in metres, trunk base at the origin. `weight` is the share of the species near the trail and in the far forest.
  const TREE_WEIGHT = { conifer_sereib: [0.62, 0.25], pine_wenedi: [0.16, 0.55], birch_evolveduk: [0.22, 0.2] };
  for (const t of CCBY_TREES) if (exists(`models/${t.id}.glb`)) models.tree.push({ url: `models/${t.id}.glb`, height: t.height, lods: true, species: t.id, weight: { near: TREE_WEIGHT[t.id][0], far: TREE_WEIGHT[t.id][1] } });
  if (exists(`models/${CCBY_FERN.id}.glb`)) (models.fern ??= []).unshift({ url: `models/${CCBY_FERN.id}.glb`, scale: 1, native: true });
  models.bike = exists(`models/${CCBY_BIKE.id}.glb`) ? { url: `models/${CCBY_BIKE.id}.glb` } : null;
  // Baked trail stones (each mesh a variant).
  if (exists(`models/${TRAIL_ROCKS.id}.glb`)) models.trailrock = [{ url: `models/${TRAIL_ROCKS.id}.glb`, size: GROUP_SIZE.trailrock, split: true }];
  if (exists(`models/${RIDER.id}.glb`)) {
    models.rider = { url: `models/${RIDER.id}.glb`, height: 1.78, ...(exists(`models/${RIDER_ANIMS.id}.glb`) ? { anims: `models/${RIDER_ANIMS.id}.glb` } : {}) };
  }
  // The new rider (a second entry: the game uses it when the file loads and falls back to `rider` otherwise).
  if (models.rider && exists(`models/${RIDER_MTB.id}.glb`)) models.rider.mtb = `models/${RIDER_MTB.id}.glb`;
  // The race venue (venue.mjs). Each entry is optional.
  const venue = {};
  for (const [key, file] of [['start', 'models/venue_start.glb'], ['finish', 'models/venue_finish.glb'], ['dressing', 'models/course_dressing.glb'], ['crowd', 'models/crowd_spectators.glb'], ['impostorAlbedo', 'models/crowd_impostor_albedo.ktx2'], ['impostorNormal', 'models/crowd_impostor_normal.ktx2']])
    if (exists(file)) venue[key] = file;
  const sounds = {};
  for (const s of SOUNDS) {
    const alts = [`sounds/${s.id}.ogg`, `sounds/${s.id}.mp3`].filter(exists);
    if (alts.length) sounds[s.id] = alts;
  }
  const manifest = {
    version: 2,
    hdri: exists(hdri4k) && args['hdri-4k'] ? hdri4k : exists(hdri2k) ? hdri2k : null,
    textures,
    models,
    ...(Object.keys(venue).length ? { venue } : {}),
    sounds,
  };
  fs.writeFileSync(path.join(OUT, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  return manifest;
}

/** Sizes of every file in public/assets; fails when a file or the total is over the limit. */
export function checkSizes() {
  let total = 0;
  const big = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else {
        const n = fs.statSync(p).size;
        total += n;
        if (n > MAX_FILE) big.push(`${path.relative(OUT, p)} ${kb(n)}`);
      }
    }
  };
  walk(OUT);
  console.log(`public/assets total ${kb(total)}`);
  if (big.length) throw new Error(`Files over 50 MB: ${big.join(', ')}`);
  if (total > MAX_TOTAL) throw new Error(`public/assets is over 250 MB (${kb(total)})`);
}

async function main() {
  const args = parseArgs();
  const steps = new Set(String(args.steps || 'textures,scans,models,hdri,audio,manifest').split(','));
  steps.add('manifest');
  if (steps.has('textures')) await (await import('./textures.mjs')).buildTextures(args);
  if (steps.has('scans')) await (await import('./scan-bake.mjs')).buildScans(args);
  if (steps.has('models')) {
    await (await import('./models.mjs')).buildModels(args);
    await (await import('./models-ccby.mjs')).buildCcbyModels(args);
    await (await import('./venue.mjs')).buildVenue(args);
  }
  if (steps.has('hdri')) (await import('./hdri.mjs')).buildHdri(args);
  if (steps.has('audio')) (await import('./audio.mjs')).buildAudio(args);
  const m = writeManifest(args);
  (await import('./hash.mjs')).writeFileHashes();
  console.log(`manifest.json: ${Object.keys(m.textures).length} texture sets, ${Object.values(m.models).flat().filter(Boolean).length} models, ${Object.keys(m.sounds).length} sounds`);
  checkSizes();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
