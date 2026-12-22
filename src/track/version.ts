/**
 * The track generator version. Bump it with every change that makes a seed build a different track (sections,
 * features, forks, the length or the drop of the course). Stored records, ghosts, daily results and challenge links
 * carry it: data of another version is ignored, so an old ghost never rides a new track.
 * `determinism.test.ts` holds golden track hashes: a generator change fails there until this number goes up.
 */
export const TRACK_GEN = 2;
