import { referenceTime } from './reference';

/** Web worker: the AI reference time of a seed (see reference.ts), off the main thread. */
self.onmessage = (e: MessageEvent<{ seed: number }>) => {
  let time: number | null = null;
  try {
    time = referenceTime(e.data.seed);
  } catch {
    time = null;
  }
  (self as unknown as Worker).postMessage({ seed: e.data.seed, time });
};
