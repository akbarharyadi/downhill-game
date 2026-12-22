import { TUNING } from '../physics/tuning';
import { BN, CRASH, Ragdoll, RN, type CrashKind, type CrashStart } from './ragdoll';
export { crashKindOf } from './ragdoll';
import { claimRagdoll, currentMotionQuality, motionWorld, releaseRagdoll } from './world';

/**
 * What a crash shows at one moment: the rider's joint points and the bike's points (world space), and the get-up
 * progress (0 while the ragdoll lies, then up to 1 when the rider is standing by the bike). A replay records these
 * frames, so a replayed crash looks the same without running the ragdoll again.
 */
export interface CrashFrame {
  rider: Float32Array;
  bike: Float32Array;
  getup: number;
  kind: CrashKind;
}

export function emptyCrashFrame(): CrashFrame {
  return { rider: new Float32Array(RN * 3), bike: new Float32Array(BN * 3), getup: 0, kind: CRASH.unknown };
}

/** Estimated tumble time of the race simulation for a crash at `speed` (the same rule as BikeSim.crash). */
export function crashDuration(speed: number): number {
  return Math.min(TUNING.crashTimeMax, Math.max(TUNING.crashTimeMin, TUNING.crashTimeMin + speed / TUNING.crashSpeedTime));
}

/**
 * The ragdoll of one rider's crash: starts it, runs it until the get-up, then holds the last pose while the get-up
 * clip plays. One per rider view. A ragdoll runs only when the budget of the quality level allows it (see
 * world.ts); otherwise the view keeps the simple canned tumble.
 */
export class CrashMotion {
  private rag: Ragdoll | null = null;
  private claimed = false;
  readonly frame = emptyCrashFrame();
  /** A crash is being shown by the ragdoll (or by recorded frames). */
  active = false;
  /** Estimated crash length and the time the get-up starts (s). */
  total = 1.5;
  getupAt = 1;
  /** Recorded frames drive the crash (a replay); the ragdoll is not run. */
  private external = false;

  /** Start the ragdoll. False when there is no ground (menu) or the budget is used up. */
  begin(start: CrashStart, speed: number): boolean {
    this.end();
    const world = motionWorld();
    if (!world || !claimRagdoll()) return false;
    this.claimed = true;
    const q = currentMotionQuality();
    this.rag ??= new Ragdoll(world, { rate: q.rate, iterations: q.iterations });
    // A new track may have a new world: build the ragdoll again when it changed.
    if (this.rag.world !== world) this.rag = new Ragdoll(world, { rate: q.rate, iterations: q.iterations });
    this.rag.start(start);
    this.total = crashDuration(speed);
    // The get-up takes the last 45 % of the crash (0.45 to 1 s); the ragdoll the rest.
    const up = Math.min(1, Math.max(0.45, this.total * 0.45));
    this.getupAt = this.total - up;
    this.frame.kind = start.kind;
    this.frame.getup = 0;
    this.rag.read(this.frame.rider, this.frame.bike);
    this.active = true;
    this.external = false;
    return true;
  }

  /** Advance to crash time `t` (s since the crash) with the race simulation's position (x, z) as the leash. */
  update(dt: number, t: number, x: number, z: number) {
    if (!this.active || this.external || !this.rag) return;
    if (t < this.getupAt) {
      this.rag.setLeash(x, z);
      this.rag.update(dt);
      if (!this.rag.finite()) {
        // Never expected (see ragdoll.test.ts); the view falls back to the canned tumble.
        this.end();
        return;
      }
      this.rag.read(this.frame.rider, this.frame.bike);
      this.frame.getup = 0;
    } else {
      // The ragdoll stops at the get-up; its last pose is the start of the clip.
      this.frame.getup = Math.min(1, (t - this.getupAt) / Math.max(0.2, this.total - this.getupAt));
      this.release();
    }
  }

  /** Show a recorded frame (replay). */
  setExternal(f: CrashFrame) {
    if (!this.external) this.end();
    this.external = true;
    this.active = true;
    this.frame.rider.set(f.rider);
    this.frame.bike.set(f.bike);
    this.frame.getup = f.getup;
    this.frame.kind = f.kind;
  }

  private release() {
    if (this.claimed) {
      releaseRagdoll();
      this.claimed = false;
    }
  }

  end() {
    this.release();
    this.active = false;
    this.external = false;
  }
}
