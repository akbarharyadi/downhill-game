// Run: npx tsx src/render/dynres.test.ts
import { DynamicResolution, DYNRES_MOBILE } from './dynres';

let fails = 0;
function check(name: string, ok: boolean, extra = '') {
  if (!ok) fails++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${extra ? ` (${extra})` : ''}`);
}

/** Run `seconds` of frames at `fps`; returns the scales that were set. */
function run(d: DynamicResolution, fps: number, seconds: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < fps * seconds; i++) {
    const s = d.frame(1 / fps);
    if (s !== null) out.push(s);
  }
  return out;
}

{
  const d = new DynamicResolution();
  check('starts at the configured step', d.scale === DYNRES_MOBILE.steps[DYNRES_MOBILE.start]);
  const s = run(d, 20, 6);
  check('slow frames step the scale down', s.length > 0 && d.scale < DYNRES_MOBILE.steps[DYNRES_MOBILE.start], JSON.stringify(s));
  run(d, 20, 30);
  check('it stops at the lowest step', d.scale === DYNRES_MOBILE.steps[0]);
}
{
  const d = new DynamicResolution();
  check('steady 60 fps raises the scale', run(d, 60, 5).length >= 1 && d.scale > DYNRES_MOBILE.steps[DYNRES_MOBILE.start]);
  run(d, 60, 30);
  check('it stops at the highest step', d.scale === 1);
}
{
  const d = new DynamicResolution();
  const s = run(d, 45, 20);
  check('45 fps (between the limits) does not change anything', s.length === 0 && d.index === DYNRES_MOBILE.start);
}
{
  const d = new DynamicResolution();
  // Stalls are ignored.
  for (let i = 0; i < 10; i++) d.frame(1);
  check('stalls do not count', d.index === DYNRES_MOBILE.start);
}
{
  // A failed step up locks further steps up.
  const d = new DynamicResolution({ ...DYNRES_MOBILE, start: 2 });
  run(d, 60, 5); // goes up
  const up = d.index;
  run(d, 25, 2); // too slow now: goes down at once
  check('a slow run after a step up steps down', d.index < up);
  d.reset();
  const low = d.index;
  run(d, 60, 10);
  check('the lockout holds the scale for a while', d.index === low, `${d.index}`);
  run(d, 60, 30);
  check('and ends', d.index > low);
}
console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
