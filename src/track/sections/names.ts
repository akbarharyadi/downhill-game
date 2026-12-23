import { Rng } from '../../util/rng';
import type { SectionKind } from './types';

/**
 * Section names from the seed, with an original word list. Each track gets its own names, and the same seed always
 * gives the same names. A name is never used twice on one track.
 */
const OWNERS = ['Crow', 'Miller', 'Badger', 'Heron', 'Tinker', 'Fletcher', 'Raven', 'Otter', 'Weaver', 'Hollis', 'Marten', 'Bramble'];

const WORDS: Record<SectionKind, { first: string[]; second: string[]; solo: string[] }> = {
  start: { first: [], second: [], solo: ['Start Ramp', 'The Hut Ramp', 'Gate Run'] },
  fastOpen: {
    first: ['Meadow', 'Ridge', 'Pasture', 'Skyline', 'Long', 'Open', 'Hay', 'Windy'],
    second: ['Doubles', 'Rollers', 'Straight', 'Sprint', 'Highway', 'Runway'],
    solo: ['The Freeway', 'Top Speed', 'The Long Run'],
  },
  woodsTech: {
    first: ['Root', 'Tangle', 'Snake', 'Knot', 'Gnarl', 'Fern', 'Moss', 'Spider'],
    second: ['Garden', 'Hollow', 'Maze', 'Thicket', 'Wood', 'Alley'],
    solo: ['The Tangle', 'Dark Wood', 'The Rootball'],
  },
  rockGarden: {
    first: ['Boulder', 'Scree', 'Granite', 'Flint', 'Shale', 'Anvil', 'Knuckle', 'Molar'],
    second: ['Garden', 'Field', 'Steps', 'Yard', 'Stairs', 'Rubble'],
    solo: ['The Quarry', 'Babyheads', 'The Grinder'],
  },
  chute: {
    first: ['Black', 'Long', 'Deep', 'Grey', 'Narrow', 'Steep'],
    second: ['Chute', 'Slot', 'Funnel', 'Gully', 'Plunge', 'Shaft'],
    solo: ['The Chute', 'The Elevator', 'The Plunge'],
  },
  bermSeries: {
    first: ['Bowl', 'Carousel', 'Ribbon', 'Swallow', 'Corkscrew', 'Rally'],
    second: ['Berms', 'Turns', 'Esses', 'Bends', 'Slalom'],
    solo: ['The Slalom', 'The Esses', 'The Carousel'],
  },
  flatTurns: {
    first: ['Pedal', 'Flat', 'Mill', 'Crank', 'Saw', 'Bog'],
    second: ['Turns', 'Grind', 'Bends', 'Corners', 'Crawl'],
    solo: ['The Grind', 'Flat Out', 'The Pedal Section'],
  },
  drop: {
    first: OWNERS,
    second: ['Ledge', 'Leap', 'Step', 'Shelf', 'Drop', 'Lip'],
    solo: ['The Ledge', 'Leap of Faith', 'The Step-Down'],
  },
  roadGap: {
    first: ['Logging', 'Fire', 'Quarry', 'Forest', 'Mill', 'Timber'],
    second: ['Road Gap'],
    solo: ['Road Gap', 'The Road Gap'],
  },
  woodFeature: {
    first: ['Creek', 'Ladder', 'Plank', 'Beaver', 'Trestle', 'Hollow'],
    second: ['Bridge', 'Boardwalk', 'Crossing', 'Ladder'],
    solo: ['The Boardwalk', 'Ladder Bridge', 'The Trestle'],
  },
  compression: {
    first: ['Sump', 'Bucket', 'Hollow', 'Bottom', 'Basin'],
    second: ['Compression', 'Dip', 'Bowl', 'G-Out'],
    solo: ['The G-Out', 'The Sump', 'The Bowl'],
  },
  finishJump: { first: [], second: [], solo: ['Finish Jump', 'Arena Jump', 'The Last Leap'] },
};

export class SectionNamer {
  private rng: Rng;
  private used = new Set<string>();
  constructor(seed: number) {
    this.rng = new Rng((seed ^ 0x4e414d45) >>> 0);
  }

  name(kind: SectionKind): string {
    const w = WORDS[kind];
    for (let k = 0; k < 12; k++) {
      let n: string;
      const pickSolo = !w.first.length || this.rng.chance(0.25);
      if (pickSolo) n = w.solo[Math.floor(this.rng.next() * w.solo.length)];
      else {
        const a = w.first[Math.floor(this.rng.next() * w.first.length)];
        const b = w.second[Math.floor(this.rng.next() * w.second.length)];
        n = kind === 'drop' ? `${a}'s ${b}` : kind === 'chute' && this.rng.chance(0.5) ? `The ${a} ${b}` : `${a} ${b}`;
      }
      if (!this.used.has(n)) {
        this.used.add(n);
        return n;
      }
    }
    // Every choice was taken: number the name.
    const base = w.solo[0];
    let i = 2;
    while (this.used.has(`${base} ${i}`)) i++;
    this.used.add(`${base} ${i}`);
    return `${base} ${i}`;
  }
}
