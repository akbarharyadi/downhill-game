import type { SectionDef, SectionKind } from './types';

/**
 * The section library. Lengths and gradients come from real downhill courses: about 2 km and 500 m of drop, built from
 * short named sections. The drop follows the course length (an average gradient of 17 to 18.5 %).
 */
export const SECTIONS: Record<SectionKind, SectionDef> = {
  start: { kind: 'start', pace: 'edge', len: [150, 170], grad: [0.17, 0.21], turns: { amp: [0.1, 0.2], wave: [160, 220], noise: false }, bank: 1, roots: 0.3, stones: 0.4 },
  fastOpen: { kind: 'fastOpen', pace: 'fast', len: [190, 280], grad: [0.17, 0.22], turns: { amp: [0.3, 0.45], wave: [170, 240], noise: false }, bank: 1, roots: 0.35, stones: 0.6 },
  woodsTech: { kind: 'woodsTech', pace: 'tech', len: [150, 230], grad: [0.17, 0.23], turns: { amp: [0.32, 0.42], wave: [60, 80], noise: true }, bank: -0.35, roots: 2.6, stones: 1.1 },
  rockGarden: { kind: 'rockGarden', pace: 'tech', len: [70, 110], grad: [0.22, 0.28], turns: { amp: [0.1, 0.2], wave: [90, 130], noise: true }, bank: 0.6, roots: 0.4, stones: 1.4 },
  chute: { kind: 'chute', pace: 'tech', len: [150, 180], grad: [0.24, 0.3], turns: { amp: [0.03, 0.06], wave: [150, 200], noise: false }, bank: 0.4, roots: 0.8, stones: 0.8, fork: { kind: 'chute', chance: 1 } },
  bermSeries: { kind: 'bermSeries', pace: 'fast', len: [180, 260], grad: [0.15, 0.2], turns: { amp: [0.42, 0.5], wave: [78, 95], noise: false }, bank: 1, roots: 0.3, stones: 0.4 },
  flatTurns: { kind: 'flatTurns', pace: 'tech', len: [120, 170], grad: [0.11, 0.15], turns: { amp: [0.38, 0.48], wave: [62, 76], noise: false }, bank: 0.15, roots: 1.2, stones: 0.8 },
  drop: { kind: 'drop', pace: 'tech', len: [140, 170], grad: [0.2, 0.25], turns: { amp: [0.03, 0.06], wave: [150, 200], noise: false }, bank: 0.4, roots: 0.6, stones: 0.8, fork: { kind: 'drop', chance: 1 } },
  roadGap: { kind: 'roadGap', pace: 'fast', len: [140, 170], grad: [0.17, 0.21], turns: { amp: [0.03, 0.06], wave: [150, 200], noise: false }, bank: 0.4, roots: 0.4, stones: 0.5, fork: { kind: 'road', chance: 1 } },
  woodFeature: { kind: 'woodFeature', pace: 'tech', len: [100, 130], grad: [0.15, 0.19], turns: { amp: [0.03, 0.06], wave: [150, 200], noise: false }, bank: 0.4, roots: 0.8, stones: 0.5 },
  compression: { kind: 'compression', pace: 'fast', len: [100, 130], grad: [0.18, 0.22], turns: { amp: [0.06, 0.12], wave: [140, 190], noise: false }, bank: 0.8, roots: 0.4, stones: 0.5 },
  finishJump: { kind: 'finishJump', pace: 'edge', len: [200, 200], grad: [0.12, 0.12], turns: { amp: [0.05, 0.1], wave: [150, 200], noise: false }, bank: 1, roots: 0.1, stones: 0.2 },
};

/** Fast sections and technical sections for the pacing (fast, tech, fast ...). */
export const FAST_KINDS: SectionKind[] = ['fastOpen', 'bermSeries', 'roadGap', 'compression'];
export const TECH_KINDS: SectionKind[] = ['woodsTech', 'rockGarden', 'chute', 'drop', 'flatTurns', 'woodFeature'];
