import { Track } from '../track/track';
import { simulateField, type FieldJob, type FieldResult } from './field';

/** Web worker: the AI runs of a weekend session (see field.ts), off the main thread. One result message per rider. */
let track: Track | null = null;
self.onmessage = (e: MessageEvent<{ seed: number; jobs: FieldJob[]; token: number }>) => {
  const { seed, jobs, token } = e.data;
  const post = (m: { token: number; result?: FieldResult; done?: boolean; error?: string }) => (self as unknown as Worker).postMessage(m);
  try {
    if (!track || track.seed !== seed >>> 0) track = new Track(seed);
    for (const j of jobs) post({ token, result: simulateField(seed, [j], track)[0] });
    post({ token, done: true });
  } catch (err) {
    post({ token, error: String(err), done: true });
  }
};
