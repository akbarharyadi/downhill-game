// Run: npx tsx src/replay/broadcast.test.ts
// The TV cameras (planCameras) on many seeds: outside the corridor (so not in a fork's divider or on a bridge), a clear
// view of each lane of a fork (no divider bank or drop edge between the lens and the rider), and the same plan every time.
import { Track, TRACK_STEP } from '../track/track';
import { planCameras } from './broadcast';

let fails = 0;
function check(name: string, ok: boolean, extra = '') {
  if (!ok) fails++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name} ${ok ? '' : extra}`);
}

let spots = 0;
let inside = 0;
let onBridge = 0;
let hiddenLane = 0;
let forkSpots = 0;
let again = 0;
for (const seed of [1, 7, 12345, 777, 4242, 99, 2024, 31337, 5, 600]) {
  const tr = new Track(seed);
  const a = planCameras(tr);
  const b = planCameras(tr);
  if (JSON.stringify(a) !== JSON.stringify(b)) again++;
  for (const sp of a) {
    spots++;
    // Distance of the camera from the centre line, and the widest corridor near it.
    let best = 1e9;
    let hw = 0;
    for (let s = Math.max(tr.startS, sp.s - 14); s <= Math.min(tr.finishS, sp.s + 14); s += 1) {
      const c = tr.pointXZ(s, 0);
      best = Math.min(best, Math.hypot(c.x - sp.x, c.z - sp.z));
      hw = Math.max(hw, tr.halfWidthAt(s));
    }
    // Compare with the corridor at the same s (the camera stands at lateral offset >= hw + 2.6 from the centre).
    const c0 = tr.pointXZ(sp.s, 0);
    const lat = Math.hypot(c0.x - sp.x, c0.z - sp.z);
    if (lat < tr.halfWidthAt(sp.s) + 1) inside++;
    for (const br of tr.bridges) {
      if (sp.s < br.s0 - 4 || sp.s > br.s1 + 4) continue;
      const q = tr.pointXZ(sp.s, br.d);
      if (Math.hypot(q.x - sp.x, q.z - sp.z) < br.width / 2 + 2) onBridge++;
    }
    const f = tr.forkAt(sp.s);
    if (f && tr.forkW(f, sp.s) > 0.3) {
      forkSpots++;
      // The lens sees the head of a rider on each lane 8 m before the spot.
      for (const line of ['A', 'B'] as const) {
        const s2 = sp.s - 8;
        const f2 = tr.forkAt(s2);
        if (!f2) continue;
        const t = tr.pointXZ(s2, tr.laneD(f2, line, s2));
        const ty = tr.surface(t.x, t.z, 0, false, false).h + 1.1;
        const len = Math.hypot(t.x - sp.x, t.z - sp.z);
        for (let k = 1; k < Math.floor(len / 1.5); k++) {
          const u = (k * 1.5) / len;
          if (len * (1 - u) < 2) break;
          const h = tr.surface(sp.x + (t.x - sp.x) * u, sp.z + (t.z - sp.z) * u, 0, false, false).h;
          if (h > sp.y + (ty - sp.y) * u - 0.25) {
            hiddenLane++;
            break;
          }
        }
      }
    }
    void best;
    void hw;
    void TRACK_STEP;
  }
}
console.log(`     ${spots} cameras, ${forkSpots} in a fork`);
check('the plan is the same every time', again === 0);
check('no camera inside the corridor', inside === 0, `${inside}`);
check('no camera on a bridge', onBridge === 0, `${onBridge}`);
check('a clear view of both lanes in a fork', hiddenLane === 0, `${hiddenLane} of ${forkSpots * 2}`);
console.log(fails ? `${fails} failed` : 'all passed');
process.exit(fails ? 1 : 0);
