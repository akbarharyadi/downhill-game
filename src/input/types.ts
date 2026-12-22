/** One frame of rider controls, from keyboard, gamepad, touch or the AI. */
export interface RiderInput {
  /** -1 (left) .. 1 (right) */
  steer: number;
  /** 0..1 pedal (forward) */
  pedal: number;
  /** 0..1 brake (back) */
  brake: number;
  /** -1 (nose down / front flip) .. 1 (nose up / back flip) in the air */
  pitch: number;
  jump: boolean;
  boost: boolean;
  flip: boolean;
  spin: boolean;
  grab: boolean;
  reset: boolean;
  /** Shove another rider (a sideways lunge). */
  shove: boolean;
  /** Shove side: -1 left, 1 right, 0 toward the nearest rider in reach. */
  shoveDir: number;
}

export function emptyInput(): RiderInput {
  return { steer: 0, pedal: 0, brake: 0, pitch: 0, jump: false, boost: false, flip: false, spin: false, grab: false, reset: false, shove: false, shoveDir: 0 };
}
