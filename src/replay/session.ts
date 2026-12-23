import type { RiderPose } from '../physics/bike';
import type { GhostRun } from '../race/ghost';
import type { RiderView } from '../render/riderView';
import { ReplayRecorder, type RecordedCamera, type ReplayData } from './buffer';
import { ReplayMode, sourceFromGhost, sourcesFromData, type ReplayHost } from './replay';

/** A rider of the run as the game has it (the parts the recorder reads). */
export interface SessionRider {
  id: string;
  name: string;
  slot: number;
  kind: 'local' | 'ai' | 'remote';
  view: RiderView;
  pose: RiderPose;
}

/**
 * The replays of a game: records the current run (every rider, 30 samples a second, see buffer.ts), keeps the last
 * finished run in memory (about 1 MB) and opens the replay player for it, or for a challenge ghost.
 */
export class ReplaySession {
  private rec: ReplayRecorder | null = null;
  /** The last recorded run (kept until the next run starts). */
  data: ReplayData | null = null;
  player: ReplayMode | null = null;

  start(seed: number, mode: string) {
    this.close();
    this.rec = new ReplayRecorder(seed, mode);
    this.data = null;
  }

  /** Call every frame of the run after the rider views are updated. `ghosts`: the riders are drawn as ghosts (Race). */
  capture(t: number, riders: SessionRider[], camera: RecordedCamera, ghosts: boolean) {
    const r = this.rec;
    if (!r || !r.due(t)) return;
    for (const x of riders) {
      r.add(
        { id: x.id, name: x.name, slot: x.slot, ghost: ghosts && x.kind !== 'local', local: x.kind === 'local' },
        x.pose,
        x.view.bikeRig?.state ?? null,
        x.view.crashFrame(),
        x.kind === 'local' ? camera : null,
      );
    }
    r.done();
  }

  /** The run is over: keep its recording. */
  stop() {
    if (!this.rec) return;
    if (this.rec.samples > 2) this.data = this.rec.finish();
    this.rec = null;
  }

  get recording() {
    return this.rec !== null;
  }

  get active() {
    return this.player !== null;
  }

  /** Open the player for the last run, or for a ghost (a challenge link). */
  open(host: ReplayHost, ghost?: GhostRun | null): boolean {
    this.close();
    const onExit = host.onExit;
    const h: ReplayHost = {
      ...host,
      onExit: () => {
        this.player = null;
        onExit();
      },
    };
    if (ghost) {
      try {
        this.player = new ReplayMode(h, [sourceFromGhost(ghost)]);
      } catch (err) {
        console.warn('[downhill] the ghost cannot be replayed', err);
        return false;
      }
      return true;
    }
    if (!this.data) return false;
    const local = this.data.riders.find((r) => r.info.local);
    this.player = new ReplayMode(h, sourcesFromData(this.data), local?.info.id);
    return true;
  }

  frame(dt: number) {
    this.player?.frame(dt);
  }

  close() {
    if (!this.player) return;
    const p = this.player;
    this.player = null;
    p.exit();
  }

  /** Debug: drop the recorded crash frames, so the replay runs the ragdoll live (as for a ghost). */
  stripCrashFrames() {
    for (const r of this.data?.riders ?? []) r.crashes = new Uint8Array(0);
  }

  debug() {
    return {
      recording: this.recording,
      samples: this.rec?.samples ?? 0,
      bytes: this.rec?.bytes ?? (this.data ? this.data.riders.reduce((n, r) => n + r.samples.byteLength + r.crashes.byteLength, 0) : 0),
      riders: this.data?.riders.length ?? 0,
      player: this.player?.debug() ?? null,
    };
  }
}
