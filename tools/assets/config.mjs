// Paths and command-line options shared by the asset pipeline scripts.
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

export const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const OUT = path.join(REPO, 'public', 'assets');

/** Parse `--key=value` and `--flag` arguments. */
export function parseArgs(argv = process.argv.slice(2)) {
  const out = {};
  for (const a of argv) {
    const m = /^--([^=]+)(?:=(.*))?$/.exec(a);
    if (m) out[m[1]] = m[2] ?? true;
  }
  return out;
}

/**
 * The folder with the raw downloads (MANIFEST.md, polyhaven/, ambientcg/, freesound/, opengameart/).
 * Order: --raw=<path>, then the ASSETS_RAW environment variable, then ../assets-raw next to the repo.
 */
export function rawDir(args = parseArgs()) {
  const dir = path.resolve(args.raw || process.env.ASSETS_RAW || path.join(REPO, '..', 'assets-raw'));
  if (!fs.existsSync(path.join(dir, 'MANIFEST.md'))) {
    throw new Error(`Raw asset folder not found or has no MANIFEST.md: ${dir} (use --raw=<path> or ASSETS_RAW)`);
  }
  return dir;
}

export function ensureDir(p) {
  fs.mkdirSync(p, { recursive: true });
  return p;
}

export function kb(n) {
  return n < 1024 * 1024 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1024 / 1024).toFixed(2)} MB`;
}

/** Run async jobs with a concurrency limit. */
export async function pool(items, limit, fn) {
  let next = 0;
  const out = new Array(items.length);
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}
