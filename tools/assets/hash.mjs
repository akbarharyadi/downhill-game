// Writes a content hash and a size for every game asset file into the manifests:
//
//   node tools/assets/hash.mjs
//
// public/assets/manifest.json and manifest-lite.json get a `files` map { "textures/a.ktx2": { "hash": "<12 hex>", "bytes": 123 } }.
// The map covers every file under public/assets (not the manifests, sizes.json or CREDITS.md), in both manifests.
// A file keeps its hash while its bytes do not change, so a returning player downloads only the changed files.
// `npm run build` runs this before Vite. build.mjs and lite.mjs also call it.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'public', 'assets');
const SKIP = new Set(['manifest.json', 'manifest-lite.json', 'sizes.json', 'CREDITS.md']);

export function hashAssetFiles(dir = OUT) {
  const files = {};
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else {
        const rel = relative(dir, p).split('\\').join('/');
        if (SKIP.has(rel)) continue;
        const buf = readFileSync(p);
        files[rel] = { hash: createHash('sha256').update(buf).digest('hex').slice(0, 12), bytes: statSync(p).size };
      }
    }
  };
  walk(dir);
  return files;
}

/** Put the `files` map into the manifests (the other keys keep their order). */
export function writeFileHashes(dir = OUT) {
  const files = hashAssetFiles(dir);
  for (const name of ['manifest.json', 'manifest-lite.json']) {
    const p = join(dir, name);
    if (!existsSync(p)) continue;
    const m = JSON.parse(readFileSync(p, 'utf8'));
    delete m.files;
    m.files = files;
    writeFileSync(p, JSON.stringify(m, null, 2) + '\n');
  }
  return files;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const f = writeFileHashes();
  console.log(`hashes: ${Object.keys(f).length} files`);
}
