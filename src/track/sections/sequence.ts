import { Rng } from '../../util/rng';
import { SECTIONS } from './library';
import type { SectionKind } from './types';

/** One section of the plan, before it is placed on the track. */
export interface SectionPlan {
  kind: SectionKind;
  len: number;
  grad: number;
  /** Heading swing: amplitude (rad, signed for the first turn direction) and wavelength (m). */
  amp: number;
  wave: number;
  noise: boolean;
}

export interface TrackPlan {
  sections: SectionPlan[];
  length: number;
  /** Target total drop of the base profile (m). */
  drop: number;
}

/** Length of the course (start to finish) the generator aims for: 1.8 to 2.6 km. */
export const LENGTH_RANGE: [number, number] = [2150, 2550];
/**
 * Average gradient of the course (total drop over length). The drop follows the length, so a short course is not
 * steeper than a long one: the Race pace (about 40 to 45 km/h on average) depends on this number, not on the drop.
 */
export const AVG_GRADE_RANGE: [number, number] = [0.172, 0.185];
const MAX_LENGTH = 2600;

function shuffle<T>(rng: Rng, a: T[]): T[] {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng.next() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/**
 * The section sequence of a seed. Pure and seeded (one Rng stream): every machine gets the same plan.
 * Pacing alternates fast and technical sections (fast, tech, fast ...); every track has a fast open part, a berm
 * series, woods tech, a rock garden and at least two A/B forks.
 */
export function planSections(seed: number): TrackPlan {
  const rng = new Rng((seed ^ 0x5ec7105) >>> 0);
  const target = rng.range(LENGTH_RANGE[0], LENGTH_RANGE[1]);
  const avgGrade = rng.range(AVG_GRADE_RANGE[0], AVG_GRADE_RANGE[1]);
  const fast: SectionKind[] = ['fastOpen', 'bermSeries'];
  const tech: SectionKind[] = ['woodsTech', 'rockGarden'];
  const firstFork: SectionKind = rng.chance(0.5) ? 'drop' : 'chute';
  tech.push(firstFork);
  if (rng.chance(0.75)) fast.push('roadGap');
  else tech.push(firstFork === 'drop' ? 'chute' : 'drop');
  if (rng.chance(0.7)) tech.push('woodFeature');
  if (rng.chance(0.6)) fast.push('compression');
  if (rng.chance(0.6)) tech.push('flatTurns');
  shuffle(rng, fast);
  shuffle(rng, tech);
  // Extras that fill the course up to the target length.
  const extraFast: SectionKind[] = ['fastOpen', 'bermSeries'];
  const extraTech: SectionKind[] = ['woodsTech', 'rockGarden', 'flatTurns'];

  const pick = (kind: SectionKind): SectionPlan => {
    const d = SECTIONS[kind];
    const amp = rng.range(d.turns.amp[0], d.turns.amp[1]) * (rng.chance(0.5) ? -1 : 1);
    return { kind, len: Math.round(rng.range(d.len[0], d.len[1])), grad: rng.range(d.grad[0], d.grad[1]), amp, wave: rng.range(d.turns.wave[0], d.turns.wave[1]), noise: d.turns.noise };
  };

  const finish = pick('finishJump');
  const out: SectionPlan[] = [pick('start')];
  let total = out[0].len + finish.len;
  const required = () => fast.length + tech.length;
  let useFast = true;
  let guard = 0;
  while (guard++ < 40) {
    const pool = useFast ? fast : tech;
    let kind = pool.shift();
    if (!kind) {
      if (required() > 0) {
        // This pace ran out of required sections: an extra of this pace keeps the rhythm.
        if (total > target) {
          useFast = !useFast;
          continue;
        }
      } else if (total >= target) break;
      const extras = useFast ? extraFast : extraTech;
      const prev = out[out.length - 1].kind;
      const options = extras.filter((k) => k !== prev);
      kind = options[Math.floor(rng.next() * options.length)];
    }
    const p = pick(kind);
    if (total + p.len > MAX_LENGTH - 20 && required() === 0) break;
    out.push(p);
    total += p.len;
    useFast = !useFast;
  }
  out.push(finish);

  // Shorten the longest sections if the course is too long; lengthen if too short.
  let len = out.reduce((a, p) => a + p.len, 0);
  for (let k = 0; k < 6 && (len > MAX_LENGTH || len < LENGTH_RANGE[0]); k++) {
    const f = len > MAX_LENGTH ? (MAX_LENGTH - 30) / len : LENGTH_RANGE[0] / len;
    for (const p of out) if (p.kind !== 'start' && p.kind !== 'finishJump') p.len = Math.round(p.len * f);
    len = out.reduce((a, p) => a + p.len, 0);
  }
  return { sections: out, length: len, drop: Math.round(len * avgGrade) };
}
