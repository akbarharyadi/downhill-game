import { defineConfig, type Plugin } from 'vite';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';

/**
 * Writes dist/sw.js from tools/sw.template.js: the list of app files to store (the built JS, CSS and HTML, the
 * icons and the web app manifest) and a build id made from their names (Vite puts a content hash in each name) and from
 * the content of the files that have no hash in the name (the page, the icons, the web app manifest).
 * The game's own asset files are not listed here: the page stores those by hash (src/assets/store.ts).
 */
function serviceWorker(): Plugin {
  return {
    name: 'downhill-sw',
    apply: 'build',
    generateBundle(_opts, bundle) {
      const files = Object.keys(bundle).filter((f) => !f.endsWith('.map'));
      const icons = readdirSync('public/icons').map((f) => `icons/${f}`);
      const list = ['./', ...files, 'manifest.webmanifest', ...icons].sort();
      const h = createHash('sha256').update(list.join('\n'));
      h.update(readFileSync('index.html')); // the built page has no hash in its name
      for (const f of ['manifest.webmanifest', ...icons].sort()) h.update(readFileSync(`public/${f}`));
      const build = h.digest('hex').slice(0, 10);
      const src = readFileSync('tools/sw.template.js', 'utf8').replace('__BUILD__', build).replace('__PRECACHE__', JSON.stringify(list));
      this.emitFile({ type: 'asset', fileName: 'sw.js', source: src });
    },
  };
}

// Relative base so the build works from any sub-path (GitHub Pages, etc.).
export default defineConfig({
  base: './',
  plugins: [serviceWorker()],
  server: { host: '127.0.0.1', port: 5173, strictPort: false },
  preview: { host: '127.0.0.1', port: 4173, strictPort: false },
  // three is plain ESM; keeping it out of pre-bundling keeps the decoder URLs
  // (new URL(..., import.meta.url) in DRACOLoader/KTX2Loader) valid in dev.
  optimizeDeps: { exclude: ['three'] },
  build: { target: 'es2022', chunkSizeWarningLimit: 2500, sourcemap: false },
});
