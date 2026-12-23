import { Track } from '../track/track';
import { BikeSim, emptyPose } from '../physics/bike';
import { AiController, aiSetup, type AiProfile } from '../ai/ai';
import { setupCode } from '../physics/setup';
import type { Condition } from '../track/conditions';
import { raceCourse } from './course';
import { GhostRecorder, type GhostRun } from './ghost';

/** One AI run to simulate: who, with which numbers, on which ground. */
export interface FieldJob {
  id: string;
  name: string;
  profile: AiProfile;
  cond: Condition;
  wear: number;
  /** Rain strength (0..1, wet only; left out: 1). */
  rain?: number;
  /** Record a ghost of this run (the hot-seat ghost of the final). */
  ghost?: boolean;
}

export interface FieldResult {
  id: string;
  /** Finish time with penalties (s), or null when the rider did not finish in time. */
  time: number | null;
  /** Split times (s), -1 where not crossed. */
  splits: number[];
  /** The setup the rider chose. */
  su: string;
  ghost?: GhostRun;
}

/** The longest run (s) that the field simulation waits for. */
const MAX_T = 480;

/**
 * Simulate the AI runs of a session with the same simulation as the AI riders in the game (120 steps a second), each
 * on its own condition and wear. Deterministic: the same jobs give the same times on every machine.
 */
export function simulateField(seed: number, jobs: FieldJob[], track?: Track): FieldResult[] {
  const tr = track ?? new Track(seed);
  const course = raceCourse(tr);
  const out: FieldResult[] = [];
  const cond0 = tr.condition;
  const wear0 = tr.wear;
  const rain0 = tr.rain;
  for (const j of jobs) {
    tr.condition = j.cond;
    tr.wear = j.wear;
    tr.rain = j.rain ?? 1;
    const sim = new BikeSim(tr, 'race');
    sim.setup = aiSetup(j.profile, tr);
    sim.lane = 0;
    sim.placeAt(tr.startS, 0, 0);
    const ai = new AiController(tr, sim, j.profile);
    ai.selfId = j.id;
    ai.others = [];
    const rec = j.ghost ? new GhostRecorder(10) : null;
    const pose = emptyPose();
    const splits = course.splits.map(() => -1);
    let next = 0;
    const dt = 1 / 120;
    let t = 0;
    let finish: number | null = null;
    while (t < MAX_T && finish === null) {
      sim.step(ai.update(dt), dt, false);
      t += dt;
      for (const e of sim.events) if (e.type === 'finish') finish = t + sim.penalty;
      sim.events.length = 0;
      while (next < splits.length && sim.s >= course.splits[next]) splits[next++] = t + sim.penalty;
      if (rec) {
        sim.pose(pose);
        rec.push(t, pose);
      }
    }
    const r: FieldResult = { id: j.id, time: finish, splits, su: setupCode(sim.setup) };
    if (rec && finish !== null) r.ghost = rec.finish({ seed: tr.seed, name: j.name, time: finish, splits, trap: 0, ai: true, su: r.su });
    out.push(r);
  }
  tr.condition = cond0;
  tr.wear = wear0;
  tr.rain = rain0;
  return out;
}
