// Debug screenshot tool: puts the local rider at 10 seeded random track positions and captures the chase and the
// helmet camera at each one, then writes a contact sheet per camera. It drives the installed Chrome through playwright-core
// and the debug hooks of the game (?debug=1).
//
//   npm run preview                     (serves dist/ on http://127.0.0.1:4173/)
//   node tools/shots.mjs --out=shots/after [--quality=high] [--size=1600x900] [--seed=PINE42] [--count=10] [--plan=s1,s2,...]
//                        [--webgl] [--headless] [--url=http://127.0.0.1:4173/] [--cams=chase,helmet,chest] [--params=traa=0]
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright-core';
import sharp from 'sharp';

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    // Split at the first '=' only (--params=traa=0 keeps its value).
    const [k, ...rest] = a.replace(/^--/, '').split('=');
    const v = rest.length ? rest.join('=') : undefined;
    return [k, v ?? true];
  }),
);
const url = args.url ?? 'http://127.0.0.1:4173/';
const out = resolve(args.out ?? 'shots');
const quality = args.quality ?? 'high';
const [W, H] = String(args.size ?? '1600x900').split('x').map(Number);
const seed = String(args.seed ?? 'PINE42');
const count = Number(args.count ?? 10);
const speed = Number(args.speed ?? 11);
const webgl = !!args.webgl;
const cams = String(args.cams ?? 'chase,helmet,chest').split(',');
const extra = args.params ? `&${String(args.params).replace(/,/g, '&')}` : '';
mkdirSync(out, { recursive: true });

const browser = await chromium.launch({
  channel: 'chrome',
  headless: !!args.headless,
  args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist', `--window-size=${W},${H + 140}`],
});
const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
await page.addInitScript(
  ([q, sd]) => localStorage.setItem('downhill.settings', JSON.stringify({ quality: q, seed: sd, camera: 'chase', sound: false, music: 0 })),
  [quality, seed],
);
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
// Shader compile and validation problems only show in the console.
page.on('console', (m) => {
  if (m.type() === 'error' || (m.type() === 'warning' && /shader|WGSL|GLSL|binding|limit|validation/i.test(m.text()))) errors.push(`${m.type()}: ${m.text().slice(0, 300)}`);
});
await page.goto(`${url}?debug=1&seed=${encodeURIComponent(seed)}${webgl ? '&renderer=webgl' : ''}${extra}`);
await page.waitForFunction(() => window.__downhill && window.__downhill.state().phase === 'menu', null, { timeout: 180000 });
const plan = args.plan ? String(args.plan).split(',').map(Number) : await page.evaluate((n) => window.__downhill.shotPlan(n), count);
const rows = [];
for (let i = 0; i < plan.length; i++) {
  for (const cam of cams) {
    const info = await page.evaluate(([s, c, v]) => window.__downhill.shot(s, c, v), [plan[i], cam, speed]);
    const file = join(out, `${String(i + 1).padStart(2, '0')}-${cam}.png`);
    await page.screenshot({ path: file });
    rows.push({ i: i + 1, plan: plan[i], ...info, file });
    if (info?.camera !== cam) console.log(`shot ${i + 1}: asked for ${cam}, got ${info?.camera}`);
    console.log(JSON.stringify(rows[rows.length - 1]));
  }
}
await page.evaluate(() => window.__downhill.shotEnd());
await browser.close();
writeFileSync(join(out, 'shots.json'), JSON.stringify({ url, quality, size: [W, H], seed, webgl, errors, rows }, null, 2));
if (errors.length) console.log('page errors:', errors);

// Contact sheets: two columns of 800x450 tiles per camera, labelled with the shot number.
for (const cam of cams) {
  const tiles = rows.filter((r) => r.file.endsWith(`-${cam}.png`));
  const tw = 800;
  const th = 450;
  const cols = 2;
  const rr = Math.ceil(tiles.length / cols);
  const composites = [];
  for (let k = 0; k < tiles.length; k++) {
    const t = tiles[k];
    const img = await sharp(t.file).resize(tw, th).toBuffer();
    const label = Buffer.from(
      `<svg width="${tw}" height="${th}"><rect x="8" y="8" width="250" height="30" fill="black" fill-opacity="0.55"/><text x="16" y="29" font-family="Arial" font-size="18" fill="white">${t.i} ${cam} s=${t.s} ${t.kmh} km/h</text></svg>`,
    );
    const left = (k % cols) * tw;
    const top = Math.floor(k / cols) * th;
    composites.push({ input: img, left, top }, { input: label, left, top });
  }
  await sharp({ create: { width: tw * cols, height: th * rr, channels: 3, background: '#000' } })
    .composite(composites)
    .png()
    .toFile(join(out, `sheet-${cam}.png`));
}
console.log(`wrote ${rows.length} shots and 2 contact sheets to ${out}`);
