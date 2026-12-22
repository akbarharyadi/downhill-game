import type { Track } from '../track/track';

/** Start grid: two riders per row, rows 3 m apart, the back row set a little wider. No two bikes touch. */
export function startSlot(track: Track, slot: number): { s: number; d: number } {
  const row = Math.floor(slot / 2);
  const side = slot % 2 === 0 ? -1 : 1;
  const s = track.startS - row * 3;
  const room = Math.max(0.6, track.halfWidthAt(s) - 0.6);
  const d = side * Math.min(room, 1.0 + (row % 2) * 0.7);
  return { s, d };
}
