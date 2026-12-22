// Run: npx tsx src/physics/contact.test.ts
import { CONTACT, emptyBody, judge, overlap, type Body } from './contact';

let fails = 0;
function check(name: string, ok: boolean, extra = '') {
  if (!ok) fails++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name} ${ok ? '' : extra}`);
}
/** A rider at x/z riding north (-z) at `v` m/s with a sideways speed `vx`. */
function rider(x: number, z: number, v: number, vx = 0, yaw = 0): Body {
  const b = emptyBody();
  b.x = x;
  b.z = z;
  b.fx = Math.sin(yaw);
  b.fz = -Math.cos(yaw);
  b.vx = vx + b.fx * v;
  b.vz = b.fz * v;
  b.active = true;
  return b;
}
const ov = { nx: 0, nz: 0, depth: 0 };
const W = 2 * CONTACT.radius;
const L = 2 * (CONTACT.halfLen + CONTACT.radius);
check('body is about 1.9 m long', Math.abs(L - 1.9) < 0.01);
check('side by side just apart: no contact', overlap(rider(0, 0, 15), rider(W + 0.02, 0, 15), ov) === null);
check('side by side 0.1 m into each other', Math.abs((overlap(rider(0, 0, 15), rider(W - 0.1, 0, 15), ov)?.depth ?? 0) - 0.1) < 1e-6);
check('side by side with a 1 m offset: sideways normal', (overlap(rider(0, 0, 15), rider(W - 0.1, -1, 15), ov)?.nx ?? 0) > 0.99);
check('nose to tail 1.85 m: contact', overlap(rider(0, 0, 15), rider(0, -1.85, 15), ov) !== null);
check('nose to tail 1.95 m: no contact', overlap(rider(0, 0, 15), rider(0, -1.95, 15), ov) === null);
const air = rider(0.3, 0, 15);
air.y = 2;
check('one in the air above: no contact', overlap(rider(0, 0, 15), air, ov) === null);

const rub = (() => { const a = rider(0, 0, 15, 1.2); const b = rider(W - 0.05, 0, 15); overlap(a, b, ov); return judge(a, b, ov.nx, ov.nz); })();
check('light rub (1.2 m/s sideways): bump only', !rub.crashVictim && !rub.crashAttacker && rub.attacker === 0);
const slam = (() => { const a = rider(0, 0, 15, 6); const b = rider(W - 0.05, 0, 15); overlap(a, b, ov); return judge(a, b, ov.nx, ov.nz); })();
check('side slam (6 m/s): victim down, attacker up', slam.crashVictim && !slam.crashAttacker && slam.attacker === 0 && slam.kind === 'side');
const slamB = (() => { const a = rider(0, 0, 15); const b = rider(W - 0.05, 0, 15, -6); overlap(a, b, ov); return judge(a, b, ov.nx, ov.nz); })();
check('side slam from the other side: B is the attacker', slamB.crashVictim && slamB.attacker === 1);
const braced = (() => { const a = rider(0, 0, 15, 6); const b = rider(W - 0.05, 0, 15, -2); b.lx = -CONTACT.shoveSpeed; overlap(a, b, ov); return judge(a, b, ov.nx, ov.nz); })();
check('victim shoving back is braced', !braced.crashVictim);
const clash = (() => { const a = rider(0, 0, 15, 6.5); a.lx = 6; const b = rider(W - 0.05, 0, 15, -6.5); b.lx = -6; overlap(a, b, ov); return judge(a, b, ov.nx, ov.nz); })();
check('two shoves into each other: both stay up', !clash.crashVictim && !clash.crashAttacker, JSON.stringify(clash));
const rear = (() => { const a = rider(0, 0, 24); const b = rider(0, -1.85, 15); overlap(a, b, ov); return judge(a, b, ov.nx, ov.nz); })();
check('from behind at +9 m/s: victim down', rear.crashVictim && rear.attacker === 0 && rear.kind === 'rear' && !rear.crashAttacker);
const rearSoft = (() => { const a = rider(0, 0, 19); const b = rider(0, -1.85, 15); overlap(a, b, ov); return judge(a, b, ov.nx, ov.nz); })();
check('from behind at +4 m/s: bump only', !rearSoft.crashVictim);
const head = (() => { const a = rider(0, 0, 5); const b = rider(0, -1.85, 5, 0, Math.PI); overlap(a, b, ov); return judge(a, b, ov.nx, ov.nz); })();
check('head-on at 10 m/s: both down', head.crashVictim && head.crashAttacker && head.kind === 'headon');
const hard = (() => { const a = rider(0, 0, 30); const b = rider(0, -1.85, 15); overlap(a, b, ov); return judge(a, b, ov.nx, ov.nz); })();
check('very hard hit (15 m/s): both down', hard.crashVictim && hard.crashAttacker);

console.log(fails ? `${fails} FAILED` : 'all passed');
process.exit(fails ? 1 : 0);
