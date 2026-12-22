// Writes the Lite asset set and the download sizes (run after tools/assets/build.mjs):
//
//   node tools/assets/lite.mjs
//
// public/assets/manifest-lite.json: the same game with colour maps only (no detail maps) and the old rider model.
// public/assets/sizes.json: the download size of the full set and of the Lite set, for the loading screen.
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'public', 'assets');
const full = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));

const lite = structuredClone(full); // (carries the `files` hash map of manifest.json; run hash.mjs after changing a file)
// The detail maps (normal, roughness, occlusion) are most of the download: the game uses a flat one instead.
for (const e of Object.values(lite.textures ?? {})) if (e) delete e.nra;
// The new rider model is the largest model file: the old rider body is the fallback.
if (lite.models?.rider) delete lite.models.rider.mtb;
// The crowd is not drawn on the Mobile preset (and the Lite set is for slow links): leave its files out. The venue structures stay.
if (lite.venue) {
  delete lite.venue.crowd;
  delete lite.venue.impostorAlbedo;
  delete lite.venue.impostorNormal;
}

/** The files the game downloads for a manifest (the same list as AssetLibrary.planTasks; sounds: the first format). */
function files(m) {
  const set = new Set();
  const add = (p) => p && set.add(p);
  add(m.hdri);
  for (const e of Object.values(m.textures ?? {})) if (e) (add(e.albedo), add(e.nra));
  for (const list of Object.values(m.models ?? {})) {
    for (const e of Array.isArray(list) ? list : list ? [list] : []) (add(e.url), add(e.anims), add(e.mtb));
  }
  for (const p of Object.values(m.venue ?? {})) add(p);
  for (const v of Object.values(m.sounds ?? {})) add(Array.isArray(v) ? v[0] : v);
  return [...set];
}
const size = (m) => {
  const list = files(m);
  return { files: list.length + 1, bytes: list.reduce((a, p) => a + statSync(join(dir, p)).size, 0) };
};

writeFileSync(join(dir, 'manifest-lite.json'), JSON.stringify(lite, null, 2) + '\n');
const sizes = { full: size(full), lite: size(lite) };
writeFileSync(join(dir, 'sizes.json'), JSON.stringify(sizes) + '\n');
console.log(`full ${(sizes.full.bytes / 1048576).toFixed(1)} MB (${sizes.full.files} files), lite ${(sizes.lite.bytes / 1048576).toFixed(1)} MB (${sizes.lite.files} files)`);
