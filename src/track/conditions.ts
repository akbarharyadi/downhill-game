import { Rng } from '../util/rng';
import type { SurfaceKind } from './sections/types';

/** Track conditions. Wet comes later. */
export type Condition = 'dry' | 'damp';
export const CONDITIONS: readonly Condition[] = ['dry', 'damp'];

/** The menu choice: the seed's own condition, or a fixed one. */
export type ConditionChoice = 'auto' | Condition;

/** The condition of a seed: about one track in three is damp. Its own Rng stream. */
export function seededCondition(seed: number): Condition {
  return new Rng((seed ^ 0xc0d17105) >>> 0).chance(0.35) ? 'damp' : 'dry';
}

export function resolveCondition(seed: number, choice: ConditionChoice | undefined): Condition {
  return choice === 'dry' || choice === 'damp' ? choice : seededCondition(seed);
}

export function isCondition(v: unknown): v is Condition {
  return v === 'dry' || v === 'damp';
}

/**
 * Grip factor by condition and surface (times the dry grip of the mode). Dry: loose dust over hard ground, roots and
 * rock a little slick. Damp: the loam is tacky (more grip), roots, rock and wood are slick.
 */
export const SURFACE_GRIP: Record<Condition, Record<SurfaceKind, number>> = {
  dry: { loam: 1, roots: 0.9, rock: 0.94, wood: 0.92, gravel: 0.86, loose: 0.9 },
  damp: { loam: 1.07, roots: 0.66, rock: 0.74, wood: 0.6, gravel: 0.88, loose: 0.95 },
};

export function surfaceGrip(c: Condition, s: SurfaceKind): number {
  return SURFACE_GRIP[c][s];
}

export function conditionLabel(c: Condition): string {
  return c === 'damp' ? 'Damp' : 'Dry';
}
