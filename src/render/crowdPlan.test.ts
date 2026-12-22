// Run: npx tsx src/render/crowdPlan.test.ts
export {};
// The crowd plan: deterministic, behind the tape, dense at the finish, and loud where the crowd is.
const { Track } = await import('../track/track');
const { raceCourse } = await import('../race/course');
const { planCrowd, crowdLevel, impostorRow, ROW_SECONDS, ACTIVE_CLIPS, BODY_ORDER } = await import('./crowdPlan');
const { venueZones, FENCE_OFFSET } = await import('./venueLayout');

let fails = 0;
function check(name: string, ok: boolean) {
  if (!ok) fails++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`);
}

for (const seed of [12345, 777, 4242, 99]) {
  const tr = new Track(seed);
  const course = raceCourse(tr);
  const make = () =>
    planCrowd({ track: tr, course, ground: (s) => tr.centreY(s), blocked: () => false });
  const a = make();
  const b = make();
  check(`seed ${seed}: same plan twice`, JSON.stringify(a.spectators) === JSON.stringify(b.spectators));
  check(`seed ${seed}: ${a.spectators.length} spectators (800 to 6000)`, a.spectators.length > 800 && a.spectators.length < 6000);
  const kinds = new Set(a.spots.map((s) => s.kind));
  check(`seed ${seed}: spots for start, splits, trap and finish`, ['start', 'split', 'trap', 'finish'].every((k) => kinds.has(k as never)));
  check(`seed ${seed}: one split spot for each split`, a.spots.filter((s) => s.kind === 'split').length === course.splits.length);
  const fin = a.spots.find((s) => s.kind === 'finish')!;
  check(`seed ${seed}: dense finish (${fin.count} spectators)`, fin.count >= 250);
  // Nobody stands on the bench or in the tape corridor (outside the half width plus the fence offset), except the finish end rows.
  let inside = 0;
  for (const s of a.spectators) {
    if (s.spot === a.spots.indexOf(fin)) continue;
    const nr = tr.nearestScan(s.x, s.z, s.s / 1.5, 40);
    if (Math.abs(nr.d) < tr.halfWidthAt(nr.s) + FENCE_OFFSET) inside++;
  }
  check(`seed ${seed}: nobody in the corridor (${inside})`, inside === 0);
  check(`seed ${seed}: all values finite`, a.spectators.every((s) => [s.x, s.y, s.z, s.yaw, s.scale, s.phase].every(Number.isFinite) && s.body >= 0 && s.body < 10));
  check(`seed ${seed}: loud at the finish, quiet far from every spot`, crowdLevel(a.spots, tr.finishS) === 1 && crowdLevel(a.spots, -500) === 0);
  const z = venueZones(tr, course);
  check(`seed ${seed}: fences at the start, each split and the run-in`, z.fences.length === 2 + course.splits.length);
}
check('atlas rows: 20 rows and 10 bodies', ROW_SECONDS.length === 20 && BODY_ORDER.length === 10 && ACTIVE_CLIPS.length === 10);
check('atlas row of body 3 active is 7 (spectator_03 Cheer_ArmsUp, 0.96 s)', impostorRow(3, true) === 7 && ROW_SECONDS[7] === 0.96 && ACTIVE_CLIPS[3] === 'Cheer_ArmsUp');
if (fails) {
  console.log(`${fails} failed`);
  process.exit(1);
}
console.log('all passed');
