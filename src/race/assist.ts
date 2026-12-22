import type { BikeSim } from '../physics/bike';
import { FEEL } from '../physics/feel';
import type { Track } from '../track/track';
import type { RiderInput } from '../input/types';
import { clamp, wrapAngle } from '../util/math';

/**
 * Riding assists. Brake assist, auto-pump and steering assist change the controls, so a run with one of them is an
 * "assisted" run. The wash-out warning only informs the player; it does not change the controls and does not mark a run.
 */
export interface Assists {
  /** Brakes before corners that are faster than the grip allows. */
  brake: boolean;
  /** Warns (rumble, vibration, HUD flash) when the front is about to wash out. Informational only. */
  warn: boolean;
  /** Holds pump on the back side of rollers and landings. */
  pump: boolean;
  /** Steers gently toward the trail line. */
  steer: boolean;
}

export type Preset = 'easy' | 'normal' | 'pro';

export const PRESETS: Record<Preset, Assists> = {
  easy: { brake: true, warn: true, pump: true, steer: true },
  normal: { brake: false, warn: true, pump: false, steer: false },
  pro: { brake: false, warn: false, pump: false, steer: false },
};

export const NO_ASSISTS: Assists = { ...PRESETS.pro };

/** A run counts as assisted when any assist that changes the controls is on. */
export function isAssisted(a: Assists): boolean {
  return a.brake || a.pump || a.steer;
}

/** A short code of the assists that changed the controls, for records ("" when none). */
export function assistCode(a: Assists): string {
  return `${a.brake ? 'B' : ''}${a.pump ? 'P' : ''}${a.steer ? 'S' : ''}`;
}

/** The preset that equals these toggles, or null for a custom mix. */
export function presetOf(a: Assists): Preset | null {
  for (const k of Object.keys(PRESETS) as Preset[]) {
    const p = PRESETS[k];
    if (p.brake === a.brake && p.warn === a.warn && p.pump === a.pump && p.steer === a.steer) return k;
  }
  return null;
}

/** Read assists from an untrusted value (saved settings): only booleans count. */
export function parseAssists(v: unknown): Assists {
  const o = typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {};
  const b = (x: unknown, d: boolean) => (typeof x === 'boolean' ? x : d);
  return { brake: b(o.brake, false), warn: b(o.warn, PRESETS.normal.warn), pump: b(o.pump, false), steer: b(o.steer, false) };
}

/** The speed (m/s) at which a corner of this curvature is at the grip limit (the same rule as the first-run tip). */
export function cornerSpeed(sim: BikeSim, track: Track, s: number, k: number): number {
  const bank = Math.abs(track.bankAt(s));
  return Math.sqrt((sim.cfg.grip * FEEL.g * (1 + FEEL.bermExtra * Math.min(1, bank / 0.46)) * 0.9) / Math.max(k, 1e-4));
}

/**
 * Brake assist: how hard to brake (0..1) so the rider reaches the next tight corner at the grip limit.
 * It looks 12 to 55 m ahead and asks for a part of the brake from the speed over the corner speed.
 */
export function brakeAssist(sim: BikeSim, track: Track): number {
  if (!sim.grounded || sim.crashed || sim.speed < 6) return 0;
  let ask = 0;
  for (let a = 12; a <= 55; a += 3) {
    const k = Math.abs(track.curvatureAt(sim.s + a));
    if (k < 0.012) continue;
    const vc = cornerSpeed(sim, track, sim.s + a, k);
    // A corner far ahead needs a softer, earlier brake: it is the speed over the limit, spread over the distance.
    const over = sim.speed - vc - 0.5;
    if (over > 0) ask = Math.max(ask, clamp(over / 5, 0, 1) * clamp(1.2 - a / 70, 0.35, 1) * 0.7);
  }
  return ask;
}

/** Same as the sim: a pump counts, and a release hops, only when the ground differs from the trail by more than this (rad). */
export const PUMP_SLOPE = 0.05;

/** Sims for which the assist held pump on the last step (to know whether a release would be the assist's own). */
const holding = new WeakSet<BikeSim>();

/**
 * Auto-pump: hold pump on the back side of a roller or landing (the ground falls away faster than the trail). The hold
 * starts where the sim counts a pump (more than PUMP_SLOPE), and it is never released within 2.5 m of a jump lip: a
 * release there is a pop, a take-off that the rider did not ask for. It goes on until the lip is behind.
 */
export function pumpAssist(sim: BikeSim): boolean {
  // Below about 16 km/h a pump gives nothing, and a rider stuck against a berm wall would hold and release at once.
  if (!sim.grounded || sim.crashed || sim.speed < 4.5) return false;
  if (sim.groundPitch - sim.basePitch(sim.s) < -PUMP_SLOPE) return true;
  return holding.has(sim) && sim.nearLip(sim.s);
}

/** Steering assist: a gentle steer (-1..1) toward the trail line, from the heading error and the offset. */
export function steerAssist(sim: BikeSim, track: Track): number {
  if (!sim.grounded || sim.crashed || sim.speed < 3) return 0;
  const look = clamp(sim.speed * 0.55, 4, 16);
  const want = track.yawAt(sim.s + look);
  const err = wrapAngle(want - sim.yaw);
  // d > 0 is the right side of the trail: a positive offset asks for a left steer.
  const off = sim.d - track.lineAt(sim.s);
  return clamp(err * 1.4 - off * 0.12, -0.6, 0.6);
}

/**
 * Apply the assists to the controls of one fixed step. The rider keeps control: the assist adds to the steer, blends
 * out when the rider steers hard, and the brake is the larger of the rider's and the assist's.
 */
export function applyAssists(a: Assists, input: RiderInput, sim: BikeSim, track: Track): RiderInput {
  if (!isAssisted(a)) return input;
  const out = { ...input };
  if (a.brake) out.brake = Math.max(out.brake, brakeAssist(sim, track));
  if (a.pump) {
    if (pumpAssist(sim)) {
      out.jump = true;
      holding.add(sim);
    } else holding.delete(sim);
  }
  if (a.steer) {
    const mine = Math.abs(out.steer);
    out.steer = clamp(out.steer + steerAssist(sim, track) * clamp(1 - mine * 1.5, 0, 1), -1, 1);
  }
  return out;
}

/** Wash-out warning: true when the front is close to washing out (the grip budget is used up in a turn). */
export function washWarning(sim: BikeSim): boolean {
  return sim.grounded && !sim.crashed && sim.slide > 0.06;
}
