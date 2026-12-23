// Browser check of the motion features (ragdoll crashes, suspension, replays, photo mode). It drives the installed
// Chrome through playwright-core and the debug hooks of the game (?debug=1) and writes screenshots.
//
//   npm run build && npx vite preview --host 127.0.0.1 --port 4317
//   node tools/motion-check.mjs --url=http://127.0.0.1:4317/ --out=shots/motion [--webgl] [--headless] [--quality=high]
//        [--only=crash,suspension,detail,replay,photo] [--size=1280x720] [--mobile]
// --mobile: a phone in landscape (touch, the Mobile quality preset, ?mobile=1).
// --clean: no HUD in the crash and detail shots, and a closer side camera (for the docs).
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, devices } from 'playwright-core';

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const [k, ...rest] = a.replace(/^--/, '').split('=');
    return [k, rest.length ? rest.join('=') : true];
  }),
);
const url = args.url ?? 'http://127.0.0.1:4173/';
const out = resolve(args.out ?? 'shots/motion');
const mobile = !!args.mobile;
const quality = args.quality ?? (mobile ? 'mobile' : 'high');
const [W, H] = String(args.size ?? '1280x720').split('x').map(Number);
const seed = String(args.seed ?? 'PINE42');
const only = new Set(String(args.only ?? 'crash,suspension,detail,replay,photo').split(','));
mkdirSync(out, { recursive: true });

const browser = await chromium.launch({
  channel: 'chrome',
  headless: !!args.headless,
  args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist', `--window-size=${W},${H + 140}`],
});
const ctx = mobile
  ? await browser.newContext({ ...devices['Pixel 7'], viewport: { width: 915, height: 412 }, screen: { width: 915, height: 412 }, acceptDownloads: true })
  : await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 1, acceptDownloads: true });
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
await page.goto(`${url}?debug=1&staged=0&seed=${encodeURIComponent(seed)}${args.webgl ? '&renderer=webgl' : ''}${mobile ? '&mobile=1&assets=lite' : ''}`);
// Fail at once when the game shows the "could not load" box (a missing file), instead of waiting for the timeout.
const ready = page.waitForFunction(() => window.__downhill && window.__downhill.state().phase === 'menu', null, { timeout: 180000 });
const failed = page
  .waitForFunction(() => {
    const el = document.getElementById('load-failed');
    return !!el && !el.classList.contains('hidden');
  }, null, { timeout: 180000, polling: 250 })
  .then(async () => {
    throw new Error(`the game could not load its files: ${await page.evaluate(() => document.getElementById('load-failed-list')?.textContent ?? '')}`);
  });
try {
  await Promise.race([ready, failed]);
} catch (e) {
  console.error(String(e.message ?? e));
  await browser.close();
  process.exit(2);
}
failed.catch(() => {});
const report = { backend: await page.evaluate(() => window.__downhill.state().backend), quality: await page.evaluate(() => window.__downhill.state().render.quality), errors, steps: [] };
console.log(`backend ${report.backend}, quality ${report.quality}`);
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
    await page.evaluate((c) => {
      window.__downhill.sideCamera(c ? { right: 3.6, up: 1.25, ahead: 1.6 } : { right: 4.5, up: 1.6, ahead: 2 });
      document.body.classList.toggle('debug-shot', c);
    }, !!args.clean);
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
    await page.evaluate(() => {
      window.__downhill.sideCamera(null);
      document.body.classList.remove('debug-shot');
    });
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

if (only.has('detail')) {
  // Close-up trail detail: the baked stones of a rock garden, the roots and the needle mats at the edge (low camera).
  const gardens = await page.evaluate(() => window.__downhill.rockGardens());
  const g = gardens[1] ?? gardens[0] ?? [700, 740];
  await page.evaluate(([s]) => window.__downhill.shot(s, 'chase', 0.1), [g[0] + 30]);
  for (const [i, cam] of [
    [0, { s: g[0] + 2, d: 1.2, h: 0.55, ls: g[0] + 6, ld: -0.3, lh: 0 }],
    [1, { s: g[0] - 12, d: -1.4, h: 0.7, ls: g[0] - 8, ld: 0.6, lh: 0 }],
  ]) {
    await page.evaluate((c) => window.__downhill.camera(c), cam);
    await wait(900);
    await shot(`detail-${i}`);
  }
  await page.evaluate(() => window.__downhill.camera(null));
  const w = await page.evaluate(() => window.__downhill.state().world);
  report.steps.push({ step: 'detail', world: w });
  console.log(`detail: stones ${w?.stones} roots ${w?.roots} decals ${w?.decals} props ${w?.props}`);
  await page.evaluate(() => window.__downhill.shotEnd());
}

if (only.has('replay') || only.has('photo')) {
  // A short run to the finish with a crash in it, then the replay with the broadcast cameras and the photo mode.
  const st0 = await page.evaluate(() => window.__downhill.state());
  const finishS = st0.jumps.finishS;
  await ride(finishS - 380, 14);
  await page.evaluate(() => window.__downhill.speed(2));
  await wait(2500);
  await page.evaluate(() => window.__downhill.crashAs('washout'));
  const crashAt = await page.evaluate(() => window.__downhill.raceState().raceTime);
  await page.waitForFunction(() => window.__downhill.state().phase === 'results', null, { timeout: 180000 });
  await page.evaluate(() => window.__downhill.speed(1));
  await wait(800);
  const rec = await page.evaluate(() => window.__downhill.replay());
  console.log(`replay recorded: ${JSON.stringify(rec)}`);
  const opened = await page.evaluate(() => window.__downhill.replayOpen(false));
  const steps = [];
  const look = async (name, cmd, ms = 900) => {
    const d = await page.evaluate((c) => window.__downhill.replayDo(c), cmd);
    await wait(ms);
    const d2 = await page.evaluate(() => window.__downhill.replay().player);
    steps.push({ name, ...d2 });
    await shot(`replay-${name}`);
    console.log(`  replay ${name}: t ${d2?.t?.toFixed(2)} camera ${d2?.camera} view ${d2?.view} cuts ${d2?.cuts} fov ${d2?.fov} distance ${d2?.distance}`);
    return d;
  };
  if (opened) {
    const dur = (await page.evaluate(() => window.__downhill.replay().player)).duration;
    // The recording starts at GO (race time ~0); the crash is at the same race time in the replay.
    await look('tv-crash', { camera: 'tv', seek: Math.max(0, crashAt - 0.2), speed: 1, pause: false }, 700);
    await look('tv-crash-slowmo', { speed: 0.25 }, 1200);
    await look('tv-later', { seek: Math.min(dur - 2, crashAt + 6), speed: 1 }, 1500);
    await look('tv-cut', {}, 2500);
    await look('chase', { camera: 'chase' }, 900);
    await look('helmet', { camera: 'helmet' }, 900);
    await look('free', { camera: 'free', pause: true }, 600);
    if (only.has('photo')) {
      await page.evaluate(() => window.__downhill.replayDo({ camera: 'chase', seek: Math.max(0, window.__downhill.replay().player.t - 1), pause: false }));
      await wait(600);
      await page.evaluate(() => window.__downhill.replayDo({ photo: true }));
      await page.check('#replay-ui [data-k="dof"]');
      await page.fill('#replay-ui [data-k="ap"]', '40');
      await page.dispatchEvent('#replay-ui [data-k="ap"]', 'input');
      await page.fill('#replay-ui [data-k="ev"]', '5');
      await page.dispatchEvent('#replay-ui [data-k="ev"]', 'input');
      await wait(700);
      await shot('photo-panel');
      const dl = page.waitForEvent('download', { timeout: 15000 });
      await page.click('#replay-ui .rp-save');
      const file = join(out, 'photo-saved.png');
      let saved = 0;
      try {
        const d = await dl;
        await d.saveAs(file);
        const { readFileSync } = await import('node:fs');
        const b = readFileSync(file);
        saved = b.length > 1000 && b[0] === 0x89 && b[1] === 0x50 ? b.length : -b.length;
      } catch (e) {
        console.log('  photo save failed: ' + e);
      }
      console.log(`  photo saved: ${saved} bytes`);
      steps.push({ name: 'photo-save', bytes: saved });
      await page.evaluate(() => window.__downhill.replayDo({ photo: false }));
    }
    await page.evaluate(() => window.__downhill.replayDo({ exit: true }));
    await wait(400);
  }
  const back = await page.evaluate(() => ({ phase: window.__downhill.state().phase, replay: window.__downhill.replay() }));
  report.steps.push({ step: 'replay', crashAt, recorded: rec, opened, steps, back });
  console.log(`replay: opened ${opened}, back to ${back.phase}`);
}

writeFileSync(join(out, 'report.json'), JSON.stringify(report, null, 2));
console.log(`errors: ${errors.length}`);
for (const e of errors.slice(0, 10)) console.log('  ' + e);
await browser.close();
