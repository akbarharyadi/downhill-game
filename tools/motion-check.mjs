// Browser check of the motion features (ragdoll crashes, suspension, replays, photo mode). It drives the installed
// Chrome through playwright-core and the debug hooks of the game (?debug=1) and writes screenshots.
//
//   npm run build && npx vite preview --host 127.0.0.1 --port 4317
//   node tools/motion-check.mjs --url=http://127.0.0.1:4317/ --out=shots/motion [--webgl] [--headless] [--quality=high]
//        [--only=crash,suspension,replay,photo] [--size=1280x720]
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright-core';

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const [k, ...rest] = a.replace(/^--/, '').split('=');
    return [k, rest.length ? rest.join('=') : true];
  }),
);
const url = args.url ?? 'http://127.0.0.1:4173/';
const out = resolve(args.out ?? 'shots/motion');
const quality = args.quality ?? 'high';
const [W, H] = String(args.size ?? '1280x720').split('x').map(Number);
const seed = String(args.seed ?? 'PINE42');
const only = new Set(String(args.only ?? 'crash,suspension,replay,photo').split(','));
mkdirSync(out, { recursive: true });

const browser = await chromium.launch({
  channel: 'chrome',
  headless: !!args.headless,
  args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist', `--window-size=${W},${H + 140}`],
});
const ctx = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 1, acceptDownloads: true });
const page = await ctx.newPage();
await page.addInitScript(
  ([q, sd]) => localStorage.setItem('downhill.settings', JSON.stringify({ quality: q, seed: sd, camera: 'chase', sound: false, music: 0, tips: false, ghosts: false })),
  [quality, seed],
);
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => {
  if (m.type() === 'error' || (m.type() === 'warning' && /shader|WGSL|GLSL|binding|limit|validation|ragdoll|replay/i.test(m.text()))) errors.push(`${m.type()}: ${m.text().slice(0, 300)}`);
});
await page.goto(`${url}?debug=1&staged=0&seed=${encodeURIComponent(seed)}${args.webgl ? '&renderer=webgl' : ''}`);
await page.waitForFunction(() => window.__downhill && window.__downhill.state().phase === 'menu', null, { timeout: 180000 });
const report = { backend: await page.evaluate(() => window.__downhill.state().backend), errors, steps: [] };
const wait = (ms) => page.waitForTimeout(ms);
const shot = async (name) => {
  const file = join(out, `${name}.png`);
  await page.screenshot({ path: file });
  return file;
};

// Put the rider on the course at `s` and let it ride on the autopilot.
async function ride(s, speed = 12) {
  await page.evaluate(([s, v]) => window.__downhill.shot(s, 'chase', v), [s, speed]);
  await page.evaluate(() => window.__downhill.shotEnd());
}

if (only.has('crash')) {
  const plan = await page.evaluate(() => window.__downhill.shotPlan(6));
  const kinds = ['otb', 'washout', 'casing', 'tree'];
  for (let i = 0; i < kinds.length; i++) {
    const kind = kinds[i];
    await ride(plan[i + 1], 13);
    await wait(900);
    await page.evaluate(() => window.__downhill.sideCamera({ right: 4.5, up: 1.6, ahead: 2 }));
    const ok = await page.evaluate((k) => window.__downhill.crashAs(k), kind);
    const frames = [];
    for (const ms of [250, 600]) {
      await wait(ms === 250 ? 250 : ms - 250);
      frames.push(await page.evaluate(() => window.__downhill.motion()));
      await shot(`crash-${kind}-${ms}`);
    }
    // The get-up: one shot early in it and one late.
    for (const g of [0.25, 0.7]) {
      await page.waitForFunction((g) => (window.__downhill.motion()?.getup ?? 1) >= g || !window.__downhill.motion()?.crashing, g, { timeout: 4000 }).catch(() => {});
      frames.push(await page.evaluate(() => window.__downhill.motion()));
      await shot(`crash-${kind}-getup${Math.round(g * 100)}`);
    }
    await wait(1500);
    const after = await page.evaluate(() => window.__downhill.motion());
    await page.evaluate(() => window.__downhill.sideCamera(null));
    report.steps.push({ step: `crash ${kind}`, knocked: ok, frames, after });
    console.log(`crash ${kind}: knocked ${ok}, frames ${JSON.stringify(frames)}, after ${JSON.stringify(after)}`);
  }
}

if (only.has('suspension')) {
  // A rock garden from the side: the fork and the rear travel move, the tyres squash, the chain runs.
  const gardens = await page.evaluate(() => window.__downhill.rockGardens());
  const g = gardens[0] ?? [600, 640];
  await ride(g[0] - 4, 9);
  await page.evaluate(() => window.__downhill.sideCamera({ right: 2.6, up: 0.9, ahead: 0.2 }));
  const samples = [];
  for (let i = 0; i < 24; i++) {
    await wait(60);
    const m = await page.evaluate(() => window.__downhill.motion());
    if (m?.bike) samples.push(m.bike);
    if (i === 8 || i === 16) await shot(`suspension-${i}`);
  }
  const nan = await page.evaluate(() => {
    const out = [];
    window.__downhill.debugObjects().scene.traverse((o) => {
      const a = o.geometry?.attributes?.position;
      if (!a) return;
      for (let i = 0; i < Math.min(a.count, 4000) * a.itemSize; i++) {
        const v = a.array ? a.array[i] : a.getX(i);
        if (Number.isNaN(v)) {
          out.push(`${o.name || o.type}<${o.parent?.name}<${o.parent?.parent?.name}`);
          break;
        }
      }
    });
    return out.slice(0, 10);
  });
  if (nan.length) console.log('  NaN positions in: ' + nan.join(', '));
  const range = (k) => (samples.length ? Math.max(...samples.map((s) => s[k])) - Math.min(...samples.map((s) => s[k])) : 0);
  if (args.verbose) for (const s of samples.slice(0, 24)) console.log('  ' + JSON.stringify(s));
  const rep = { step: 'suspension', samples: samples.length, travelF: range('travelF'), travelR: range('travelR'), squashF: range('squashF'), crank: range('crank') };
  report.steps.push(rep);
  console.log(`suspension: ${JSON.stringify(rep)}`);
  await page.evaluate(() => window.__downhill.sideCamera(null));
}

writeFileSync(join(out, 'report.json'), JSON.stringify(report, null, 2));
console.log(`errors: ${errors.length}`);
for (const e of errors.slice(0, 10)) console.log('  ' + e);
await browser.close();
