// Sky: copy the Radiance .hdr files (the browser loads them with HDRLoader and builds the PMREM).
// Usage: node tools/assets/hdri.mjs [--raw=<assets-raw>] [--hdri-4k]
import fs from 'node:fs';
import path from 'node:path';
import { HDRI } from './catalog.mjs';
import { OUT, ensureDir, kb, parseArgs, rawDir } from './config.mjs';

export function hdriFile(args = parseArgs()) {
  return `hdri/${HDRI.id}_${args['hdri-4k'] ? '4k' : '2k'}.hdr`;
}

export function buildHdri(args = parseArgs()) {
  const raw = rawDir(args);
  const outDir = ensureDir(path.join(OUT, 'hdri'));
  const res = args['hdri-4k'] ? ['2k', '4k'] : ['2k'];
  for (const r of res) {
    const src = path.join(raw, HDRI.dir, `${HDRI.id}_${r}.hdr`);
    const dst = path.join(outDir, `${HDRI.id}_${r}.hdr`);
    fs.copyFileSync(src, dst);
    console.log(`hdri ${path.basename(dst)}  ${kb(fs.statSync(dst).size)}`);
  }
  if (!args['hdri-4k']) fs.rmSync(path.join(outDir, `${HDRI.id}_4k.hdr`), { force: true });
}

if (process.argv[1]?.endsWith('hdri.mjs')) buildHdri();
