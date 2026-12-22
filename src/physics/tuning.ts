/** Game mode. Race: a timed solo run (the default). H2H: the mass start with contact, shoves, boost and tricks. */
export type GameMode = 'race' | 'h2h';

/** Feel numbers that both modes share. */
export const TUNING = {
  gravity: 12.5,
  slopeGain: 1.25,
  /** Gravity share on trail features (faces and back sides of rollers, tables and kickers): about real gravity. */
  featureGain: 0.78,
  pedalForce: 8.5,
  pedalTopSpeed: 17,
  /** Full brake on dry ground: the deceleration in m/s² (it uses the whole grip budget). */
  brakeForce: 8.8,
  drag: 0.0055,
  /** Soft speed cap: extra drag above this speed (m/s). */
  softCap: 26,
  softCapDrag: 0.12,
  /** Hard speed clamp on the ground (m/s). */
  vMax: 48,
  rolling: 0.25,
  grassRolling: 3.2,
  grassDrag: 0.012,
  boostForce: 7,
  boostDrain: 0.32,
  turnRate: 2.4,
  turnFalloff: 13,
  airSteer: 1.1,
  hopBase: 2.4,
  hopPreload: 1.8,
  preloadTime: 0.42,
  popBonus: 1.15,
  flipRate: (Math.PI * 2) / 0.78,
  spinRate: (Math.PI * 2) / 0.66,
  landFlipTol: 0.8,
  landSpinTol: 0.85,
  maxImpact: 24,
  /** Tumble time after a crash: 1 s plus the speed at the crash over `crashSpeedTime`, at most `crashTimeMax`. */
  crashTimeMin: 1,
  crashTimeMax: 2.5,
  crashSpeedTime: 14,
  offTrackLimit: 4,
  /** Lateral distance from the centre line that resets at once (the collision trees end there). */
  hardResetDist: 44,
  respawnSpeed: 7,
  ghostTime: 1.6,
  /** Air pitch: how fast the rider lets the bike follow the flight path (1/s), and the weight shift rate (rad/s). */
  airPitchFollow: 1.6,
  airPitchRate: 1.5,
  /** Whip (Race style): largest yaw angle of the bike (rad) and the rates out and back (rad/s). */
  whipMax: 0.85,
  whipRate: 3.2,
  whipReturn: 2.6,
};

/** Speed numbers that differ between the modes. */
export interface SpeedTuning {
  softCap: number;
  softCapDrag: number;
  vMax: number;
  drag: number;
  rolling: number;
  pedalForce: number;
  pedalTopSpeed: number;
  /** Boost and tricks are allowed. */
  arcade: boolean;
  /** Seconds added for a reset to the course. */
  resetPenalty: number;
  /** Dry grip in g (cornering and braking share it). */
  grip: number;
}

/**
 * Race: real downhill speeds. About 40-45 km/h on average and 65-70 km/h at the top. Pedalling helps only below
 * about 11 m/s (out of the start hut and on flat parts).
 */
export const RACE_SPEED: SpeedTuning = {
  softCap: 18.8,
  softCapDrag: 0.11,
  vMax: 25,
  drag: 0.011,
  rolling: 0.9,
  pedalForce: 5.5,
  pedalTopSpeed: 11,
  arcade: false,
  resetPenalty: 5,
  grip: 0.9,
};

/** Head-to-head keeps the faster arcade speeds and the boost. */
export const H2H_SPEED: SpeedTuning = {
  softCap: TUNING.softCap,
  softCapDrag: TUNING.softCapDrag,
  vMax: TUNING.vMax,
  drag: TUNING.drag,
  rolling: TUNING.rolling,
  pedalForce: TUNING.pedalForce,
  pedalTopSpeed: TUNING.pedalTopSpeed,
  arcade: true,
  resetPenalty: 0,
  // Arcade grip: the old turn rates at the old speeds.
  grip: 1.5,
};

export function speedTuning(mode: GameMode): SpeedTuning {
  return mode === 'race' ? RACE_SPEED : H2H_SPEED;
}
