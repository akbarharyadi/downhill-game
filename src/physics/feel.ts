import type { Track } from '../track/track';
import { clamp } from '../util/math';

/**
 * Riding feel rules as pure functions: the grip budget, landings, pump, scrub and over-the-bars.
 * BikeSim calls them each step; the unit checks in feel.test.ts call them directly.
 */
export const FEEL = {
  /** Gravity for the grip budget (m/s²): grip is given in g. */
  g: 9.81,
  /** Extra grip in a berm when the turn goes into the berm (at the largest bank, 0.46 rad). */
  bermExtra: 0.5,
  /** Grip on rough ground (braking bumps, roots, stones, rock gardens) and on grass, as a factor. */
  roughGrip: 0.93,
  grassGrip: 0.72,
  /** Braking on rough ground uses this much more of the grip budget. */
  roughBrakeCost: 1.35,
  /** Weight forward in a flat turn gives the front tyre more grip; weight back gives it less. */
  weightForwardGrip: 1.08,
  weightBackGrip: 0.92,
  /** Above 100% of the grip budget the bike slides; above `washout` with a turn the front washes out. */
  washout: 1.15,
  /** A slide above `dabFrom` for `dabTime` seconds puts a foot down. */
  dabFrom: 1.08,
  dabTime: 0.28,
  /** Washout: usage above `washout` with at least this share of the budget used by the turn, for `washoutTime`. */
  washoutLatShare: 0.5,
  washoutTime: 0.12,
  /** Speed loss in a slide (m/s² per 1.0 of usage above 100%). */
  slideLoss: 24,
  /** Dab: speed kept, and seconds without pedalling and with soft steering. */
  dabKeep: 0.78,
  dabTime2: 0.45,
  /** Landings. Casing (short, on the deck or the lip) keeps 50-70% of the speed. */
  caseLossMin: 0.3,
  caseLossMax: 0.5,
  /** A cased landing this hard (m/s into the ground) and this short crashes. */
  caseCrashImpact: 9,
  caseCrashShort: 0.7,
  /** Impact into the ground (m/s): above `flatFrom` it costs speed, above `flatDab` a dab, above `flatCrash` a crash. */
  flatFrom: 6.5,
  flatLossPer: 0.05,
  flatLossMax: 0.4,
  flatDab: 8.5,
  flatCrash: 12,
  /** Bike pitch against the ground at landing (rad): above `pitchStagger` a dab and speed loss, above `pitchCrash` a crash. */
  pitchStagger: 0.5,
  pitchCrash: 0.85,
  /** Whip or table-top still on at landing (rad): above this, a dab. */
  styleStagger: 0.45,
  /** Pump: acceleration (m/s²) per radian of feature slope while Space is held. */
  pumpGain: 6,
  /** Scrub: the vertical take-off speed is multiplied by this (40-60% lower). */
  scrubKeep: 0.5,
  /** Over the bars: a hard front brake on a slope steeper than this (rad, nose down), with weight forward. */
  otbSlope: 0.3,
  otbSlopeNeutral: 0.5,
  otbBrake: 0.85,
  otbSpeed: 5,
  /** Off-camber: a turn against the tilt of the ground loses up to this share of the grip (at the largest tilt). */
  offCamber: 0.3,
  /** Realism: a flat tyre (grip and rolling) and arm pump (brake power). */
  flatGrip: 0.74,
  flatRolling: 1.6,
  flatSoftCap: 3.5,
  /** Arm pump: build-up per second on rough ground (more when braking), recovery per second on smooth ground. */
  pumpBuild: 0.011,
  pumpBuildBrake: 0.024,
  pumpRecover: 0.06,
  /** Arm pump above `pumpFrom` takes away up to `pumpBrakeLoss` of the brake power. */
  pumpFrom: 0.45,
  pumpBrakeLoss: 0.5,
};

// ------------------------------------------------------------------ grip budget

export interface GripInput {
  /** Lateral acceleration the steering asks for (m/s², >= 0). */
  lat: number;
  /** Braking deceleration asked for (m/s², >= 0). */
  brake: number;
  /** Available grip (m/s²). */
  avail: number;
  /** The ground is rough: braking costs more of the budget. */
  rough: boolean;
}

export interface GripResult {
  /** Share of the grip budget in use (1 = at the limit). */
  usage: number;
  /** Share of the budget that the turn uses. */
  latShare: number;
  /** Factor (<= 1) for the turn and the braking that the tyres can give. */
  scale: number;
  /** Extra speed loss from sliding (m/s², >= 0). */
  slideLoss: number;
  state: 'grip' | 'slide' | 'washout';
}

/** Cornering and braking share one grip budget. */
export function gripBudget(g: GripInput): GripResult {
  const brakeUse = g.brake * (g.rough ? FEEL.roughBrakeCost : 1);
  const avail = Math.max(0.1, g.avail);
  const usage = Math.hypot(g.lat, brakeUse) / avail;
  const latShare = g.lat / avail;
  if (usage <= 1) return { usage, latShare, scale: 1, slideLoss: 0, state: 'grip' };
  const slideLoss = FEEL.slideLoss * Math.min(usage - 1, 0.4);
  // A straight-line skid (little turn) never washes out the front; it only slides.
  const state = usage > FEEL.washout && latShare >= FEEL.washoutLatShare ? 'washout' : 'slide';
  return { usage, latShare, scale: 1 / usage, slideLoss, state };
}

/**
 * Available grip (m/s²) from the dry grip, the berm, the ground and the rider's weight. `surface` is the grip factor of
 * the condition and the ground under the tyres (see track/conditions.ts), 1 when left out.
 */
export function availableGrip(o: { grip: number; bank: number; steer: number; rough: boolean; grass: boolean; weight: number; surface?: number; roughGrip?: number }): number {
  let mu = o.grip * (o.surface ?? 1);
  // A berm only helps when the turn goes into it (the berm leans toward the inside of the turn). A turn against the
  // tilt of the ground (off-camber) loses grip.
  if (Math.abs(o.bank) > 0.05 && Math.sign(o.bank) === Math.sign(o.steer)) mu *= 1 + FEEL.bermExtra * Math.min(1, Math.abs(o.bank) / 0.46);
  else if (Math.abs(o.bank) > 0.05 && Math.abs(o.steer) > 0.05) mu *= 1 - FEEL.offCamber * Math.min(1, Math.abs(o.bank) / 0.46);
  // Rough ground: the suspension setup changes how well the tyres stay on it (see physics/setup.ts).
  if (o.rough) mu *= o.roughGrip ?? FEEL.roughGrip;
  if (o.grass) mu *= FEEL.grassGrip;
  const flat = Math.abs(o.bank) < 0.12;
  if (o.weight > 0.3 && flat) mu *= FEEL.weightForwardGrip;
  else if (o.weight < -0.3) mu *= FEEL.weightBackGrip;
  return mu * FEEL.g;
}

// ------------------------------------------------------------------ landings

export type LandingVerdict = 'clean' | 'cased' | 'flat' | 'stagger' | 'crash';

export interface LandingInput {
  /** Speed into the ground (m/s, >= 0). */
  impact: number;
  /** Bike pitch minus ground pitch at the landing (rad): positive is rear-heavy (nose up). */
  pitchError: number;
  /** Landed short on a deck or a lip: 0 (at the end of the deck) .. 1 (right at the lip); null when not cased. */
  short: number | null;
  /** Whip or table-top angle left at the landing (rad). */
  style: number;
}

export interface LandingResult {
  verdict: LandingVerdict;
  /** Share of the speed lost (0..1). */
  loss: number;
  reason: string;
  /** A dab (foot down) after the landing. */
  dab: boolean;
}

/** Landing rules: casing, flat landings, nose- or rear-heavy landings and style left on at the landing. */
export function judgeLanding(l: LandingInput): LandingResult {
  const F = FEEL;
  const pe = Math.abs(l.pitchError);
  const pitchName = l.pitchError < 0 ? 'Nose-heavy landing' : 'Rear-heavy landing';
  if (pe > F.pitchCrash) return { verdict: 'crash', loss: 1, reason: pitchName, dab: false };
  if (l.short !== null) {
    const short = clamp(l.short, 0, 1);
    if (l.impact > F.caseCrashImpact && short > F.caseCrashShort) return { verdict: 'crash', loss: 1, reason: 'Cased it', dab: false };
    const loss = F.caseLossMin + (F.caseLossMax - F.caseLossMin) * short;
    return { verdict: 'cased', loss, reason: 'Cased', dab: pe > F.pitchStagger };
  }
  if (l.impact > F.flatCrash) return { verdict: 'crash', loss: 1, reason: 'Flat landing', dab: false };
  let loss = 0;
  let verdict: LandingVerdict = 'clean';
  let reason = '';
  let dab = false;
  if (l.impact > F.flatFrom) {
    loss = Math.min(F.flatLossMax, 0.08 + (l.impact - F.flatFrom) * F.flatLossPer);
    verdict = 'flat';
    reason = 'Flat landing';
    if (l.impact > F.flatDab) dab = true;
  }
  if (pe > F.pitchStagger || Math.abs(l.style) > F.styleStagger) {
    loss = Math.max(loss, 0.15);
    verdict = 'stagger';
    reason = pe > F.pitchStagger ? pitchName : 'Landed crossed up';
    dab = true;
  }
  return { verdict, loss, reason, dab };
}

/**
 * Where a landing at s is, for the casing rule: on the flat top of a tabletop or the deck behind a kicker lip
 * after a take-off from that jump. Returns the shortness (1 at the lip, 0 at the end of the deck), or null.
 */
/** A road gap's `gap` reaches this far (m) past the far edge of the road: the landing ramp is on the far edge. */
export const GAP_EDGE = 1.5;

export function caseShortness(track: Track, takeoffS: number, s: number, d?: number): number | null {
  for (const t of track.tabletops) {
    const lip = t.s0 + t.up;
    if (takeoffS < t.s0 - 2 || takeoffS > lip + 1.5) continue;
    const deckEnd = lip + t.top;
    if (s >= lip - 0.5 && s <= deckEnd + 0.5) return clamp(1 - (s - lip) / t.top, 0, 1);
  }
  for (const k of track.kickers) {
    const lip = k.s0 + k.len;
    if (takeoffS < k.s0 - 2 || takeoffS > lip + 1.5) continue;
    // A road gap: the landing is past the far edge of the road. A landing before it is in the dip (a case).
    if (k.gap > 0) {
      // Only a rider on the kicker's own lane: the B-line rider crosses the same dip on the other lane.
      if (d !== undefined && Math.abs(d - k.d) > k.width / 2 + 1) continue;
      const far = lip + k.gap - GAP_EDGE;
      if (s >= lip - 0.5 && s < far) return clamp(1 - (s - lip) / (far - lip), 0, 1);
      continue;
    }
    // Landing on the dirt back side, or right after a wooden lip, is a case.
    const deck = Math.max(2.5, k.back + 1);
    if (s >= lip - 0.5 && s <= lip + deck) return clamp(1 - (s - lip) / deck, 0, 1);
  }
  return null;
}

// ------------------------------------------------------------------ pump, scrub, over the bars

/** Pump: holding Space on a back side (the ground falls away faster than the trail) gains speed; on a face it costs. */
export function pumpAccel(featureSlope: number, held: boolean): number {
  if (!held) return 0;
  return -FEEL.pumpGain * clamp(featureSlope, -0.5, 0.5);
}

/** Scrub: steer and Space held at the lip keep the bike low. Returns the factor for the vertical take-off speed. */
export function scrubFactor(steer: number, held: boolean, atLip: boolean): number {
  return held && atLip && Math.abs(steer) > 0.5 ? FEEL.scrubKeep : 1;
}

/** Arm pump after one step: it builds on rough ground (more when braking) and recovers on smooth ground. */
export function armPumpStep(pump: number, o: { rough: boolean; brake: number; speed: number; dt: number }): number {
  if (o.rough && o.speed > 6) return Math.min(1, pump + (FEEL.pumpBuild + FEEL.pumpBuildBrake * clamp(o.brake, 0, 1)) * o.dt);
  return Math.max(0, pump - FEEL.pumpRecover * o.dt);
}

/** Share of the brake power left with arm pump (1 = full power). */
export function armPumpBrake(pump: number): number {
  const t = clamp((pump - FEEL.pumpFrom) / (1 - FEEL.pumpFrom), 0, 1);
  return 1 - FEEL.pumpBrakeLoss * t * t * (3 - 2 * t);
}

/** Over the bars: hard front brake on a steep slope with the weight forward (or neutral on a very steep one). */
export function overTheBars(o: { brake: number; groundPitch: number; weight: number; speed: number }): boolean {
  if (o.brake < FEEL.otbBrake || o.speed < FEEL.otbSpeed || o.weight < -0.3) return false;
  const steep = -o.groundPitch;
  if (o.weight > 0.3) return steep > FEEL.otbSlope;
  return steep > FEEL.otbSlopeNeutral;
}
