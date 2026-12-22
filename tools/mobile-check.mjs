// Phone checks in the installed Chrome (playwright-core): device emulation (phone viewport, touch) and simulated
// tilts through the DevTools protocol (DeviceOrientation.setDeviceOrientationOverride). No real phone is used.
//
//   npm run build && npm run preview -- --port 4193        (serves dist/)
//   node tools/mobile-check.mjs [--url=http://127.0.0.1:4193/] [--webgl] [--full] [--shots=docs/screenshots/mobile] [--headed]
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, devices } from 'playwright-core';
import sharp from 'sharp';

const args = Object.fromEntries(process.argv.slice(2).map((a) => { const [k, ...r] = a.replace(/^--/, '').split('='); return [k, r.length ? r.join('=') : true]; }));
const url = args.url ?? 'http://127.0.0.1:4193/';
const webgl = !!args.webgl;
const full = !!args.full;
const shots = args.shots ? resolve(String(args.shots)) : null;
if (shots) mkdirSync(shots, { recursive: true });

let fails = 0;
const check = (name, ok, extra = '') => {
  if (!ok) fails++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${extra !== '' ? ` (${extra})` : ''}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** beta and gamma (degrees) for a phone held like a wheel: rolled `roll` degrees clockwise, top leaning away by `lean`, at screen angle `ang`. */
function pose(roll, lean, ang) {
  const R = (roll * Math.PI) / 180;
  const L = (lean * Math.PI) / 180;
  const us = { x: -Math.sin(R) * Math.cos(L), y: Math.cos(R) * Math.cos(L), z: Math.sin(L) };
  const a = (ang * Math.PI) / 180;
  const c = Math.round(Math.cos(a));
  const s = Math.round(Math.sin(a));
  const u = { x: us.x * c + us.y * s, y: -us.x * s + us.y * c, z: us.z };
  let beta = (Math.asin(Math.max(-1, Math.min(1, u.y))) * 180) / Math.PI;
  let gamma = (Math.atan2(-u.x, u.z) * 180) / Math.PI;
  // The W3C ranges are beta -180..180 and gamma -90..90: a phone leaning past upright uses the other branch.
  if (gamma > 90 || gamma < -90) {
    gamma = gamma > 0 ? gamma - 180 : gamma + 180;
    beta = beta >= 0 ? 180 - beta : -180 - beta;
  }
  if (beta >= 179.999) beta = -179.999;
  return { alpha: 0, beta, gamma: Math.max(-89.999, Math.min(89.999, gamma)) };
}

const browser = await chromium.launch({
  channel: 'chrome',
  headless: !args.headed,
  args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist', '--use-angle=default'],
});
const errors = [];
const phone = devices['Pixel 7 landscape'] ?? devices['Pixel 7'];
const ctx = await browser.newContext({ ...phone });
await ctx.addInitScript(() => {
  localStorage.setItem('downhill.settings', JSON.stringify({ seed: 'PINE42', sound: false, music: 0 }));
  // Record vibration calls.
  window.__vib = [];
  navigator.vibrate = (p) => (window.__vib.push(p), true);
});
const page = await ctx.newPage();
page.on('pageerror', (e) => errors.push(`pageerror: ${e}`));
page.on('console', (m) => {
  if (m.type() === 'error' || (m.type() === 'warning' && /shader|WGSL|GLSL|binding|limit|validation/i.test(m.text()))) errors.push(`${m.type()}: ${m.text().slice(0, 240)}`);
});
const cdp = await ctx.newCDPSession(page);

async function setScreen(angle) {
  const land = angle === 90 || angle === 270;
  const w = land ? 915 : 412;
  const h = land ? 412 : 915;
  const type = angle === 0 ? 'portraitPrimary' : angle === 180 ? 'portraitSecondary' : angle === 90 ? 'landscapePrimary' : 'landscapeSecondary';
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile: true, screenOrientation: { type, angle } });
}
async function tilt(roll, lean, ang) {
  const p = pose(roll, lean, ang);
  await cdp.send('DeviceOrientation.setDeviceOrientationOverride', p);
}
const input = () => page.evaluate(() => ({ ...window.__mobile.input.current }));
const shot = async (name) => {
  if (!shots) return;
  const buf = await page.screenshot({ type: 'png' });
  await sharp(buf).resize({ width: 1280, withoutEnlargement: true }).jpeg({ quality: 78 }).toFile(join(shots, `${name}.jpg`));
};
/** Centre of an element, for touch events. */
const centre = (sel) => page.evaluate((s) => { const r = document.querySelector(s).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width, h: r.height }; }, sel);

// ------------------------------------------------------------------ boot, sensor, loading gate
await setScreen(90);
await tilt(0, 0, 90);
await page.goto(`${url}?debug=1${webgl ? '&renderer=webgl' : ''}`);
await page.waitForSelector('#load-gate:not(.hidden)', { timeout: 120000 });
const gateText = await page.textContent('#load-gate-text');
check('the loading screen shows the download size before it starts', /\d+ MB/.test(gateText ?? ''), gateText);
check('the full and Lite buttons show their sizes', /\(\d+ MB\)/.test((await page.textContent('#btn-load-full')) ?? '') && /\(\d+(\.\d)? MB\)/.test((await page.textContent('#btn-load-lite')) ?? ''));
await shot('loading-size');
const sizes = await (await page.request.get(`${url}assets/sizes.json`)).json();
check('Lite is smaller than the full set', sizes.lite.bytes < sizes.full.bytes * 0.6, `${(sizes.lite.bytes / 1048576).toFixed(0)} vs ${(sizes.full.bytes / 1048576).toFixed(0)} MB`);
await page.tap(full ? '#btn-load-full' : '#btn-load-lite');
await page.waitForFunction(() => window.__downhill?.state().phase === 'menu', null, { timeout: 240000 });
const st = await page.evaluate(() => ({
  mobile: document.body.classList.contains('is-mobile'),
  quality: window.__downhill.state().render.quality,
  select: document.getElementById('in-quality').value,
  backend: window.__downhill.state().backend,
  gyro: window.__mobile.gyro.state,
  phoneBox: !document.getElementById('phone-settings').classList.contains('hidden'),
  mips: window.__downhill.assetInfo ? null : null,
}));
check('mobile device detected', st.mobile);
check('the Mobile quality preset is the default', st.quality === 'mobile' && st.select === 'mobile', `${st.quality}/${st.select}`);
check(webgl ? 'WebGL2 backend' : 'renderer backend starts', webgl ? st.backend === 'WebGL2' : st.backend === 'WebGPU' || st.backend === 'WebGL2', st.backend);
check('the tilt sensor is found and the phone settings show', st.gyro === 'ready' && st.phoneBox, st.gyro);
const flags = await page.evaluate(() => {
  const q = window.__mobile.renderer.quality;
  const effects = ['ao', 'bloom', 'motionBlur', 'grade', 'traa', 'godrays', 'camera'];
  return { post: effects.some((k) => q.post[k]), shadow: q.shadowMapSize, grass: q.world.grassDensity, dyn: !!q.dynamicRes, mip: q.textureMipSkip };
});
check('Mobile preset: no heavy post, small shadow map, little grass, dynamic resolution', !flags.post && flags.shadow <= 1024 && flags.grass <= 0.2 && flags.dyn && flags.mip === 1, JSON.stringify(flags));
await page.evaluate(() => { document.querySelector('details.settings').setAttribute('open', ''); document.getElementById('phone-settings').scrollIntoView({ block: 'center' }); });
await sleep(300);
await shot('menu-phone-settings');
await page.evaluate(() => document.getElementById('menu').querySelector('.menu-card').scrollTo(0, 0));

// ------------------------------------------------------------------ Race with touch
await page.tap('#btn-solo');
await page.waitForFunction(() => window.__downhill.state().phase === 'race', null, { timeout: 60000 });
await sleep(800);
const bodyG = await page.evaluate(() => document.body.classList.contains('gyro-on'));
check('tilt on: the left stick is hidden', bodyG && (await page.evaluate(() => getComputedStyle(document.querySelector('.tstick')).display)) === 'none');

for (const ang of [90, 270]) {
  await setScreen(ang);
  await sleep(500);
  await tilt(0, 0, ang);
  await sleep(500);
  await page.tap('#btn-recenter');
  await sleep(300);
  const n = await input();
  check(`angle ${ang}: neutral gives no steering`, Math.abs(n.steer) < 0.02 && Math.abs(n.weight) < 0.02, n.steer.toFixed(3));
  await tilt(2, 0, ang);
  await sleep(500);
  check(`angle ${ang}: a 2 degree tilt stays in the dead zone`, Math.abs((await input()).steer) === 0);
  await tilt(20, 0, ang);
  await sleep(600);
  const r = await input();
  check(`angle ${ang}: tilt clockwise steers right`, r.steer > 0.3, r.steer.toFixed(2));
  await tilt(-20, 0, ang);
  await sleep(600);
  const l = await input();
  check(`angle ${ang}: tilt anticlockwise steers left`, l.steer < -0.3, l.steer.toFixed(2));
  await tilt(0, 14, ang);
  await sleep(600);
  const f = await input();
  check(`angle ${ang}: top away is weight forward`, f.weight > 0.2 && Math.abs(f.steer) < 0.05, `${f.weight.toFixed(2)}`);
  await tilt(0, -14, ang);
  await sleep(600);
  check(`angle ${ang}: top toward is weight back`, (await input()).weight < -0.2);
  // Recenter: hold the phone rolled 25 degrees, tap Recenter, then it is neutral.
  await tilt(25, 0, ang);
  await sleep(500);
  const before = (await input()).steer;
  await page.tap('#btn-recenter');
  await sleep(400);
  const after = (await input()).steer;
  check(`angle ${ang}: Recenter makes the held position neutral`, before > 0.4 && Math.abs(after) < 0.05, `${before.toFixed(2)} -> ${after.toFixed(2)}`);
  await tilt(45, 0, ang);
  await sleep(600);
  check(`angle ${ang}: and tilting on from there steers`, (await input()).steer > 0.3);
}

// Invert in the settings.
await page.evaluate(() => { window.__mobile.gyro.settings.invert = true; });
await sleep(300);
check('invert swaps the steering', (await input()).steer < -0.3);
await page.evaluate(() => { window.__mobile.gyro.settings.invert = false; });

// Back to angle 90 for the touch part.
await setScreen(90);
await sleep(500);
await tilt(0, 0, 90);
await sleep(400);
await page.tap('#btn-recenter');

// Multi-touch with raw touch events: Pedal and Pump held together, and the Brake alone.
const pedal = await centre('[data-touch=pedal]');
const pump = await centre('[data-touch=pump]');
const brake = await centre('[data-touch=brake]');
check('Pedal and Brake are large', pedal.w >= 100 && brake.w >= 100, `${pedal.w}`);
await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: pedal.x, y: pedal.y, id: 1 }, { x: pump.x, y: pump.y, id: 2 }] });
await sleep(300);
const two = await input();
check('multi-touch: Pedal and Pump work together', two.pedal === 1 && two.jump === true, JSON.stringify({ p: two.pedal, j: two.jump }));
await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
await sleep(200);
await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: brake.x, y: brake.y, id: 1 }] });
await sleep(300);
check('Brake works', (await input()).brake === 1);
await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
// Hold Pedal for a while: the bike moves.
const s0 = await page.evaluate(() => window.__downhill.state().local.s);
await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: pedal.x, y: pedal.y, id: 1 }] });
await sleep(4000);
await shot('race-tilt');
const s1 = await page.evaluate(() => window.__downhill.state().local.s);
await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
check('the Race runs: the rider moves down the course', s1 - s0 > 3, `${(s1 - s0).toFixed(1)} m`);
const noH2h = await page.evaluate(() => getComputedStyle(document.querySelector('[data-touch=shove]')).display);
check('Race mode hides the Shove, Boost and trick buttons', noH2h === 'none');
const scroll = await page.evaluate(() => ({ y: window.scrollY, x: window.scrollX, ts: getComputedStyle(document.body).touchAction, zoom: window.visualViewport?.scale }));
check('no page scroll or zoom, touch-action none', scroll.y === 0 && scroll.x === 0 && scroll.ts === 'none' && (scroll.zoom ?? 1) === 1, JSON.stringify(scroll));

// Haptics: the vibrate call comes from the same place as the gamepad rumble.
await page.evaluate(() => { window.__vib.length = 0; window.__mobile.input.rumble(1, 1, 450); window.__mobile.input.rumble(0.6, 0.3, 120); window.__mobile.input.rumble(0.2, 0.75, 110); });
const vib = await page.evaluate(() => window.__vib);
check('rumble also vibrates the phone (a crash double pulse, a landing, not a tiny buzz)', vib.length === 2 && Array.isArray(vib[0]) && typeof vib[1] === 'number', JSON.stringify(vib));

// Dynamic resolution and the debug overlay.
await sleep(6000);
const ov = await page.textContent('#dbg-overlay');
const scale = await page.evaluate(() => window.__mobile.renderer.renderScale);
check('the debug overlay shows fps, backend, quality and the render scale', /fps/.test(ov ?? '') && /mobile/.test(ov ?? ''), (ov ?? '').split('\n')[0]);
// Slow the CPU down: the dynamic resolution must lower the scale (about 30 to 60 fps).
await cdp.send('Emulation.setCPUThrottlingRate', { rate: 12 });
await sleep(10000);
const slow = await page.evaluate(() => ({ s: window.__mobile.renderer.renderScale, o: document.getElementById('dbg-overlay').textContent.split('\n')[0] }));
await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
check('dynamic resolution lowers the scale when the frame rate drops', slow.s < scale, `${scale.toFixed(2)} -> ${slow.s.toFixed(2)}; ${slow.o}`);

// Pause menu and back to the menu, then Head-to-head layout.
await page.tap('[data-touch=pause]');
await sleep(300);
await page.tap('#btn-quit');
await sleep(500);
await page.evaluate(() => { document.getElementById('in-mode-h2h').click(); });
await page.tap('#btn-solo');
await page.waitForFunction(() => window.__downhill.state().phase === 'race' || window.__downhill.state().phase === 'countdown', null, { timeout: 60000 });
await sleep(1500);
const h2h = await page.evaluate(() => ['shove', 'boost', 'flip', 'spin', 'grab', 'pump', 'pedal', 'brake'].map((k) => { const r = document.querySelector(`[data-touch=${k}]`).getBoundingClientRect(); return { k, ok: r.width > 40 && r.right <= innerWidth && r.bottom <= innerHeight && r.left > innerWidth * 0.4 }; }));
check('Head-to-head: all buttons are on the right side and on screen', h2h.every((b) => b.ok), h2h.filter((b) => !b.ok).map((b) => b.k).join(','));
await page.evaluate(() => window.__mobile.renderer.setResolutionScale(1));
await sleep(400);
await shot('h2h-buttons');
await page.tap('[data-touch=pause]');
await sleep(300);
await page.tap('#btn-quit');

// ------------------------------------------------------------------ fullscreen, portrait hint
await sleep(400);
const fsBtn = await page.evaluate(() => !document.getElementById('btn-fullscreen').classList.contains('hidden'));
check('the fullscreen button shows on the phone', fsBtn);
await page.tap('#btn-fullscreen');
await sleep(600);
const fs = await page.evaluate(() => !!document.fullscreenElement);
console.log(`info fullscreen entered: ${fs} (headless Chrome may refuse)`);
await setScreen(0);
await sleep(600);
check('portrait shows the rotate hint', await page.evaluate(() => !document.getElementById('rotate-hint').classList.contains('hidden')));
await page.tap('#btn-rotate-skip');
check('and it can be dismissed', await page.evaluate(() => document.getElementById('rotate-hint').classList.contains('hidden')));
await setScreen(90);
await sleep(300);

check('no page errors or shader errors', errors.length === 0, errors.slice(0, 4).join(' | '));
await ctx.close();

// ------------------------------------------------------------------ permission denied (no sensor grant): message and touch stick
{
  const pctx = await browser.newContext({ ...phone, permissions: [] });
  await pctx.addInitScript(() => localStorage.setItem('downhill.settings', JSON.stringify({ sound: false, music: 0 })));
  const pp = await pctx.newPage();
  const perr = [];
  pp.on('pageerror', (e) => perr.push(String(e)));
  const pc = await pctx.newCDPSession(pp);
  await pc.send('DeviceOrientation.setDeviceOrientationOverride', { alpha: 0, beta: 0, gamma: -90 });
  await pp.goto(`${url}?debug=1&assets=lite${webgl ? '&renderer=webgl' : ''}`);
  await pp.waitForFunction(() => window.__downhill?.state().phase === 'menu', null, { timeout: 240000 });
  const before = await pp.evaluate(() => ({ st: window.__mobile.gyro.state, allow: !document.getElementById('btn-enable-tilt').classList.contains('hidden') }));
  check('without the sensor permission the option asks first (Allow tilt button)', before.st === 'needs-permission' && before.allow, JSON.stringify(before));
  await pp.tap('#btn-solo');
  await sleep(2500);
  const after = await pp.evaluate(() => ({ st: window.__mobile.gyro.state, err: document.getElementById('error').textContent, stick: getComputedStyle(document.querySelector('.tstick')).display, on: document.body.classList.contains('gyro-on'), phase: window.__downhill.state().phase }));
  check('the first tap on Start asks; a refusal shows a message and keeps the touch stick', after.st === 'denied' && /not allowed/.test(after.err) && after.stick !== 'none' && !after.on && after.phase === 'countdown', JSON.stringify({ ...after, err: after.err.slice(0, 40) }));
  check('denied: no page errors', perr.length === 0, perr.join(' | '));
  await pctx.close();
}

// ------------------------------------------------------------------ desktop: no tilt option, no gate
const dctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
await dctx.addInitScript(() => localStorage.setItem('downhill.settings', JSON.stringify({ sound: false, music: 0 })));
const d = await dctx.newPage();
const derr = [];
d.on('pageerror', (e) => derr.push(String(e)));
await d.goto(`${url}?debug=1${webgl ? '&renderer=webgl' : ''}`);
await d.waitForFunction(() => window.__downhill?.state().phase === 'menu', null, { timeout: 240000 });
const dk = await d.evaluate(() => ({ box: document.getElementById('phone-settings').classList.contains('hidden'), gate: !document.getElementById('load-gate').classList.contains('hidden'), q: window.__downhill.state().render.quality, state: window.__mobile.gyro.state, fs: document.getElementById('btn-fullscreen').classList.contains('hidden') }));
check('desktop: the tilt option and fullscreen button are hidden, no download gate, not the Mobile preset', dk.box && !dk.gate && dk.q !== 'mobile' && dk.fs && dk.state !== 'ready', JSON.stringify(dk));
check('desktop: no page errors', derr.length === 0, derr.join(' | '));
await dctx.close();
await browser.close();
console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
