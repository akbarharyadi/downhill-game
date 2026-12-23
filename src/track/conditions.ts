import { Rng } from '../util/rng';
import type { SurfaceKind } from './sections/types';

/** Track conditions: dry, damp, or wet (rain). */
export type Condition = 'dry' | 'damp' | 'wet';
export const CONDITIONS: readonly Condition[] = ['dry', 'damp', 'wet'];

/** The menu choice: the seed's own condition, or a fixed one. */
export type ConditionChoice = 'auto' | Condition;

/**
 * The condition of a seed: about one track in three is damp. Its own Rng stream. A seed never gives wet: wet comes from
 * the menu, the weekend forecast, a room or a challenge link. (A seed that gave wet would change the own condition of
 * tracks that already have records.)
 */
export function seededCondition(seed: number): Condition {
  return new Rng((seed ^ 0xc0d17105) >>> 0).chance(0.35) ? 'damp' : 'dry';
}

export function resolveCondition(seed: number, choice: ConditionChoice | undefined): Condition {
  return choice === 'dry' || choice === 'damp' || choice === 'wet' ? choice : seededCondition(seed);
}

export function isCondition(v: unknown): v is Condition {
  return v === 'dry' || v === 'damp' || v === 'wet';
}

export function isConditionChoice(v: unknown): v is ConditionChoice {
  return v === 'auto' || isCondition(v);
}

/**
 * Grip factor by condition and surface (times the dry grip of the mode). Dry: loose dust over hard ground, roots and
 * rock a little slick. Damp: the loam is tacky (more grip), roots, rock and wood are slick. Wet (rain): the loam turns
 * to slippery mud, and roots, rock and wood have the least grip of all.
 */
export const SURFACE_GRIP: Record<Condition, Record<SurfaceKind, number>> = {
  dry: { loam: 1, roots: 0.9, rock: 0.94, wood: 0.92, gravel: 0.86, loose: 0.9 },
  damp: { loam: 1.07, roots: 0.66, rock: 0.74, wood: 0.6, gravel: 0.88, loose: 0.95 },
  wet: { loam: 0.86, roots: 0.54, rock: 0.62, wood: 0.5, gravel: 0.8, loose: 0.78 },
};

/**
 * Extra rolling resistance of the condition by surface (m/s²), on top of the rolling of the surface itself. Mud sucks at
 * the tyres in the wet; dry and damp ground add nothing.
 */
export const CONDITION_ROLLING: Record<Condition, Record<SurfaceKind, number>> = {
  dry: { loam: 0, roots: 0, rock: 0, wood: 0, gravel: 0, loose: 0 },
  damp: { loam: 0, roots: 0, rock: 0, wood: 0, gravel: 0, loose: 0 },
  wet: { loam: 0.32, roots: 0.15, rock: 0.1, wood: 0, gravel: 0.1, loose: 0.45 },
};

/**
 * Track wear (0..1, runs ridden in the weekend) in the wet: the riding line turns into mud ruts. At full wear the loam
 * has this much less grip, this much more rolling resistance (m/s²), and the rut is this much deeper (m).
 */
export const WEAR = { grip: 0.05, rolling: 0.12, rutDepth: 0.07 };

export function surfaceGrip(c: Condition, s: SurfaceKind): number {
  return SURFACE_GRIP[c][s];
}

export function conditionLabel(c: Condition): string {
  return c === 'damp' ? 'Damp' : c === 'wet' ? 'Wet' : 'Dry';
}
