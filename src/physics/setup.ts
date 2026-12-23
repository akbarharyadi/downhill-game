import type { Condition } from '../track/conditions';

/**
 * Bike setup: tyres, tyre pressure, suspension and gearing. Each choice changes the riding numbers a little (see
 * `setupEffects`). The default setup (dry tyres, medium pressure, balanced suspension, medium gearing) changes nothing,
 * so a run with it rides exactly as before setups existed. Runs with different setups share one record table.
 */
export type Tyre = 'dry' | 'mud';
export type Pressure = 'low' | 'mid' | 'high';
export type Suspension = 'soft' | 'bal' | 'firm';
export type Gearing = 'short' | 'mid' | 'tall';

export interface BikeSetup {
  tyre: Tyre;
  pressure: Pressure;
  susp: Suspension;
  gear: Gearing;
}

export const DEFAULT_SETUP: Readonly<BikeSetup> = { tyre: 'dry', pressure: 'mid', susp: 'bal', gear: 'mid' };

export const TYRES: readonly Tyre[] = ['dry', 'mud'];
export const PRESSURES: readonly Pressure[] = ['low', 'mid', 'high'];
export const SUSPENSIONS: readonly Suspension[] = ['soft', 'bal', 'firm'];
export const GEARINGS: readonly Gearing[] = ['short', 'mid', 'tall'];

/**
 * The setup as 4 letters (records, ghosts, links): tyre D/M, pressure L/M/H, suspension S/B/F, gearing S/M/T.
 * "DMBM" is the default.
 */
export function setupCode(s: BikeSetup): string {
  return `${s.tyre === 'mud' ? 'M' : 'D'}${s.pressure === 'low' ? 'L' : s.pressure === 'high' ? 'H' : 'M'}${s.susp === 'soft' ? 'S' : s.susp === 'firm' ? 'F' : 'B'}${s.gear === 'short' ? 'S' : s.gear === 'tall' ? 'T' : 'M'}`;
}

export const SETUP_CODE_RE = /^[DM][LMH][SBF][SMT]$/;

/** Parse a setup code. Returns null for anything that is not exactly 4 valid letters. */
export function parseSetupCode(v: unknown): BikeSetup | null {
  if (typeof v !== 'string' || !SETUP_CODE_RE.test(v)) return null;
  return {
    tyre: v[0] === 'M' ? 'mud' : 'dry',
    pressure: v[1] === 'L' ? 'low' : v[1] === 'H' ? 'high' : 'mid',
    susp: v[2] === 'S' ? 'soft' : v[2] === 'F' ? 'firm' : 'bal',
    gear: v[3] === 'S' ? 'short' : v[3] === 'T' ? 'tall' : 'mid',
  };
}

/** A setup from saved settings: every field is checked, a bad field takes the default. */
export function parseSetup(v: unknown): BikeSetup {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  return {
    tyre: TYRES.includes(o.tyre as Tyre) ? (o.tyre as Tyre) : DEFAULT_SETUP.tyre,
    pressure: PRESSURES.includes(o.pressure as Pressure) ? (o.pressure as Pressure) : DEFAULT_SETUP.pressure,
    susp: SUSPENSIONS.includes(o.susp as Suspension) ? (o.susp as Suspension) : DEFAULT_SETUP.susp,
    gear: GEARINGS.includes(o.gear as Gearing) ? (o.gear as Gearing) : DEFAULT_SETUP.gear,
  };
}

export const TYRE_LABEL: Record<Tyre, string> = { dry: 'Dry tyres', mud: 'Mud tyres' };
export const PRESSURE_LABEL: Record<Pressure, string> = { low: 'Low pressure', mid: 'Medium pressure', high: 'High pressure' };
export const SUSP_LABEL: Record<Suspension, string> = { soft: 'Soft suspension', bal: 'Balanced suspension', firm: 'Firm suspension' };
export const GEAR_LABEL: Record<Gearing, string> = { short: 'Short gearing', mid: 'Medium gearing', tall: 'Tall gearing' };

/** A short text of the setup: "Mud tyres · low · soft · short gear". */
export function setupLabel(s: BikeSetup): string {
  return `${TYRE_LABEL[s.tyre]} · ${s.pressure === 'mid' ? 'medium' : s.pressure} pressure · ${s.susp === 'bal' ? 'balanced' : s.susp} · ${s.gear === 'mid' ? 'medium' : s.gear} gear`;
}

/** A very short text for a ghost label: "mud/L/soft/short". The default setup gives ''. */
export function setupShort(s: BikeSetup): string {
  if (setupCode(s) === setupCode(DEFAULT_SETUP)) return '';
  const parts: string[] = [];
  if (s.tyre === 'mud') parts.push('mud');
  if (s.pressure !== 'mid') parts.push(`${s.pressure} psi`);
  if (s.susp !== 'bal') parts.push(s.susp);
  if (s.gear !== 'mid') parts.push(`${s.gear} gear`);
  return parts.join(', ');
}

/** What a setup changes in the riding numbers. Every value is a factor (1 = no change) or an addition (0). */
export interface SetupEffects {
  /** Grip factor on every surface. */
  grip: number;
  /** Grip factor on rough ground (roots, rock gardens, braking bumps), in place of FEEL.roughGrip. */
  roughGrip: number;
  /** Extra rolling resistance on every surface (m/s²). */
  rolling: number;
  /** Factor for the extra rolling resistance of rough surfaces (roots, rock, loose). */
  roughRolling: number;
  /** Factor for the speed that pumping gains. */
  pump: number;
  /** Factors for the pedal force and the top speed of pedalling. */
  pedalForce: number;
  pedalTop: number;
  /** Factor for the chance of a flat tyre (Realism). */
  flatChance: number;
}

/**
 * Gearing: factors for the pedal force and the top speed of pedalling. Short pushes harder out of the gate and slow
 * turns but spins out early; tall needs more effort at low speed but pedals on to a higher speed. The effects stay
 * modest (tools/gearsweep.ts and tools/gearscan.ts: at most about 1 % of a run). The race pedals up to 11 m/s and a run
 * averages about 12, so the pedal force counts at the start and in slow turns (short wins there, mostly on fast dry
 * tracks) and the higher pedal speed counts where the speed hovers around 11 m/s (tall wins there, mostly on slow and wet
 * tracks).
 */
export const GEAR_FX: Record<Gearing, { force: number; top: number }> = {
  short: { force: 1.3, top: 0.97 },
  mid: { force: 1, top: 1 },
  tall: { force: 0.7, top: 1.06 },
};

export const NO_EFFECTS: Readonly<SetupEffects> = { grip: 1, roughGrip: 0.93, rolling: 0, roughRolling: 1, pump: 1, pedalForce: 1, pedalTop: 1, flatChance: 1 };

/**
 * Tyre grip and rolling by tyre and condition. Dry tyres roll fast and grip well on dry and damp ground but slide in the
 * mud. Mud tyres (tall, open spikes) bite in the wet but squirm and drag on hard dry ground.
 */
const TYRE_FX: Record<Tyre, Record<Condition, { grip: number; rolling: number }>> = {
  dry: { dry: { grip: 1, rolling: 0 }, damp: { grip: 1, rolling: 0 }, wet: { grip: 0.88, rolling: 0.12 } },
  mud: { dry: { grip: 0.96, rolling: 0.12 }, damp: { grip: 1.04, rolling: 0.03 }, wet: { grip: 1.06, rolling: 0 } },
};

/**
 * The effects of a setup in a condition. All effects are modest: one choice moves a run by about 0.5 to 3 s of about
 * 200 s, and the best choice depends on the condition and the track.
 * - Pressure: low grips more and soaks up small bumps but rolls a little slower, and a hard rock hit flats more
 *   easily; high the other way.
 * - Suspension: soft keeps the tyres on rough ground (more grip, less speed lost on roots and rock) but bobs when you
 *   pedal and pumps less; firm pumps and pedals better and rolls a little faster on smooth ground.
 * - Gearing: short accelerates harder out of the gate and slow turns but spins out early; tall the other way.
 */
export function setupEffects(s: BikeSetup, c: Condition): SetupEffects {
  const fx: SetupEffects = { ...NO_EFFECTS };
  const t = TYRE_FX[s.tyre][c];
  fx.grip *= t.grip;
  fx.rolling += t.rolling;
  if (s.pressure === 'low') {
    fx.grip *= 1.05;
    fx.rolling += 0.02;
    fx.roughRolling *= 0.9;
    fx.flatChance *= 2.2;
  } else if (s.pressure === 'high') {
    fx.grip *= 0.96;
    fx.rolling -= 0.03;
    fx.roughRolling *= 1.1;
    fx.flatChance *= 0.45;
  }
  if (s.susp === 'soft') {
    fx.roughGrip = 0.97;
    fx.roughRolling *= 0.88;
    fx.pump = 0.8;
    fx.pedalForce *= 0.9;
  } else if (s.susp === 'firm') {
    fx.roughGrip = 0.9;
    fx.roughRolling *= 1.15;
    fx.pump = 1.12;
    fx.pedalForce *= 1.04;
    fx.rolling -= 0.03;
  }
  fx.pedalForce *= GEAR_FX[s.gear].force;
  fx.pedalTop *= GEAR_FX[s.gear].top;
  return fx;
}
