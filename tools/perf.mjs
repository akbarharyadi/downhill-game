// Frame-time check: starts a solo race on the autopilot in the installed Chrome with vsync and the frame rate limit
// off, waits for the warm-up, then measures the frame times with requestAnimationFrame for a fixed time. It also
// samples renderer.info (draw calls and triangles) once per second.
//
//   npm run preview
//   node tools/perf.mjs [--quality=high] [--size=1600x900] [--seed=PINE42] [--seconds=20] [--webgl] [--cam=chase|helmet|chest]
//                       [--url=http://127.0.0.1:4173/] [--params=traa=0,canopy=0]
import { chromium } from 'playwright-core';

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    // Split at the first '=' only (--params=traa=0 keeps its value).
    const [k, ...rest] = a.replace(/^--/, '').split('=');
    const v = rest.length ? rest.join('=') : undefined;
    return [k, v ?? true];
  }),
);
const url = args.url ?? 'http://127.0.0.1:4173/';
const quality = args.quality ?? 'high';
const [W, H] = String(args.size ?? '1600x900').split('x').map(Number);
const seed = String(args.seed ?? 'PINE42');
const seconds = Number(args.seconds ?? 20);
const cam = String(args.cam ?? 'chase');
const webgl = !!args.webgl;
const extra = args.params ? `&${String(args.params).replace(/,/g, '&')}` : '';

const browser = await chromium.launch({
  channel: 'chrome',
  headless: false,
  args: [
    '--enable-unsafe-webgpu',
    '--ignore-gpu-blocklist',
    '--disable-gpu-vsync',
    '--disable-frame-rate-limit',
    `--window-size=${W},${H + 140}`,
  ],
});
const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
await page.addInitScript(
  ([q, sd, c]) => localStorage.setItem('downhill.settings', JSON.stringify({ quality: q, seed: sd, camera: c, sound: false, music: 0 })),
  [quality, seed, cam],
);
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
await page.goto(`${url}?debug=1&autopilot=1&seed=${encodeURIComponent(seed)}${webgl ? '&renderer=webgl' : ''}${extra}`);
await page.waitForFunction(() => window.__downhill && window.__downhill.state().phase === 'menu', null, { timeout: 180000 });
await page.evaluate(() => window.__downhill.solo());
// Warm-up: countdown, shader compilation, first LOD sorts.
await page.waitForTimeout(8000);
const result = await page.evaluate(async (sec) => {
  const times = [];
  const info = [];
  let last = performance.now();
  const t0 = last;
  let nextInfo = t0;
  await new Promise((resolve) => {
    const tick = () => {
      const now = performance.now();
      times.push(now - last);
      last = now;
      if (now >= nextInfo) {
        const st = window.__downhill.state();
        info.push(st.render);
        nextInfo = now + 1000;
      }
      if (now - t0 < sec * 1000) requestAnimationFrame(tick);
      else resolve();
    };
    requestAnimationFrame(tick);
  });
  const st = window.__downhill.state();
  return { times, info, backend: st.backend, camera: st.camera.mode };
}, seconds);
await browser.close();
const t = result.times.slice(1).sort((a, b) => a - b);
const avg = t.reduce((a, b) => a + b, 0) / t.length;
const pct = (p) => t[Math.min(t.length - 1, Math.floor(t.length * p))];
const dc = result.info.reduce((a, b) => a + b.drawCalls, 0) / result.info.length;
const tri = result.info.reduce((a, b) => a + b.triangles, 0) / result.info.length;
console.log(
  JSON.stringify({
    quality,
    params: args.params ?? '',
    backend: result.backend,
    camera: result.camera,
    size: `${W}x${H}`,
    frames: t.length,
    fps: Math.round(1000 / avg),
    msAvg: +avg.toFixed(2),
    msP95: +pct(0.95).toFixed(2),
    msP99: +pct(0.99).toFixed(2),
    drawCalls: Math.round(dc),
    trianglesM: +(tri / 1e6).toFixed(2),
    errors,
  }),
);
