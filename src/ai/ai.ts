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
  /** 0..1: how often the rider shoves back after a hit. Comes from the skill (no extra random numbers). */
  aggression?: number;
}

/** Another rider near the AI, in track coordinates. */
export interface Neighbour {
  id: string;
  s: number;
  d: number;
  x: number;
  z: number;
  speed: number;
  /** False for crashed, ghost (just respawned) and finished riders: they do not block. */
  active: boolean;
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
    const p = out[i];
    p.aggression = clamp((p.skill - 0.86) / 0.18, 0, 1);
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
  /** Other riders (set by the game each frame); the AI keeps out of their way. */
  others: Neighbour[] = [];
  /** Own rider id, to skip it in `others`. */
  selfId = '';
  /** Shove-back decisions. A stream of its own, so a contact does not change the trick choices. */
  private combat: Rng;
  private provoker: string | null = null;
  private provokeDelay = 0;
  private provokeLeft = 0;

  constructor(private track: Track, private sim: BikeSim, readonly profile: AiProfile) {
    this.rng = new Rng(profile.seed);
    this.combat = new Rng(profile.seed ^ 0x5b0e);
  }

  /** Another rider bumped or shoved us. An aggressive AI may shove back after a short reaction time. */
  provoke(id: string) {
    if (this.provoker === id && this.provokeLeft > 0) return;
    const aggr = this.profile.aggression ?? 0;
    if (!this.combat.chance(aggr * 0.8)) return;
    this.provoker = id;
    this.provokeDelay = this.combat.range(0.25, 0.5);
    this.provokeLeft = 1.6;
  }

  /**
   * Traffic: pass a slower rider ahead on the side with room, or follow when there is none;
   * keep a sideways gap to a rider beside.
   */
  private traffic(line: number, room: number, v: number): { line: number; cap: number } {
    const sim = this.sim;
    let cap = Infinity;
    let nearAhead = Infinity;
    let beside = Infinity;
    for (const o of this.others) {
      if (!o.active || o.id === this.selfId) continue;
      const ds = o.s - sim.s;
      const dd = o.d - sim.d;
      if (Math.abs(dd) > 1.7) continue;
      if (ds > 1.2 && ds < 7 + Math.max(0, v - o.speed) * 1.4) {
        if (ds > nearAhead) continue;
        nearAhead = ds;
        // Keep the side we are already on; else take the side with more room.
        let side = Math.abs(dd) > 0.25 ? -Math.sign(dd) : o.d + room > room - o.d ? -1 : 1;
        const pass = (sd: number) => o.d + sd * 1.25;
        if (Math.abs(pass(side)) > room) side = -side;
        if (Math.abs(pass(side)) <= room) line = pass(side);
        else if (v > o.speed - 0.5) cap = Math.min(cap, o.speed - 0.6);
      } else if (ds >= -1.2 && ds <= 1.2 && Math.abs(dd) < 1.15) {
        // Beside: hold about 1.15 m between the centres.
        if (Math.abs(dd) > Math.abs(beside)) continue;
        beside = dd;
        line = o.d - (dd >= 0 ? 1 : -1) * 1.15;
      }
    }
    return { line, cap };
  }

  update(dt: number): RiderInput {
    const tr = this.track;
    const sim = this.sim;
    const inp = this.input;
    const p = this.profile;
    inp.jump = inp.flip = inp.spin = inp.grab = inp.boost = inp.shove = false;
    inp.shoveDir = 0;
    inp.pitch = 0;
    if (this.provokeLeft > 0) {
      this.provokeLeft -= dt;
      this.provokeDelay -= dt;
      if (this.provokeDelay <= 0 && sim.grounded && sim.shoveCooldown <= 0) {
        const o = this.others.find((n) => n.id === this.provoker);
        if (o && o.active) {
          const fx = Math.sin(sim.yaw);
          const fz = -Math.cos(sim.yaw);
          const dx = o.x - sim.pos.x;
          const dz = o.z - sim.pos.z;
          const lat = dx * -fz + dz * fx;
          const lon = dx * fx + dz * fz;
          if (Math.abs(lon) < 1.8 && Math.abs(lat) < 2) {
            inp.shove = true;
            inp.shoveDir = lat >= 0 ? 1 : -1;
            this.provokeLeft = 0;
          }
        }
      }
    }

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
      const traffic = this.traffic(line, Math.max(0, Math.min(room, tr.halfWidthAt(sim.s) - 0.55)), v);
      line = clamp(traffic.line, -room, room);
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
      const target = Math.min(Math.min(turnCap, 30) * p.skill * (1 + this.rubber), traffic.cap);
      inp.pedal = v < target ? 1 : 0;
      inp.brake = v > target + 3 ? clamp((v - target) / 8, 0, 1) : 0;
      // Following a rider with no room to pass: brake gently to hold the gap.
      if (traffic.cap < Infinity && v > traffic.cap + 0.5) inp.brake = Math.max(inp.brake, clamp((v - traffic.cap) / 4, 0.15, 1));
      inp.boost = sim.boost > 0.4 && k < 0.006 && Math.abs(err) < 0.1 && v < target;

      // Pre-load before a lip, release right at it.
      if (jump) {
        const toLip = jump.lipS - sim.s;
        inp.jump = toLip > 0.6 && toLip < v * 0.5 + 1;
      }
      if (this.rubber > 0.08 && traffic.cap === Infinity) inp.pedal = 1;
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
