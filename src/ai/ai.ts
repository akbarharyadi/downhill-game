import type { Track } from '../track/track';
import type { BikeSim } from '../physics/bike';
import { emptyInput, type RiderInput } from '../input/types';
import { clamp, wrapAngle } from '../util/math';
import { noise1 } from '../util/noise';
import { Rng } from '../util/rng';

export interface AiProfile {
  /** 0.85..1.05: how hard the rider pushes. */
  skill: number;
  /** Probability of doing a trick on a big jump. */
  style: number;
  /** Preferred lateral line, metres. */
  line: number;
  seed: number;
}

export function makeAiProfiles(seed: number, count: number): AiProfile[] {
  const rng = new Rng(seed ^ 0xa1a1);
  const out: AiProfile[] = [];
  for (let i = 0; i < count; i++) {
    out.push({
      skill: 0.9 + rng.next() * 0.14 - i * 0.015,
      style: 0.35 + rng.next() * 0.5,
      line: rng.range(-0.3, 0.3),
      seed: rng.int(1, 1e6),
    });
  }
  return out;
}

/** Follows the spline with some variation, jumps ramps and throws the odd trick. */
export class AiController {
  private input = emptyInput();
  private trick: 'none' | 'spin' | 'flip' | 'grab' = 'none';
  private trickTime = 0;
  private decided = false;
  private rng: Rng;
  /** Extra push from rubber-banding (set by the game each frame). */
  rubber = 0;

  constructor(private track: Track, private sim: BikeSim, readonly profile: AiProfile) {
    this.rng = new Rng(profile.seed);
  }

  update(dt: number): RiderInput {
    const tr = this.track;
    const sim = this.sim;
    const inp = this.input;
    const p = this.profile;
    inp.jump = inp.flip = inp.spin = inp.grab = inp.boost = false;
    inp.pitch = 0;

    if (sim.grounded) {
      this.decided = false;
      this.trick = 'none';
      const v = sim.speed;
      const look = 6 + v * 0.42;
      const ts = sim.s + look;
      // Line choice: the worn line of the singletrack with a little wander, lined up with the next jump.
      let line = tr.lineAt(ts) + p.line + 0.25 * noise1(sim.s / 70, p.seed);
      const jump = tr.nextJump(sim.s);
      if (jump && jump.lipS - sim.s < 60) line = jump.d;
      const room = Math.max(0, tr.halfWidthAt(ts) - 0.55);
      line = clamp(line, -room, room);
      const tgt = tr.pointXZ(ts, line);
      const want = Math.atan2(tgt.x - sim.pos.x, -(tgt.z - sim.pos.z));
      const err = wrapAngle(want - sim.yaw);
      // Pure pursuit plus a pull back toward the line: the bench leaves little room for drift.
      const lat = clamp(sim.d - line, -1.5, 1.5);
      inp.steer = clamp(err * 3.4 - lat * 0.3, -1, 1);

      // Speed plan from the curvature ahead.
      let k = 0;
      for (let a = 10; a <= 60; a += 10) k = Math.max(k, Math.abs(tr.curvatureAt(sim.s + a)));
      const turnCap = Math.sqrt(15 / Math.max(k, 0.004));
      const target = Math.min(turnCap, 30) * p.skill * (1 + this.rubber);
      inp.pedal = v < target ? 1 : 0;
      inp.brake = v > target + 3 ? clamp((v - target) / 8, 0, 1) : 0;
      inp.boost = sim.boost > 0.4 && k < 0.006 && Math.abs(err) < 0.1 && v < target;

      // Pre-load before a lip, release right at it.
      if (jump) {
        const toLip = jump.lipS - sim.s;
        inp.jump = toLip > 0.6 && toLip < v * 0.5 + 1;
      }
      if (this.rubber > 0.08) inp.pedal = 1;
    } else {
      // Air control toward the line ahead (the singletrack is narrow, landings are often in a turn).
      const ts = sim.s + 8 + sim.speed * 0.6;
      const tgt = tr.pointXZ(ts, clamp(tr.lineAt(ts), -0.5, 0.5));
      const want = Math.atan2(tgt.x - sim.pos.x, -(tgt.z - sim.pos.z));
      inp.steer = clamp(wrapAngle(want - sim.yaw) * 2.5, -1, 1);
      inp.pedal = 0;
      inp.brake = 0;
      const left = sim.airTimeLeft();
      if (!this.decided) {
        this.decided = true;
        if (left > 0.95 && this.rng.chance(p.style)) this.trick = this.rng.pick(['spin', 'flip', 'grab'] as const);
        else if (left > 0.6 && this.rng.chance(p.style)) this.trick = 'grab';
        this.trickTime = 0;
      }
      this.trickTime += dt;
      if (this.trick === 'spin') inp.spin = Math.abs(sim.spin) < Math.PI * 1.45 && left > 0.2;
      if (this.trick === 'flip') inp.flip = Math.abs(sim.flip) < Math.PI * 1.4 && left > 0.25;
      if (this.trick === 'grab') inp.grab = this.trickTime < 0.4 && left > 0.35;
    }
    return inp;
  }
}
