import { referenceTime } from './reference';
import type { Condition } from '../track/conditions';

/** Web worker: the AI reference time of a seed (see reference.ts), off the main thread. */
self.onmessage = (e: MessageEvent<{ seed: number; cond?: Condition }>) => {
  let time: number | null = null;
  try {
    time = referenceTime(e.data.seed, 420, 4, e.data.cond);
  } catch {
    time = null;
  }
  (self as unknown as Worker).postMessage({ seed: e.data.seed, time });
};
