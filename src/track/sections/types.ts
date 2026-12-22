/**
 * Types of the section-based track generator. A track is a list of named sections (a rock garden, a chute, a berm
 * series ...). Some sections split the corridor into an A-line (faster, riskier) and a B-line (slower, safer).
 */

export type SectionKind =
  | 'start'
  | 'fastOpen'
  | 'woodsTech'
  | 'rockGarden'
  | 'chute'
  | 'bermSeries'
  | 'flatTurns'
  | 'drop'
  | 'roadGap'
  | 'woodFeature'
  | 'compression'
  | 'finishJump';

/** Pacing class: the sequence alternates fast and technical sections. */
export type Pace = 'fast' | 'tech' | 'edge';

/** The A-line feature of a fork: a step-down drop, a gap over a forest road, or a straight steep chute. */
export type ForkKind = 'drop' | 'road' | 'chute';

/** Ground under the wheels, for the grip of the conditions (see conditions.ts). */
export type SurfaceKind = 'loam' | 'roots' | 'rock' | 'wood' | 'gravel' | 'loose';

export interface SectionDef {
  kind: SectionKind;
  pace: Pace;
  /** Length range (m). */
  len: [number, number];
  /** Base gradient range (drop per metre). */
  grad: [number, number];
  /** Turns: amplitude (rad) and wavelength (m) of the heading swing; `noise` makes it irregular (woods) instead of a rhythm (berms). */
  turns: { amp: [number, number]; wave: [number, number]; noise: boolean };
  /** Bank factor: 1 for berms, near 0 for flat turns, negative for off-camber turns. */
  bank: number;
  /** Density multipliers of roots and loose stones. */
  roots: number;
  stones: number;
  /** Chance that the section has an A/B fork, and its kind. */
  fork?: { kind: ForkKind; chance: number };
}

/** A placed section on the track. */
export interface Section {
  kind: SectionKind;
  name: string;
  s0: number;
  s1: number;
  /** Base gradient of the section. */
  grad: number;
  pace: Pace;
  /** Index into Track.forks, or -1. */
  fork: number;
}

/**
 * A fork: the corridor splits into an A-line and a B-line and joins again. Both lines are lanes of the corridor at
 * lateral offsets; tape runs on the divider between them.
 */
export interface Fork {
  kind: ForkKind;
  /** Where the split starts and where the lines are one again (track s). */
  s0: number;
  s1: number;
  /** Length of the split and of the join (m). */
  ramp: number;
  /** Side of the A-line: -1 left, 1 right. */
  aSide: -1 | 1;
  /** Offset of each lane centre from the track centre at full split (m). */
  sep: number;
  /** Half width of a lane (m). */
  lane: number;
  /** A-line: the feature (drop edge, kicker lip, chute top) and how far below the base it takes the rider (m). */
  featS: number;
  aDrop: number;
  /** A-line chute: its length (m). */
  chuteLen: number;
  /** B-line: height above the base (a traverse, m) and how far it swings out to the side (m). */
  bRise: number;
  bWiggle: number;
  /** Number of swings of the B-line. */
  bSwings: number;
  /** Road gap: the road centre and the road width (m). */
  roadS: number;
  roadW: number;
  /** Index of the section. */
  section: number;
  /** Index of the A-line kicker in Track.kickers, or -1. */
  kicker: number;
}

/** A wooden bridge over a gully, with a ladder drop off its end. */
export interface Bridge {
  s0: number;
  s1: number;
  d: number;
  width: number;
  /** Deck height above the profile without the gully (m). */
  deck: number;
}

/** A dip of the ground across the corridor: a gully under a bridge, or a forest road. */
export interface Dip {
  s0: number;
  /** End of the way down, start of the way up, end. */
  s1: number;
  s2: number;
  s3: number;
  depth: number;
  kind: 'gully' | 'road';
}

/** Which line a rider takes in a fork. */
export type Line = 'A' | 'B';
