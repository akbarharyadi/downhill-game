import type { Track } from '../track/track';
import type { RagObstacle, RagWorld } from './ragdoll';

/** What the crash ragdolls cost at a quality level. Phones run fewer and cheaper ragdolls. */
export interface MotionQuality {
  /** Ragdoll steps per second and constraint passes per step. */
  rate: number;
  iterations: number;
  /** Ragdolls that may run at the same time, and how far from the camera (m) a crash still gets one. */
  maxActive: number;
  range: number;
  /** Jersey flap and goggle strap in the vertex shader. */
  cloth: boolean;
}

export function motionQuality(level: string): MotionQuality {
  if (level === 'mobile') return { rate: 60, iterations: 6, maxActive: 2, range: 45, cloth: false };
  if (level === 'low') return { rate: 60, iterations: 6, maxActive: 2, range: 60, cloth: false };
  if (level === 'medium') return { rate: 120, iterations: 5, maxActive: 3, range: 90, cloth: true };
  return { rate: 120, iterations: 6, maxActive: 4, range: 140, cloth: true };
}

let world: RagWorld | null = null;
let quality: () => string = () => 'high';
/** Ragdolls running now (all riders). */
let active = 0;

/**
 * The ground and the obstacles of the current track for the crash ragdolls. The ragdoll sees the physics surface with
 * its roots and stones (what the wheels ride on), the tree trunks as tall capsules and the rocks as half-buried spheres.
 */
export function setMotionTrack(track: Track | null, level?: () => string) {
  if (level) quality = level;
  if (!track) {
    world = null;
    return;
  }
  let hint = 0;
  world = {
    height(x, z) {
      const sf = track.surface(x, z, hint);
      hint = sf.idx;
      return sf.h;
    },
    near(x, z, r): RagObstacle[] {
      const out: RagObstacle[] = [];
      for (const o of track.obstacles) {
        const dx = o.x - x;
        const dz = o.z - z;
        if (dx * dx + dz * dz > (r + o.r) * (r + o.r)) continue;
        if (o.kind === 'tree') out.push({ x: o.x, y: o.y, z: o.z, r: Math.max(0.12, o.r * 0.75), h: 7 });
        else out.push({ x: o.x, y: o.y, z: o.z, r: Math.max(0.2, o.r * 0.8), h: 0 });
      }
      return out;
    },
  };
}

export function motionWorld(): RagWorld | null {
  return world;
}

export function currentMotionQuality(): MotionQuality {
  return motionQuality(quality());
}

/** Take a ragdoll slot; false when the budget is used up. */
export function claimRagdoll(): boolean {
  if (active >= currentMotionQuality().maxActive) return false;
  active++;
  return true;
}

export function releaseRagdoll() {
  active = Math.max(0, active - 1);
}

export function ragdollsActive(): number {
  return active;
}
