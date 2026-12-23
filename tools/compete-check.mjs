// Browser check of the Compete features: wet visuals (rain, puddles, lens drops), a full race weekend on the autopilot
// (practice, Q1, maybe Q2, the final with the hot seat), a series round, and bike setups that change the times.
// It drives the installed Chrome through playwright-core and the debug hooks of the game (?debug=1).
//
//   npm run build && npx vite preview --host 127.0.0.1 --port 4391
//   node tools/compete-check.mjs --url=http://127.0.0.1:4391/ --out=shots/compete [--webgl] [--headless] [--mobile]
//        [--only=wet,weekend,series,setup] [--quality=high] [--seed=PINE42]
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, devices } from 'playwright-core';

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const [k, ...rest] = a.replace(/^--/, '').split('=');
    return [k, rest.length ? rest.join('=') : true];
  }),
);
const url = args.url ?? 'http://127.0.0.1:4391/';
const out = resolve(args.out ?? 'shots/compete');
const mobile = !!args.mobile;
const quality = args.quality ?? (mobile ? 'mobile' : 'high');
const seed = String(args.seed ?? 'PINE42');
const only = new Set(String(args.only ?? 'wet,weekend,series,setup').split(','));
const tag = `${mobile ? 'mobile' : args.webgl ? 'webgl' : 'webgpu'}-${quality}`;
mkdirSync(out, { recursive: true });

const browser = await chromium.launch({ channel: 'chrome', headless: !!args.headless, args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist', '--window-size=1280,860'] });
const ctx = mobile
  ? await browser.newContext({ ...devices['Pixel 7'], viewport: { width: 915, height: 412 }, screen: { width: 915, height: 412 }, acceptDownloads: true })
  : await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1, acceptDownloads: true });
const page = await ctx.newPage();
await page.addInitScript(
  ([q, sd]) => {
    if (!localStorage.getItem('downhill.settings'))
      localStorage.setItem('downhill.settings', JSON.stringify({ quality: q, seed: sd, camera: 'helmet', sound: false, music: 0, tips: false, ghosts: true, name: 'Checker' }));
  },
  [quality, seed],
);
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => {
  if (m.type() === 'error' || (m.type() === 'warning' && /shader|WGSL|GLSL|binding|limit|validation|worker|field/i.test(m.text()))) errors.push(`${m.type()}: ${m.text().slice(0, 300)}`);
});
await page.goto(`${url}?debug=1&staged=0&seed=${encodeURIComponent(seed)}${args.webgl ? '&renderer=webgl' : ''}${mobile ? '&mobile=1&assets=lite' : ''}`);
await page.waitForFunction(() => window.__downhill && window.__downhill.state().phase === 'menu', null, { timeout: 180000 });
const backend = await page.evaluate(() => window.__downhill.state().backend);
console.log(`backend ${backend}, quality ${quality}`);
const report = { backend, quality, mobile };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const api = (fn, arg) => page.evaluate(([f, a]) => window.__downhill[f](a), [fn, arg]);
const shot = async (name) => {
  const file = join(out, `${tag}-${name}.png`);
  await page.screenshot({ path: file });
  console.log(`  shot ${file}`);
};

/** Ride the current run on the autopilot to the finish (fast), then wait for the results screen. */
let aLines = false;
async function rideToFinish(timeoutMs = 240000) {
  await page.waitForFunction(() => ['countdown', 'race'].includes(window.__downhill.state().phase), null, { timeout: 30000 });
  await api('autopilot', true);
  if (aLines) await api('autopilotLine', 'A');
  await api('speed', 6);
  await page.waitForFunction(() => window.__downhill.state().phase === 'results', null, { timeout: timeoutMs, polling: 500 });
  const t = await page.evaluate(() => window.__downhill.state().local?.finishTime ?? null);
  await api('speed', 1);
  return t;
}

if (only.has('wet')) {
  console.log('== wet visuals');
  await page.evaluate(() => {
    const s = JSON.parse(localStorage.getItem('downhill.settings'));
    s.condition = 'wet';
    s.camera = 'helmet';
    localStorage.setItem('downhill.settings', JSON.stringify(s));
    document.getElementById('in-cond').value = 'wet';
    document.getElementById('in-cond').dispatchEvent(new Event('change'));
  });
  await api('solo');
  await page.waitForFunction(() => window.__downhill.state().phase === 'race', null, { timeout: 30000 });
  await api('autopilot', true);
  await sleep(6000);
  const lens = await api('lens');
  report.lens = lens;
  console.log(`  lens after 6 s of rain: ${JSON.stringify(lens)}`);
  await api('lensMud', 5);
  await sleep(300);
  await shot('wet-helmet-riding');
  const plan = await api('shotPlan', 6);
  const r1 = await page.evaluate((s) => window.__downhill.shot(s, 'helmet', 12), plan[1]);
  await api('lensMud', 4);
  await sleep(200);
  await shot('wet-helmet');
  const r2 = await page.evaluate((s) => window.__downhill.shot(s, 'chase', 12), plan[3]);
  await shot('wet-chase');
  await api('shotEnd');
  report.wetShots = [r1, r2];
  await page.evaluate(() => {
    document.getElementById('in-cond').value = 'auto';
    document.getElementById('in-cond').dispatchEvent(new Event('change'));
  });
  await page.evaluate(() => document.getElementById('btn-quit').click());
}

if (only.has('setup')) {
  console.log('== setups change the times (wet, the same seed, the autopilot)');
  await page.evaluate(() => {
    document.getElementById('in-cond').value = 'wet';
    document.getElementById('in-cond').dispatchEvent(new Event('change'));
  });
  const times = {};
  for (const code of ['DMBM', 'MMBM']) {
    await api('setSetup', code);
    await api('solo');
    times[code] = await rideToFinish();
    console.log(`  ${code}: ${times[code]?.toFixed(2)} s`);
    await page.evaluate(() => document.getElementById('btn-menu').click());
    await sleep(300);
  }
  report.setupTimes = times;
  report.setupFaster = times.MMBM !== null && times.DMBM !== null && times.MMBM < times.DMBM;
  await api('setSetup', 'DMBM');
  await page.evaluate(() => {
    document.getElementById('in-cond').value = 'auto';
    document.getElementById('in-cond').dispatchEvent(new Event('change'));
  });
}

/** Play the weekend that is open to its end on the autopilot. Returns the classification. */
async function playWeekend(label) {
  await api('weekendBoardSpeed', 25);
  let practice = 0;
  for (let guard = 0; guard < 40; guard++) {
    const st = await api('weekend');
    if (st.stage === 'done') break;
    if (st.stage === 'practice') {
      if (practice < 1) {
        practice++;
        if (await api('weekendClick', 'btn-wk-ride')) {
          const t = await rideToFinish();
          console.log(`  ${label} practice run ${t?.toFixed(2)} s`);
          if (practice === 1 && label === 'weekend') await shot('weekend-results-practice');
          await page.evaluate(() => document.getElementById('btn-again').click());
          await sleep(500);
          continue;
        }
      }
      await page.waitForFunction(() => !!document.getElementById('btn-wk-next'), null, { timeout: 20000 });
      await api('weekendClick', 'btn-wk-next');
      await sleep(300);
      continue;
    }
    // A ranked session: wait for the player's turn (or the end), with the board playing.
    const ready = await page.waitForFunction(
      () => {
        // A finished weekend has the card button (and in a series "Next round", which this loop must not press).
        if (document.getElementById('btn-wk-card')) return 'done';
        const r = document.getElementById('btn-wk-ride');
        if (r && !r.disabled) return 'ride';
        if (document.getElementById('btn-wk-next')) return 'next';
        return false;
      },
      null,
      { timeout: 120000, polling: 250 },
    );
    const what = await ready.jsonValue();
    if (what === 'done') break;
    if (what === 'ride') {
      const w = await api('weekend');
      if (w.stage === 'final' && label === 'weekend') await shot('weekend-final-hotseat');
      await api('weekendClick', 'btn-wk-ride');
      const t = await rideToFinish();
      console.log(`  ${label} ${w.stage} run ${t?.toFixed(2)} s (start ${w.playerIndex + 1})`);
      if (w.stage === 'final' && label === 'weekend') await shot('weekend-results-final');
      await page.evaluate(() => document.getElementById('btn-again').click());
      await sleep(500);
    } else {
      const w = await api('weekend');
      if (label === 'weekend') await shot(`weekend-board-${w.stage}`);
      await api('weekendClick', 'btn-wk-next');
      await sleep(400);
    }
  }
  const w = await api('weekend');
  return w;
}

if (only.has('weekend')) {
  console.log('== race weekend');
  // A faster autopilot reaches the final (the field's best riders are a little faster than the default autopilot):
  // every A-line, and a fast setup for dry ground.
  await api('autopilotSkill', Number(args.skill ?? 1.05));
  await api('setSetup', 'DHBT');
  aLines = true;
  await api('weekendNew', 'weekend');
  await page.waitForFunction(() => document.getElementById('weekend').classList.contains('show'), null, { timeout: 10000 });
  await sleep(800);
  await shot('weekend-practice');
  const w = await playWeekend('weekend');
  await sleep(500);
  await shot('weekend-done');
  const me = w.results?.find((r) => r.id === 'me');
  report.weekend = { stage: w.stage, venue: w.venue, forecast: w.forecast, finalists: w.finalists, me, rows: w.results?.length };
  console.log(`  weekend ${w.stage}: ${w.venue}, you ${me?.place} with ${me?.points} points (${w.results?.length} riders)`);
  // Continue after a reload: the weekend is saved.
  await page.reload();
  await page.waitForFunction(() => window.__downhill && window.__downhill.state().phase === 'menu', null, { timeout: 180000 });
  report.weekendMenuLine = await page.evaluate(() => document.getElementById('weekend-sub').textContent);
  console.log(`  menu line after reload: ${report.weekendMenuLine}`);
}

if (only.has('series')) {
  console.log('== series: one round');
  await api('weekendNew', 'series');
  await page.waitForFunction(() => document.getElementById('weekend').classList.contains('show'), null, { timeout: 10000 });
  const s0 = await api('weekend');
  console.log(`  series ${s0.series.seedText}: ${s0.series.venues.map((v) => v.name).join(', ')}`);
  const w = await playWeekend('series');
  await api('weekendClick', 'btn-wk-next');
  await sleep(600);
  const s1 = await api('weekend');
  report.series = { venues: s1.series.venues.map((v) => v.name), round: s1.series.round, top: s1.series.standings.slice(0, 3), me: s1.series.standings.find((r) => r.id === 'me') };
  console.log(`  after round 1: round ${s1.series.round}, you ${report.series.me.place} with ${report.series.me.points} points; next ${s1.venue}`);
  await page.evaluate(() => document.getElementById('btn-wk-standings')?.click());
  await sleep(300);
  await shot('series-standings');
  void w;
}

report.errors = errors;
writeFileSync(join(out, `${tag}-report.json`), JSON.stringify(report, null, 2));
console.log(errors.length ? `errors:\n  ${errors.join('\n  ')}` : 'no errors');
await browser.close();
