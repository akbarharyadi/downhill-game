import type { Track } from '../track/track';
import type { RaceCourse } from '../race/course';

/**
 * Where the venue stands along a track (track s, metres). The world (tape), the venue (fences, arches, flags) and the
 * crowd plan all read these zones, so the tape never runs where a fence or a barrier stands, and the crowd stands behind
 * the fence. Everything derives from the track and the course, so the same seed gives the same layout.
 */
export interface Zone {
  a: number;
  b: number;
}

/** Venue start: the hut from 4.2 m behind the line to 0.9 m in front of it. */
export const START_HUT = { back: 4.3, front: 0.9 };
/** Finish arena (finish-line local z): barriers from -9 m to +20.5 m. */
export const ARENA = { back: 9.4, front: 21.2, halfWidth: 5.6 };
/** Distance from the bench edge to the fence line, and to the first row of spectators. */
export const FENCE_OFFSET = 1.7;
export const CROWD_OFFSET = 2.7;

export interface VenueZones {
  /** Orange mesh fence along both sides. */
  fences: Zone[];
  /** No tape here (a fence or the arena barriers stand instead). */
  noTape: Zone[];
  /** The finish arena. */
  arena: Zone;
  /** Split arch positions. */
  splits: number[];
}

export function venueZones(tr: Track, course: RaceCourse): VenueZones {
  const s0 = tr.startS;
  const f = tr.finishS;
  const fences: Zone[] = [{ a: s0 - 10, b: s0 + 16 }];
  for (const s of course.splits) fences.push({ a: s - 12, b: s + 12 });
  // The run-in to the finish: fence on both sides in front of the arena.
  fences.push({ a: f - 46, b: f - ARENA.back - 1 });
  const arena = { a: f - ARENA.back - 1, b: f + ARENA.front + 1 };
  return { fences, noTape: [...fences, arena], arena, splits: course.splits };
}

export function inZone(zones: Zone[], s: number, pad = 0): boolean {
  for (const z of zones) if (s > z.a - pad && s < z.b + pad) return true;
  return false;
}
