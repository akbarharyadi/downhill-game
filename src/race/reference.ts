import { Track } from '../track/track';
import { BikeSim } from '../physics/bike';
import { AiController, aiSetup, makeAiProfiles } from '../ai/ai';
import type { Condition } from '../track/conditions';

/**
 * The finish time (s, penalties in it) of the fastest AI profile on a seed in Race, from a headless run of the same
 * simulation the AI riders use. The host takes 0.75 of it as the least time a rider of a room can believably have
 * (an honest run is about 3 to 3.5 minutes on 2.1 to 2.5 km; a cheat cannot be far under what the AI can do). Returns null when no
 * profile finishes within `maxT` seconds.
 */
export function referenceTime(seed: number, maxT = 420, count = 4, cond?: Condition): number | null {
  const tr = new Track(seed, cond);
  let best: number | null = null;
  for (const profile of makeAiProfiles(seed, count)) {
    const sim = new BikeSim(tr, 'race');
    sim.setup = aiSetup(profile, tr);
    sim.lane = 0;
    sim.placeAt(tr.startS, 0, 0);
    const ai = new AiController(tr, sim, profile);
    ai.selfId = 'ref';
    ai.others = [];
    const dt = 1 / 120;
    let t = 0;
    let finish = -1;
    while (t < (best ?? maxT) && finish < 0) {
      sim.step(ai.update(dt), dt, false);
      for (const e of sim.events) if (e.type === 'finish') finish = t + sim.penalty;
      sim.events.length = 0;
      t += dt;
    }
    if (finish >= 0 && (best === null || finish < best)) best = finish;
  }
  return best;
}
