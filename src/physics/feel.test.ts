// Run: npx tsx src/physics/feel.test.ts
import { FEEL, availableGrip, caseShortness, gripBudget, judgeLanding, overTheBars, pumpAccel, scrubFactor } from './feel';
import { BikeSim } from './bike';
import { RACE_SPEED } from './tuning';
import { emptyInput } from '../input/types';
import { Track } from '../track/track';

let fails = 0;
function check(name: string, ok: boolean, extra = '') {
  if (!ok) fails++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${extra ? ` (${extra})` : ''}`);
}
const near = (a: number, b: number, e = 1e-6) => Math.abs(a - b) <= e;

// ------------------------------------------------------------------ grip budget
const dry = availableGrip({ grip: 0.9, bank: 0, steer: 1, rough: false, grass: false, weight: 0 });
check('dry grip is 0.9 g', near(dry, 0.9 * 9.81, 1e-9), dry.toFixed(2));
const berm = availableGrip({ grip: 0.9, bank: 0.46, steer: 1, rough: false, grass: false, weight: 0 });
check('a berm into the turn gives more grip', berm > dry * 1.4, (berm / 9.81).toFixed(2) + ' g');
const bermWrong = availableGrip({ grip: 0.9, bank: -0.46, steer: 1, rough: false, grass: false, weight: 0 });
check('a turn against the tilt (off-camber) gives less grip', bermWrong < dry * 0.8 && bermWrong > dry * 0.6);
check('rough ground and grass give less grip', availableGrip({ grip: 0.9, bank: 0, steer: 1, rough: true, grass: false, weight: 0 }) < dry && availableGrip({ grip: 0.9, bank: 0, steer: 1, rough: false, grass: true, weight: 0 }) < dry);
check('weight forward helps in a flat turn', availableGrip({ grip: 0.9, bank: 0, steer: 1, rough: false, grass: false, weight: 1 }) > dry);
check('weight back costs front grip', availableGrip({ grip: 0.9, bank: 0, steer: 1, rough: false, grass: false, weight: -1 }) < dry);

const g0 = gripBudget({ lat: dry * 0.7, brake: dry * 0.7, avail: dry, rough: false });
check('70% turn + 70% brake = 99% budget: grips', g0.state === 'grip' && near(g0.usage, Math.hypot(0.7, 0.7), 1e-9), g0.usage.toFixed(3));
const g1 = gripBudget({ lat: dry, brake: dry * 0.4, avail: dry, rough: false });
check('full turn + 40% brake: slides (100-115%)', g1.state === 'slide' && g1.usage > 1 && g1.usage <= FEEL.washout && g1.slideLoss > 0, g1.usage.toFixed(3));
check('a slide scales turn and brake to the limit', near(g1.scale * g1.usage, 1));
const g2 = gripBudget({ lat: dry, brake: dry * 0.8, avail: dry, rough: false });
check('full turn + 80% brake: washes out (> 115%)', g2.state === 'washout', g2.usage.toFixed(3));
const g3 = gripBudget({ lat: dry * 0.1, brake: dry * 1.3, avail: dry, rough: false });
check('a straight-line skid never washes out', g3.state === 'slide', g3.usage.toFixed(3));
const g4 = gripBudget({ lat: 0, brake: dry * 0.8, avail: dry, rough: true });
const g5 = gripBudget({ lat: 0, brake: dry * 0.8, avail: dry, rough: false });
check('braking on rough ground costs more grip', g4.usage > g5.usage && g4.usage > 1 && g5.usage < 1, `${g4.usage.toFixed(2)} vs ${g5.usage.toFixed(2)}`);

// ------------------------------------------------------------------ landings
const clean = judgeLanding({ impact: 3, pitchError: 0.1, short: null, style: 0 });
check('clean landing', clean.verdict === 'clean' && clean.loss === 0 && !clean.dab);
const caseLip = judgeLanding({ impact: 4, pitchError: 0, short: 1, style: 0 });
const caseEnd = judgeLanding({ impact: 4, pitchError: 0, short: 0, style: 0 });
check('casing on the lip costs 50%', caseLip.verdict === 'cased' && near(caseLip.loss, 0.5), caseLip.loss.toFixed(2));
check('casing at the end of the deck costs 30%', caseEnd.verdict === 'cased' && near(caseEnd.loss, 0.3), caseEnd.loss.toFixed(2));
check('a hard case short on the deck crashes', judgeLanding({ impact: 10, pitchError: 0, short: 0.9, style: 0 }).verdict === 'crash');
const flat = judgeLanding({ impact: 7.5, pitchError: 0, short: null, style: 0 });
check('overshoot to flat costs speed', flat.verdict === 'flat' && flat.loss > 0.05 && !flat.dab, flat.loss.toFixed(2));
check('a harder flat landing dabs', judgeLanding({ impact: 9, pitchError: 0, short: null, style: 0 }).dab);
check('a very hard flat landing crashes', judgeLanding({ impact: 12.5, pitchError: 0, short: null, style: 0 }).verdict === 'crash');
const nose = judgeLanding({ impact: 3, pitchError: -0.6, short: null, style: 0 });
check('nose-heavy by 0.6 rad staggers (dab)', nose.verdict === 'stagger' && nose.dab && nose.reason.startsWith('Nose'), nose.reason);
const rear = judgeLanding({ impact: 3, pitchError: 0.6, short: null, style: 0 });
check('rear-heavy by 0.6 rad staggers', rear.verdict === 'stagger' && rear.reason.startsWith('Rear'));
check('pitch error 0.45 rad is still clean', judgeLanding({ impact: 3, pitchError: 0.45, short: null, style: 0 }).verdict === 'clean');
check('pitch error 0.9 rad crashes', judgeLanding({ impact: 3, pitchError: -0.9, short: null, style: 0 }).verdict === 'crash');
check('a whip left on at the landing staggers', judgeLanding({ impact: 3, pitchError: 0, short: null, style: 0.6 }).verdict === 'stagger');

const tr = new Track(12345, 'dry');
const tt = tr.tabletops[0];
const lip = tt.s0 + tt.up;
check('casing: landing on the table top after its take-off', caseShortness(tr, lip, lip + 1) !== null && caseShortness(tr, lip, lip + 1)! > 0.8);
check('casing: landing on the down side is not a case', caseShortness(tr, lip, lip + tt.top + 4) === null);
check('casing: a landing there after another take-off is not a case', caseShortness(tr, lip - 60, lip + 1) === null);

// ------------------------------------------------------------------ pump, scrub, over the bars
check('pump on a back side gains', pumpAccel(-0.12, true) > 0.5, pumpAccel(-0.12, true).toFixed(2));
check('pump on a face loses', pumpAccel(0.12, true) < -0.5);
check('no pump without Space', pumpAccel(-0.12, false) === 0);
const sk = scrubFactor(1, true, true);
check('scrub lowers take-off vertical speed by 40-60%', sk >= 0.4 && sk <= 0.6, String(sk));
check('no scrub without steer, Space or a lip', scrubFactor(0, true, true) === 1 && scrubFactor(1, false, true) === 1 && scrubFactor(1, true, false) === 1);
check('hard front brake, steep, weight forward: over the bars', overTheBars({ brake: 1, groundPitch: -0.4, weight: 1, speed: 10 }));
check('the same with weight back: no', !overTheBars({ brake: 1, groundPitch: -0.4, weight: -1, speed: 10 }));
check('the same on a gentle slope: no', !overTheBars({ brake: 1, groundPitch: -0.15, weight: 1, speed: 10 }));
check('light brake: no', !overTheBars({ brake: 0.5, groundPitch: -0.4, weight: 1, speed: 10 }));

// ------------------------------------------------------------------ BikeSim scenarios (Race)
function straightAt(min: number): number {
  for (let s = min; s < tr.finishS - 100; s += 4) {
    let ok = true;
    for (let a = 0; a < 40; a += 4) if (Math.abs(tr.curvatureAt(s + a)) > 0.004 || tr.onJumpFace(s + a) || Math.abs(tr.bankAt(s + a)) > 0.05) ok = false;
    if (ok) return s;
  }
  return min;
}
const s0 = straightAt(300);
{
  const sim = new BikeSim(tr, 'race');
  sim.placeAt(s0, tr.lineAt(s0), 16);
  const inp = emptyInput();
  inp.steer = 1;
  inp.brake = 1;
  let crash = '';
  for (let i = 0; i < 120 && !crash; i++) {
    sim.step(inp, 1 / 120, false);
    for (const e of sim.events) if (e.type === 'crash') crash = e.reason;
    sim.events.length = 0;
  }
  check('Race: full steer and full brake at 58 km/h washes out', crash === 'Washed out', crash || 'no crash');
}
{
  const sim = new BikeSim(tr, 'race');
  sim.placeAt(s0, tr.lineAt(s0), 16);
  const inp = emptyInput();
  inp.steer = 1;
  inp.brake = 0.2;
  let crash = '';
  let slid = 0;
  const v0 = sim.speed;
  for (let i = 0; i < 60; i++) {
    sim.step(inp, 1 / 120, false);
    slid = Math.max(slid, sim.slide);
    for (const e of sim.events) if (e.type === 'crash') crash = e.reason;
    sim.events.length = 0;
  }
  check('Race: full steer and a light brake slides but stays up', !crash && slid > 0 && sim.speed < v0, `slide ${slid.toFixed(3)}, ${crash}`);
}
{
  // A remount happens where the crash was, not at a checkpoint; the clock keeps running (no penalty).
  const sim = new BikeSim(tr, 'race');
  sim.placeAt(s0, tr.lineAt(s0), 16);
  sim.lastCheckpoint = tr.checkpoints.filter((c) => c < s0).length - 1;
  sim.knockDown('test');
  const crashS = sim.s;
  let t = 0;
  let back: { s: number; t: number; penalty: number } | null = null;
  while (t < 4 && !back) {
    sim.step(emptyInput(), 1 / 120, false);
    t += 1 / 120;
    for (const e of sim.events) if (e.type === 'respawn') back = { s: sim.s, t, penalty: e.penalty };
    sim.events.length = 0;
  }
  check('crash: tumble lasts 1-2.5 s', !!back && back.t >= 1 && back.t <= 2.55, back ? back.t.toFixed(2) + ' s' : 'no remount');
  check('crash: remount at the crash spot', !!back && Math.abs(back.s - crashS) < 25, back ? `crash ${crashS.toFixed(0)} remount ${back.s.toFixed(0)}` : '');
  check('crash: no time penalty', !!back && back.penalty === 0);
}
{
  // A remount on a jump face goes back to the run-in, never forward past the jump.
  const sim = new BikeSim(tr, 'race');
  let worstFwd = 0;
  let worstBack = 0;
  let onFace = 0;
  let bad = 0;
  for (const k of tr.kickers) {
    for (let s = k.s0 - 13; s < k.s0 + k.len + k.back + 3; s += 1.5) {
      if (!tr.onJumpFace(s)) continue;
      onFace++;
      const c = sim.clearOfJumps(s);
      worstFwd = Math.max(worstFwd, c - s);
      worstBack = Math.max(worstBack, s - c);
      if (tr.onJumpFace(c)) bad++;
    }
  }
  for (const t of tr.tabletops) {
    for (let s = t.s0 - 13; s < t.s0 + t.up + t.top + t.down + 3; s += 1.5) {
      if (!tr.onJumpFace(s)) continue;
      onFace++;
      const c = sim.clearOfJumps(s);
      worstFwd = Math.max(worstFwd, c - s);
      worstBack = Math.max(worstBack, s - c);
      if (tr.onJumpFace(c)) bad++;
    }
  }
  check('remount on a jump face: never forward', onFace > 0 && worstFwd <= 0, `${onFace} points, forward ${worstFwd.toFixed(1)} m`);
  check('remount on a jump face: back to a clear run-in (a whole face at most)', bad === 0 && worstBack < 70, `back ${worstBack.toFixed(1)} m, ${bad} still on a face`);
  const j = tr.kickers[0];
  const mid = j.s0 + j.len / 2;
  check('a point off the jump faces stays where it is', sim.clearOfJumps(j.s0 - 30) === j.s0 - 30 || tr.onJumpFace(j.s0 - 30));
  const sim2 = new BikeSim(tr, 'race');
  sim2.placeAt(mid, tr.lineAt(mid), 12);
  sim2.knockDown('test');
  let back2 = -1;
  for (let i = 0; i < 120 * 4 && back2 < 0; i++) {
    sim2.step(emptyInput(), 1 / 120, false);
    if (sim2.events.some((e) => e.type === 'respawn')) back2 = sim2.s;
    sim2.events.length = 0;
  }
  check('a rider that crashed on a kicker remounts before it', back2 > 0 && back2 < mid + 3, `crash ${mid.toFixed(0)}, remount ${back2.toFixed(0)}`);
}
{
  const sim = new BikeSim(tr, 'race');
  sim.placeAt(s0, tr.lineAt(s0), 10);
  sim.requestReset();
  sim.step(emptyInput(), 1 / 120, false);
  check('Race: reset to the course costs 5 s', sim.penalty === RACE_SPEED.resetPenalty && RACE_SPEED.resetPenalty === 5, String(sim.penalty));
  const h = new BikeSim(tr, 'h2h');
  h.placeAt(s0, 0, 10);
  h.requestReset();
  h.step(emptyInput(), 1 / 120, false);
  check('Head-to-head: reset has no penalty', h.penalty === 0);
}
{
  // Pedalling helps only at low speed in Race.
  const sim = new BikeSim(tr, 'race');
  sim.placeAt(s0, tr.lineAt(s0), 12);
  const a = emptyInput();
  a.pedal = 1;
  const b = emptyInput();
  const sim2 = new BikeSim(tr, 'race');
  sim2.placeAt(s0, tr.lineAt(s0), 12);
  for (let i = 0; i < 120; i++) {
    sim.step(a, 1 / 120, false);
    sim2.step(b, 1 / 120, false);
  }
  check('Race: pedalling above 11 m/s adds nothing', Math.abs(sim.speed - sim2.speed) < 0.01, `${sim.speed.toFixed(2)} vs ${sim2.speed.toFixed(2)}`);
}
{
  // No boost in Race.
  const sim = new BikeSim(tr, 'race');
  sim.placeAt(s0, tr.lineAt(s0), 12);
  sim.boost = 1;
  const inp = emptyInput();
  inp.boost = true;
  sim.step(inp, 1 / 120, false);
  check('Race: no boost', !sim.boosting);
}
// ------------------------------------------------------------------ road gap (A-line): a short landing is a case
{
  let gapTrack: Track | null = null;
  for (let seed = 1; seed < 60 && !gapTrack; seed++) {
    const t = new Track(seed);
    if (t.kickers.some((k) => k.gap > 0)) gapTrack = t;
  }
  const gt = gapTrack!;
  const k = gt.kickers.find((x) => x.gap > 0)!;
  const lip = k.s0 + k.len;
  check('a road gap has a case zone from the lip to the far edge', caseShortness(gt, lip - 1, lip + 2) !== null && caseShortness(gt, lip - 1, lip + k.gap - 0.5) === null);
  check('a landing in the dip is short, a landing past the edge is not', (caseShortness(gt, lip - 1, lip + 3) ?? 0) > (caseShortness(gt, lip - 1, lip + k.gap - 3) ?? 1) && caseShortness(gt, lip - 1, lip + k.gap + 2) === null);
  const jump = (speed: number) => {
    const sim = new BikeSim(gt, 'race');
    sim.placeAt(k.s0 - 30, k.d, speed);
    let verdict = '';
    let landS = 0;
    let crash = '';
    for (let i = 0; i < 120 * 6 && !verdict && !crash; i++) {
      sim.step(emptyInput(), 1 / 120, false);
      for (const e of sim.events) {
        if (e.type === 'land' && sim.s > lip && !verdict) {
          verdict = e.verdict;
          landS = sim.s - lip;
        }
        if (e.type === 'crash') crash = e.reason;
      }
      sim.events.length = 0;
    }
    return { verdict, landS, crash, speed: sim.speed };
  };
  const slow = jump(7);
  const mid = jump(10);
  const fast = jump(15);
  console.log(`     gap ${k.gap.toFixed(1)} m: 7 m/s ${slow.verdict || slow.crash} at +${slow.landS.toFixed(1)}, 10 m/s ${mid.verdict || mid.crash} at +${mid.landS.toFixed(1)}, 15 m/s ${fast.verdict || fast.crash} at +${fast.landS.toFixed(1)}`);
  check('a too-slow rider cases or crashes on the road gap', slow.verdict === 'cased' || slow.verdict === 'crash' || slow.crash !== '');
  check('a rider at race speed clears the road gap', fast.verdict !== 'cased' && fast.crash === '', `${fast.verdict} ${fast.crash}`);
}

console.log(fails ? `${fails} FAILED` : 'feel: all passed');
process.exit(fails ? 1 : 0);
