import { defineConfig } from 'vite';

// Relative base so the build works from any sub-path (GitHub Pages, etc.).
export default defineConfig({
  base: './',
  server: { host: '127.0.0.1', port: 5173, strictPort: false },
  preview: { host: '127.0.0.1', port: 4173, strictPort: false },
  // three is plain ESM; keeping it out of pre-bundling keeps the decoder URLs
  // (new URL(..., import.meta.url) in DRACOLoader/KTX2Loader) valid in dev.
  optimizeDeps: { exclude: ['three'] },
  build: { target: 'es2022', chunkSizeWarningLimit: 2500, sourcemap: false },
});
