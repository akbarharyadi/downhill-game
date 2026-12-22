/**
 * Dynamic resolution: keeps the frame rate between about 30 and 60 fps by changing the render scale in steps.
 * It looks at windows of frames. A slow window steps the scale down; several fast windows step it up. A step up
 * that is followed by a step down locks the scale for a while, so it does not flip back and forth.
 */
export interface DynResConfig {
  /** Render scales from low to high. */
  steps: number[];
  /** First step (index). */
  start: number;
  /** Window length in seconds. */
  window: number;
  /** Step down below this fps. */
  low: number;
  /** Count as fast above this fps. */
  high: number;
  /** Fast windows in a row before a step up. */
  upAfter: number;
  /** Seconds without a step up after a failed step up. */
  lockout: number;
}

export const DYNRES_MOBILE: DynResConfig = {
  steps: [0.5, 0.6, 0.7, 0.8, 0.9, 1],
  start: 3,
  window: 1.2,
  low: 40,
  high: 56,
  upAfter: 3,
  lockout: 20,
};

export class DynamicResolution {
  index: number;
  private acc = 0;
  private frames = 0;
  private fast = 0;
  private clock = 0;
  private lockUntil = 0;
  private lastUp = -99;
  /** Frames in the last window (fps), for the overlay. */
  fps = 60;

  constructor(readonly cfg: DynResConfig = DYNRES_MOBILE) {
    this.index = Math.min(cfg.steps.length - 1, Math.max(0, cfg.start));
  }

  get scale(): number {
    return this.cfg.steps[this.index];
  }

  /** Forget the window (after a pause, a quality change or a long stall). */
  reset() {
    this.acc = 0;
    this.frames = 0;
    this.fast = 0;
  }

  /** Add one frame (`dt` in seconds). Returns the new scale when it changed, else null. */
  frame(dt: number): number | null {
    // A stall of more than a second (tab in the background, a menu change) is not a measure of the speed.
    if (!(dt > 0) || dt > 1) {
      this.reset();
      return null;
    }
    this.clock += dt;
    this.acc += dt;
    this.frames++;
    if (this.acc < this.cfg.window) return null;
    this.fps = this.frames / this.acc;
    this.acc = 0;
    this.frames = 0;
    const c = this.cfg;
    if (this.fps < c.low && this.index > 0) {
      // A very slow window steps down two steps.
      const down = this.fps < c.low * 0.6 ? 2 : 1;
      this.index = Math.max(0, this.index - down);
      this.fast = 0;
      if (this.clock - this.lastUp < c.window * 4) this.lockUntil = this.clock + c.lockout;
      return this.scale;
    }
    if (this.fps >= c.high) {
      this.fast++;
      if (this.fast >= c.upAfter && this.index < c.steps.length - 1 && this.clock >= this.lockUntil) {
        this.index++;
        this.fast = 0;
        this.lastUp = this.clock;
        return this.scale;
      }
    } else this.fast = 0;
    return null;
  }
}
