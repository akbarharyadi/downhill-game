import type { Track } from '../track/track';
import { BikeSim } from '../physics/bike';
import { FEEL, armPumpBrake } from '../physics/feel';
import { emptyInput, type RiderInput } from '../input/types';
import { clamp, wrapAngle } from '../util/math';
import { noise1 } from '../util/noise';
import { Rng } from '../util/rng';
import type { Line } from '../track/sections/types';
import { DEFAULT_SETUP, type BikeSetup } from '../physics/setup';

export interface AiProfile {
  /** 0.85..1.05: how hard the rider pushes. */
  skill: number;
  /** Probability of doing a trick (Head-to-head) or a whip (Race) on a big jump. */
  style: number;
  /** Preferred lateral line, metres. */
  line: number;
  seed: number;
  /** 0..1: how often the rider shoves back after a hit. Comes from the skill (no extra random numbers). */
  aggression?: number;
  /** 0..1: taste for risk (A-lines). From a stream of its own, so the other profile numbers stay as they were. */
  risk?: number;
}

/** Another rider near the AI, in track coordinates. */
export interface Neighbour {
  id: string;
  s: number;
  d: number;
  x: number;
  z: number;
  speed: number;
  /** False for crashed, ghost (just respawned) and finished riders, and for every rider in Race: they do not block. */
  active: boolean;
}

export function makeAiProfiles(seed: number, count: number): AiProfile[] {
  const rng = new Rng(seed ^ 0xa1a1);
  const riskRng = new Rng((seed ^ 0x415b) >>> 0);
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
    p.risk = riskRng.next();
  }
  return out;
}

/** How the AI rides a jump: pop at the lip, roll it, scrub it, or brake into it and roll. */
type JumpPlan = 'pop' | 'roll' | 'scrub' | 'brake';
const PLANS: JumpPlan[] = ['roll', 'pop', 'scrub', 'brake'];

/** A number 0..1 from two integers (no Rng state): the same rider takes the same line in the same fork. */
function hash01(a: number, b: number): number {
  let h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(b + 0x632be5ab, 0xc2b2ae35);
  h ^= h >>> 15;
  h = Math.imul(h, 0x27d4eb2d);
  h ^= h >>> 13;
  return (h >>> 0) / 4294967296;
}

/**
 * The chance that an AI rider takes the A-line of a fork: better and bolder riders take it more, fewer on a damp day
 * and on the chute (over-the-bars risk).
 */
export function aLineChance(p: AiProfile, damp: boolean, kind: 'drop' | 'road' | 'chute', wet = false): number {
  const k = 0.3 + (p.skill - 0.9) * 4 + (p.risk ?? 0.5) * 0.6 - (damp ? 0.15 : 0) - (wet ? 0.3 : 0) - (kind === 'chute' ? 0.05 : 0);
  return clamp(k, 0.08, 0.95);
}

/**
 * The setup an AI rider picks for the condition of a track (deterministic: no Rng draw). Mud tyres in the wet, dry
 * tyres otherwise; soft suspension on a rough track or in the wet; the bolder riders run more pressure on dry ground
 * and the tall gear.
 */
export function aiSetup(p: AiProfile, tr: Track): BikeSetup {
  const c = tr.condition;
  const risk = p.risk ?? 0.5;
  const rough = tr.rockGardens.length >= 3 || tr.roots.length > 110;
  return {
    tyre: c === 'wet' ? 'mud' : DEFAULT_SETUP.tyre,
    pressure: c === 'wet' ? (risk < 0.4 ? 'low' : 'mid') : risk > 0.6 ? 'high' : 'mid',
    susp: c === 'wet' || rough ? 'soft' : risk > 0.75 ? 'firm' : 'bal',
    gear: p.skill > 0.96 ? 'tall' : 'mid',
  };
}

/** The AI keeps this share of the grip in the wet (more margin than on a damp day). */
export const AI_WET_MARGIN = 0.94;

/** Scratch sims for the jump look-ahead, one per track. */
const scratch = new WeakMap<Track, BikeSim>();

/**
 * Follows the spline with some variation. Plans its speed from the grip budget (brakes in a straight line before
 * corners), pumps rollers and landings, picks how to ride each jump by trying the options on a copy of its own
 * sim, and in Head-to-head throws the odd trick and shoves back.
 */
export class AiController {
  private input = emptyInput();
  private trick: 'none' | 'spin' | 'flip' | 'grab' | 'whip' = 'none';
  private trickTime = 0;
  private decided = false;
  private rng: Rng;
  /** Extra push from rubber-banding (set by the game each frame; 0 in Race). */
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
  /** The jump being planned (its lip) and the plan. */
  private planLip = -1;
  private plan: JumpPlan = 'roll';
  private planChecks = 0;
  private scrubSide = 1;
  /** Look-ahead counters (for the balance check). */
  stats = { plans: 0, pop: 0, roll: 0, scrub: 0, brake: 0 };
  /** Debug and balance check: ride this line in every fork (null: choose by skill and risk). */
  forceLine: Line | null = null;
  /** The line chosen per fork index. */
  private lines = new Map<number, Line>();

  constructor(private track: Track, private sim: BikeSim, readonly profile: AiProfile) {
    this.rng = new Rng(profile.seed);
    this.combat = new Rng(profile.seed ^ 0x5b0e);
  }

  /** Another rider bumped or shoved us. An aggressive AI may shove back after a short reaction time. */
  provoke(id: string) {
    if (!this.sim.cfg.arcade) return;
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

  /** The line this rider takes in a fork (decided once, from a hash: no Rng draw). */
  lineFor(fi: number): Line {
    if (this.forceLine) return this.forceLine;
    let l = this.lines.get(fi);
    if (!l) {
      const f = this.track.forks[fi];
      l = hash01(this.profile.seed, fi * 7919 + 13) < aLineChance(this.profile, this.track.condition === 'damp', f.kind, this.track.condition === 'wet') ? 'A' : 'B';
      this.lines.set(fi, l);
    }
    return l;
  }

  /** The line at s: the fork line when s is in a fork, else null. */
  private lineAtS(s: number): Line | null {
    const f = this.track.forkAt(s);
    return f ? this.lineFor(this.track.forks.indexOf(f)) : null;
  }

  /** Lateral target at s: the lane of the chosen line in a fork, else the worn line. */
  targetD(s: number): number {
    const tr = this.track;
    const f = tr.forkAt(s);
    if (f && tr.forkW(f, s) > 0.02) return tr.laneD(f, this.lineFor(tr.forks.indexOf(f)), s);
    return tr.lineAt(s);
  }

  /** Speed (m/s) the AI wants now: the grip budget for every corner ahead, less the braking distance to it. */
  private speedPlan(): number {
    const tr = this.track;
    const sim = this.sim;
    const C = sim.cfg;
    const cond = tr.condition;
    // The grip of the conditions: a damp day keeps a little more margin, a wet one more. A flat tyre (realism) has
    // less grip. The tyres and the pressure of the setup change the grip too.
    const flatK = sim.flatTyre === 'front' ? FEEL.flatGrip : sim.flatTyre === 'rear' ? FEEL.flatGrip + 0.06 : 1;
    const grip = C.grip * FEEL.g * (cond === 'damp' ? 0.97 : cond === 'wet' ? (tr.wetK >= 1 ? AI_WET_MARGIN : 0.97 + (AI_WET_MARGIN - 0.97) * tr.wetK) : 1) * flatK * sim.fx.grip;
    // Braking in a straight line before the corner, with some margin for bumps.
    let target = C.arcade ? 30 : C.softCap + 1;
    for (let a = 4; a <= 96; a += 4) {
      const s2 = sim.s + a;
      const k = Math.abs(tr.lineCurvature(s2, this.lineAtS(s2)));
      if (k < 1e-4) continue;
      const bank = tr.bankAt(s2);
      const g2 = grip * tr.plannedGrip(s2, this.lineAtS(s2));
      // A berm helps; an off-camber turn costs grip.
      const mu = tr.isBerm(s2) ? g2 * (1 + FEEL.bermExtra * Math.min(1, Math.abs(bank) / 0.46)) : g2 * (1 - FEEL.offCamber * Math.min(1, Math.abs(bank) / 0.46));
      // Arm pump (realism) takes brake power away: brake earlier.
      const dec = g2 * 0.64 * (sim.realism ? armPumpBrake(sim.armPump) : 1);
      const vc = Math.sqrt((mu * 0.82) / k);
      const allowed = Math.sqrt(vc * vc + 2 * dec * Math.max(0, a - 3));
      target = Math.min(target, allowed);
    }
    return target * this.profile.skill;
  }

  /** Slope of the trail features (rollers, tables) at s relative to the base slope; negative on a back side. */
  private featureSlope(s: number): number {
    const tr = this.track;
    const d = this.sim.d;
    const prof = (tr.trackSurfaceY(s + 0.8, d) - tr.trackSurfaceY(s - 0.8, d)) / 1.6;
    const base = (tr.sampleArr(tr.baseY, s + 0.8) - tr.sampleArr(tr.baseY, s - 0.8)) / 1.6;
    return prof - base + tr.kickerSlope(s, this.sim.d);
  }

  /** The jump input script for one plan, as a function of the distance to the lip. */
  private planInput(plan: JumpPlan, toLip: number, v: number, inp: RiderInput) {
    if (plan === 'pop') inp.jump = toLip > 0.25 && toLip < v * 0.45 + 0.6;
    else if (plan === 'scrub') {
      if (toLip < 1.6 && toLip > -1.5) {
        inp.jump = true;
        inp.steer = this.scrubSide * 0.75;
      }
    } else if (plan === 'brake') {
      // Scrub off some speed (never below 11 m/s: the jump must still be cleared).
      if (toLip > 2.5 && v > 11) inp.brake = Math.max(inp.brake, 0.55);
    }
  }

  /** Try a plan on a copy of the sim: the speed after the landing, or -1 for a crash. */
  private tryPlan(plan: JumpPlan, lipS: number): number {
    const tr = this.track;
    let sc = scratch.get(tr);
    if (!sc || sc.mode !== this.sim.mode) {
      sc = new BikeSim(tr, this.sim.mode);
      scratch.set(tr, sc);
    }
    sc.copyFrom(this.sim);
    // The copy rides with the setup of the rider (its pedal speed and grip come from the setup).
    sc.setup = this.sim.setup;
    const inp = emptyInput();
    const dt = 1 / 60;
    let flew = false;
    for (let i = 0; i < 300; i++) {
      inp.steer = inp.brake = inp.pedal = 0;
      inp.jump = false;
      if (sc.grounded) {
        const ts = sc.s + 5 + sc.speed * 0.3;
        const tgt = tr.pointXZ(ts, this.targetD(ts));
        inp.steer = clamp(wrapAngle(Math.atan2(tgt.x - sc.pos.x, -(tgt.z - sc.pos.z)) - sc.yaw) * 3.4, -1, 1);
        inp.pedal = sc.speed < sc.cfg.pedalTopSpeed * sc.fx.pedalTop ? 1 : 0;
        this.planInput(plan, lipS - sc.s, sc.speed, inp);
      }
      sc.step(inp, dt, false);
      for (const e of sc.events) {
        if (e.type === 'crash') return -1;
        if (e.type === 'takeoff') flew = true;
        if (e.type === 'land' && flew && sc.airTime > 0.15) return e.verdict === 'clean' ? sc.speed + 0.3 : sc.speed;
      }
      sc.events.length = 0;
      if (!flew && sc.s > lipS + 4) return sc.speed;
    }
    return -1;
  }

  private choosePlan(lipS: number) {
    let best: JumpPlan = 'roll';
    let bestV = -Infinity;
    for (const p of PLANS) {
      const v = this.tryPlan(p, lipS);
      if (v > bestV + 0.05) {
        bestV = v;
        best = p;
      }
    }
    this.plan = best;
    this.stats.plans++;
  }

  update(dt: number): RiderInput {
    const tr = this.track;
    const sim = this.sim;
    const inp = this.input;
    const p = this.profile;
    const race = !sim.cfg.arcade;
    inp.jump = inp.flip = inp.spin = inp.grab = inp.boost = inp.shove = false;
    inp.shoveDir = 0;
    inp.pitch = 0;
    inp.weight = 0;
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
      const far = sim.s + 6 + v * 0.42;
      // Line choice: the worn line of the singletrack with a little wander, lined up with the next jump. In a fork:
      // the lane of the chosen line (A or B), with less wander and a shorter look ahead (the lanes swing and join).
      const fork = tr.forkAt(far) ?? tr.forkAt(sim.s);
      const inFork = !!fork && Math.max(tr.forkW(fork, far), tr.forkW(fork, sim.s)) > 0.02;
      const ts = inFork ? sim.s + 4 + v * 0.3 : far;
      let line = inFork ? this.targetD(ts) + 0.3 * (p.line + 0.25 * noise1(sim.s / 70, p.seed)) : tr.lineAt(ts) + p.line + 0.25 * noise1(sim.s / 70, p.seed);
      if (inFork && fork && tr.forkW(fork, sim.s) > 0.5) {
        // Never aim across the tape: the target stays in the own lane at the rider's place.
        const here = this.targetD(sim.s);
        line = clamp(line, here - fork.lane + 0.35, here + fork.lane - 0.35);
      }
      const jump = tr.nextJump(sim.s, line);
      if (jump && jump.lipS - sim.s < 60) line = jump.d;
      const room = inFork ? 99 : Math.max(0, tr.halfWidthAt(ts) - 0.55);
      const traffic = this.traffic(line, Math.max(0, Math.min(room, tr.halfWidthAt(sim.s) - 0.55)), v);
      line = clamp(traffic.line, -room, room);
      const tgt = tr.pointXZ(ts, line);
      const want = Math.atan2(tgt.x - sim.pos.x, -(tgt.z - sim.pos.z));
      const err = wrapAngle(want - sim.yaw);
      // Pure pursuit plus a pull back toward the line: the bench leaves little room for drift.
      const lat = clamp(sim.d - line, -1.5, 1.5);
      inp.steer = clamp(err * 3.4 - lat * 0.3, -1, 1);

      // Speed plan from the grip budget for the corners ahead.
      const target = Math.min(this.speedPlan() * (1 + this.rubber), traffic.cap);
      inp.pedal = v < target ? 1 : 0;
      inp.brake = v > target + 0.4 ? clamp((v - target) / 2.5, 0.25, 1) : 0;
      // Following a rider with no room to pass: brake gently to hold the gap.
      if (traffic.cap < Infinity && v > traffic.cap + 0.5) inp.brake = Math.max(inp.brake, clamp((v - traffic.cap) / 4, 0.15, 1));
      // Slick ground (damp roots, rock, wood): no hard braking and softer steering on it.
      const slick = tr.gripAt(sim.s, sim.d);
      if (slick < 0.8) {
        inp.brake = Math.min(inp.brake, 0.3);
        inp.steer = clamp(inp.steer, -0.75, 0.75);
      }
      // In the wet the mud has less grip than a full brake asks for: brake only as hard as the tyres hold, and steer
      // only as hard as the ground under the tyres holds (wet roots and rock hold far less than the loam).
      if (tr.condition === 'wet') {
        const here = slick * sim.fx.grip;
        inp.brake = Math.min(inp.brake, here * 0.96);
        const cap = clamp((here / sim.expectGrip()) * 0.9, 0.35, 1);
        inp.steer = clamp(inp.steer, -cap, cap);
      }
      // Never brake so hard in a turn that the front washes out: stay inside the grip budget.
      const latUse = Math.min(1, Math.abs(inp.steer));
      inp.brake = Math.min(inp.brake, Math.sqrt(Math.max(0, 1.03 * 1.03 - latUse * latUse)) / 1.35);
      // Weight back on steep ground when braking (no over-the-bars), forward in flat turns for front grip.
      if (sim.groundPitch < -0.22 && inp.brake > 0.3) inp.weight = -1;
      else if (Math.abs(tr.bankAt(sim.s)) < 0.1 && Math.abs(tr.curvatureAt(sim.s)) > 0.012) inp.weight = 0.6;
      inp.boost = sim.cfg.arcade && sim.boost > 0.4 && Math.abs(tr.curvatureAt(sim.s + 20)) < 0.006 && Math.abs(err) < 0.1 && v < target;

      // Jumps: plan when the lip comes into view, check the plan again closer in, then ride it.
      if (jump) {
        const toLip = jump.lipS - sim.s;
        if (jump.lipS !== this.planLip) {
          this.planLip = jump.lipS;
          this.planChecks = 0;
          this.plan = 'roll';
          this.scrubSide = this.rng.chance(0.5) ? 1 : -1;
        }
        const checkAt = this.planChecks === 0 ? v * 1.1 + 6 : v * 0.55 + 1.5;
        if (this.planChecks < 2 && toLip < checkAt && toLip > 0.8) {
          this.planChecks++;
          this.choosePlan(jump.lipS);
          if (this.planChecks === 2) this.stats[this.plan]++;
        }
        if (toLip < 45 && toLip > -2) {
          if (this.plan === 'brake') inp.pedal = 0;
          this.planInput(this.plan, toLip, v, inp);
          if (this.plan !== 'pop' && this.plan !== 'scrub') inp.jump = false;
        }
      }
      // Pump the back sides of rollers and landings (not on a jump approach).
      const approaching = jump && jump.lipS - sim.s < v * 0.6 + 3;
      if (!approaching && v > 4 && this.featureSlope(sim.s + 0.6) < -0.03) inp.jump = true;
      if (this.rubber > 0.08 && traffic.cap === Infinity) inp.pedal = 1;
    } else {
      // Air control toward the line ahead (the singletrack is narrow, landings are often in a turn).
      const ts = sim.s + 8 + sim.speed * 0.6;
      const tgt = tr.pointXZ(ts, tr.forkAt(ts) ? this.targetD(ts) : clamp(tr.lineAt(ts), -0.5, 0.5));
      const want = Math.atan2(tgt.x - sim.pos.x, -(tgt.z - sim.pos.z));
      inp.steer = clamp(wrapAngle(want - sim.yaw) * 2.5, -1, 1);
      // In Race steering in the air whips the bike: keep it small unless whipping for style.
      if (race) inp.steer = clamp(inp.steer * 2, -0.4, 0.4);
      inp.pedal = 0;
      inp.brake = 0;
      const left = sim.airTimeLeft();
      if (!this.decided) {
        this.decided = true;
        if (race) this.trick = left > 0.85 && this.rng.chance(p.style * 0.6) ? 'whip' : 'none';
        else if (left > 0.95 && this.rng.chance(p.style)) this.trick = this.rng.pick(['spin', 'flip', 'grab'] as const);
        else if (left > 0.6 && this.rng.chance(p.style)) this.trick = 'grab';
        this.trickTime = 0;
      }
      this.trickTime += dt;
      if (this.trick === 'whip') inp.steer = left > 0.6 ? this.scrubSide : 0;
      if (this.trick === 'spin') inp.spin = Math.abs(sim.spin) < Math.PI * 1.45 && left > 0.2;
      if (this.trick === 'flip') inp.flip = Math.abs(sim.flip) < Math.PI * 1.4 && left > 0.25;
      if (this.trick === 'grab') inp.grab = this.trickTime < 0.4 && left > 0.35;
    }
    inp.pitch = -inp.weight;
    return inp;
  }
}
