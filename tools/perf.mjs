// Frame-time check: starts a solo race on the autopilot in the installed Chrome with vsync and the frame rate limit
// off, waits for the warm-up, then measures the frame times with requestAnimationFrame for a fixed time. It also
// samples renderer.info (draw calls and triangles) once per second.
//
//   npm run preview
//   node tools/perf.mjs [--quality=high] [--size=1600x900] [--seed=PINE42] [--seconds=20] [--webgl] [--cam=chase|helmet|chest]
//                       [--url=http://127.0.0.1:4173/] [--params=traa=0,canopy=0] [--cond=dry|damp|wet]
//   --static  measures a frozen shot (track position 1210, or --at=<s>) instead of the autopilot ride: the same picture every frame.
//   node tools/perf.mjs --sweep [--seconds=8] ...   times each post step: one run with everything on, then one run per
//                       step with only that step off (?off=<step>); the cost of a step is the GPU time it saves
//                       (GPU timestamps, ?gputime=1) and the frame time. It
//                       also runs the god rays with 24 steps (?gr=24). Prints a table and one JSON line per run.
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
const cond = String(args.cond ?? 'auto');

async function run(params) {
  const extra = `&gputime=1${params ? `&${String(params).replace(/,(?=[a-z]+=)/g, '&')}` : ''}`;
  const browser = await chromium.launch({
    channel: 'chrome',
    headless: false,
    args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist', '--disable-gpu-vsync', '--disable-frame-rate-limit', `--window-size=${W},${H + 140}`],
  });
  const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
  await page.addInitScript(
    ([q, sd, c, k]) => localStorage.setItem('downhill.settings', JSON.stringify({ quality: q, seed: sd, camera: c, sound: false, music: 0, condition: k })),
    [quality, seed, cam, cond],
  );
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(`${url}?debug=1&autopilot=1&seed=${encodeURIComponent(seed)}${webgl ? '&renderer=webgl' : ''}${extra}`);
  await page.waitForFunction(() => window.__downhill && window.__downhill.state().phase === 'menu', null, { timeout: 180000 });
  if (args.static) {
    // A frozen shot (the simulation stops, the picture stays the same): no scene noise between runs.
    await page.evaluate(([c, at]) => window.__downhill.shot(at, c, 11), [cam, Number(args.at ?? 1210)]);
    await page.waitForTimeout(4000);
  } else {
    await page.evaluate(() => window.__downhill.solo());
    // Warm-up: countdown, shader compilation, first LOD sorts.
    await page.waitForTimeout(8000);
  }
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
          info.push(window.__downhill.state().render);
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
  const med = t[Math.floor(t.length / 2)];
  const pct = (p) => t[Math.min(t.length - 1, Math.floor(t.length * p))];
  const last = result.info.slice(2);
  const avgOf = (k) => (last.length ? last.reduce((a, b) => a + (b[k] ?? 0), 0) / last.length : 0);
  const dc = result.info.reduce((a, b) => a + b.drawCalls, 0) / result.info.length;
  const tri = result.info.reduce((a, b) => a + b.triangles, 0) / result.info.length;
  return {
    quality,
    params: params ?? '',
    backend: result.backend,
    camera: result.camera,
    size: `${W}x${H}`,
    frames: t.length,
    fps: Math.round(1000 / avg),
    fpsMedian: Math.round(1000 / med),
    msAvg: +avg.toFixed(2),
    msMedian: +med.toFixed(2),
    msP95: +pct(0.95).toFixed(2),
    msP99: +pct(0.99).toFixed(2),
    cpuRenderMs: +avgOf('cpuMs').toFixed(2),
    gpuMs: +avgOf('gpuMs').toFixed(2),
    drawCalls: Math.round(dc),
    trianglesM: +(tri / 1e6).toFixed(2),
    errors,
  };
}

if (args.sweep) {
  const steps = ['', 'off=traa', 'off=godrays', 'gr=24', 'off=ao', 'off=motionblur', 'off=bloom', 'off=exposure', 'off=grade', 'off=curve', 'off=ca', 'off=sharpen', 'off=grain', 'off=camera'];
  const rows = [];
  for (const s of steps) {
    const r = await run(s);
    rows.push(r);
    console.log(JSON.stringify(r));
  }
  const base = rows[0];
  console.log(`\nquality ${quality}, ${W}x${H}, camera ${cam}: base ${base.msMedian} ms median (${base.fpsMedian} fps)`);
  console.log('step                 gpu ms   saves   cpu render ms   frame median ms   fps');
  for (const r of rows) console.log(`${(r.params || 'all on').padEnd(20)} ${r.gpuMs.toFixed(2).padStart(6)} ${(base.gpuMs - r.gpuMs).toFixed(2).padStart(7)} ${r.cpuRenderMs.toFixed(2).padStart(14)} ${String(r.msMedian).padStart(17)} ${String(r.fpsMedian).padStart(5)}`);
} else {
  console.log(JSON.stringify(await run(args.params)));
}
