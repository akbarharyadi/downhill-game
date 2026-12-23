import { Vector3 } from 'three/webgpu';
import type { AssetLibrary } from '../assets/library';
import type { RiderPose } from '../physics/bike';
import { GhostPlayer, type GhostRun } from '../race/ghost';
import type { ChaseCamera } from '../render/camera';
import { HELMET_LAYER } from '../render/character';
import type { HelmetCamera } from '../render/helmetCam';
import type { Renderer } from '../render/renderer';
import { RiderView } from '../render/riderView';
import { TRACK_STEP, type Track } from '../track/track';
import { clamp, damp } from '../util/math';
import { Director, planCameras } from './broadcast';
import { emptyReplayFrame, RiderTrackReader, type ReplayData, type ReplayFrame, type ReplayRiderInfo } from './buffer';
import { FreeCamera } from './freeCam';
import { ReplayUi } from './replayUi';

/** One rider of a replay: its info and its pose at any time. */
export interface ReplaySource {
  info: ReplayRiderInfo;
  duration: number;
  sample(t: number, out: ReplayFrame): ReplayFrame;
}

/** The riders of a recorded run. */
export function sourcesFromData(d: ReplayData): ReplaySource[] {
  return d.riders.map((r) => {
    const rd = new RiderTrackReader(r.info, r.samples, r.crashes);
    return { info: r.info, duration: rd.duration, sample: (t, out) => rd.sample(t, out) };
  });
}

/**
 * A challenge-link (or stored) ghost as a replay: the ghost has the pose only (2 to 10 samples a second), so the bike
 * parts and a crash run live in the views.
 */
export function sourceFromGhost(run: GhostRun, slot = 4): ReplaySource {
  const g = new GhostPlayer(run);
  return {
    info: { id: `ghost:${run.name}`, name: run.name, slot, ghost: false, local: false },
    duration: g.duration,
    sample(t, out) {
      g.sample(t, out.pose);
      out.pose.ghost = false;
      out.bike = null;
      out.crash = null;
      out.camera = null;
      return out;
    },
  };
}

export type ReplayCamera = 'tv' | 'chase' | 'helmet' | 'chest' | 'free';

/** What the replay needs from the game. */
export interface ReplayHost {
  renderer: Renderer;
  track: Track;
  assets: AssetLibrary;
  chase: ChaseCamera;
  helmet: HelmetCamera;
  /** Hide (true) or show again the game's own riders and ghosts. */
  hideGame(on: boolean): void;
  /** The replay was closed (back to the results). */
  onExit(): void;
  seedLabel: string;
  /** True when a tree trunk stands within r of (x, z) (the trackside cameras keep a clear view). */
  blocked?: (x: number, z: number, r: number) => boolean;
}

const _look = new Vector3();
const _tmp = new Vector3();

/**
 * Replay player: drives its own rider views from the recording, with trackside broadcast cameras that cut like a TV
 * edit, the chase, helmet and chest cameras, a free camera, slow motion, pause and a scrub bar, and a photo mode
 * (paused, free camera, field of view, depth of field, exposure, the interface hidden, save as PNG).
 */
export class ReplayMode {
  t = 0;
  speed = 1;
  paused = false;
  camera: ReplayCamera = 'tv';
  photo = false;
  readonly duration: number;
  private riders: { src: ReplaySource; view: RiderView; frame: ReplayFrame }[] = [];
  private focus = 0;
  private director: Director;
  private free: FreeCamera;
  private ui: ReplayUi;
  private look = new Vector3();
  private lookInit = false;
  private firstPerson: 'helmet' | 'chest' | null = null;
  private shotKind = '';
  private fov = 50;
  /** The field of view of the game camera at the start (put back at the exit). */
  private fovBefore = 68;
  private time = 0;
  /** The chase camera starts again behind the rider (after a seek or a cut to it). */
  private chaseFresh = true;
  /** Debug: the last shot and the number of cuts. */
  stats = { cuts: 0, shot: '', spots: 0 };

  constructor(
    readonly host: ReplayHost,
    sources: ReplaySource[],
    focusId?: string,
  ) {
    const r = host.renderer;
    this.fovBefore = r.camera.fov;
    this.duration = Math.max(0.1, ...sources.map((s) => s.duration));
    for (const src of sources) {
      const view = new RiderView(host.assets, src.info.slot);
      view.addTo(r.scene);
      if (src.info.ghost) {
        view.setShadows(false);
        view.setGhost(true, 0.38);
      }
      this.riders.push({ src, view, frame: emptyReplayFrame() });
    }
    this.focus = Math.max(0, this.riders.findIndex((x) => (focusId ? x.src.info.id === focusId : x.src.info.local)));
    const spots = planCameras(host.track, host.blocked);
    this.stats.spots = spots.length;
    this.director = new Director(spots);
    this.free = new FreeCamera(r.renderer.domElement, (x, z) => host.track.surface(x, z, this.focusPose().s / TRACK_STEP, false).h);
    host.hideGame(true);
    this.ui = new ReplayUi(this, this.riders[this.focus]?.src.info.name ?? '', host.seedLabel);
    this.update(0);
  }

  private focusPose(): RiderPose {
    return this.riders[this.focus]?.frame.pose ?? emptyReplayFrame().pose;
  }

  setCamera(c: ReplayCamera) {
    if (c === this.camera) return;
    if (c === 'free') {
      this.free.from(this.host.renderer.camera);
      // From a rider's own camera: step back and up, out of the helmet.
      if (this.firstPerson) this.free.back(2.6, 0.9);
    }
    this.camera = c;
    this.director.reset();
    this.host.helmet.reset();
    this.lookInit = false;
    this.chaseFresh = true;
    this.ui.sync();
  }

  setSpeed(k: number) {
    this.speed = k;
    this.ui.sync();
  }

  togglePause() {
    this.paused = !this.paused;
    this.ui.sync();
  }

  seek(t: number) {
    this.t = clamp(t, 0, this.duration);
    this.director.reset();
    this.host.helmet.reset();
    this.lookInit = false;
    this.chaseFresh = true;
    // The riders jump to the new time: no motion, and no crash that starts from the motion before the jump.
    for (const x of this.riders) x.view.resetMotion();
  }

  /** The chase camera for this frame (it starts behind the rider again when needed). */
  private chase(p: RiderPose, step: number) {
    if (this.chaseFresh) {
      this.host.chase.setTrack(this.host.track);
      this.chaseFresh = false;
    }
    this.host.chase.update(p, Math.max(step, 1e-3), false);
  }

  /** Photo mode: paused, free camera; leaving it goes back to the camera and the play state before. */
  private before: { camera: ReplayCamera; paused: boolean } | null = null;
  setPhoto(on: boolean) {
    if (on === this.photo) return;
    this.photo = on;
    const r = this.host.renderer;
    if (on) {
      this.before = { camera: this.camera, paused: this.paused };
      this.paused = true;
      this.setCamera('free');
      r.blurAmount.value = 0;
    } else {
      r.setPhotoDof(false);
      r.photoExposure.value = 1;
      if (this.before) {
        this.paused = this.before.paused;
        this.setCamera(this.before.camera);
      }
      this.before = null;
    }
    this.ui.sync();
  }

  /** Per frame (instead of the race update). */
  frame(dt: number) {
    const step = this.paused ? 0 : dt * this.speed;
    this.t += step;
    if (this.t >= this.duration) {
      this.t = this.duration;
      this.paused = true;
      this.ui.sync();
    }
    this.update(step, dt);
    this.ui.tick();
  }

  private update(step: number, dt = step) {
    this.time += dt;
    const r = this.host.renderer;
    const cam = r.camera;
    // Riders: the recorded pose, bike parts and crash frames.
    for (const x of this.riders) {
      x.src.sample(this.t, x.frame);
      x.view.setBikeState(x.frame.bike);
      x.view.setCrashFrame(x.frame.crash);
      x.view.update(x.frame.pose, step, cam.position);
    }
    const p = this.focusPose();
    const fx = this.riders[this.focus];
    // Camera.
    let mount: 'helmet' | 'chest' | null = null;
    let kind = this.camera as string;
    if (this.camera === 'tv') {
      const shot = this.director.update(p.s, step, p.crash > 0);
      kind = shot.kind === 'spot' ? `tv:${shot.spot!.kind}` : `tv:${shot.kind}`;
      if (kind !== this.shotKind || shot.spot) {
        if (this.stats.shot !== `${kind}@${Math.round(shot.until)}`) {
          this.stats.cuts++;
          this.stats.shot = `${kind}@${Math.round(shot.until)}`;
          if (shot.kind === 'spot') this.lookInit = false;
          else this.chaseFresh = true;
          this.host.helmet.reset();
        }
      }
      if (shot.kind === 'helmet' && fx?.view.character && p.crash <= 0) mount = 'helmet';
      else if (shot.kind === 'spot' && shot.spot) {
        const s = shot.spot;
        cam.position.set(s.x, s.y, s.z);
        // A camera operator: the aim lags the rider a little and sways slowly.
        _look.set(p.x, p.y + 0.9, p.z);
        if (!this.lookInit) {
          this.look.copy(_look);
          this.lookInit = true;
        }
        this.look.lerp(_look, damp(9, Math.max(dt, 1e-3)));
        const sway = 0.04 * Math.sin(this.time * 0.9) + 0.02 * Math.sin(this.time * 2.3);
        _tmp.copy(this.look).add(new Vector3(sway, 0.03 * Math.sin(this.time * 1.4), -sway));
        cam.lookAt(_tmp);
        // Zoom: keep the rider about the same size in the frame.
        const d = cam.position.distanceTo(_look);
        const want = clamp((2 * Math.atan(s.frame / 2 / Math.max(1, d)) * 180) / Math.PI, 6, 62);
        this.fov += (want - this.fov) * damp(4, Math.max(dt, 1e-3));
        if (Math.abs(cam.fov - this.fov) > 0.05) {
          cam.fov = this.fov;
          cam.updateProjectionMatrix();
        }
      } else this.chase(p, step);
    } else if (this.camera === 'chase') this.chase(p, step);
    else if ((this.camera === 'helmet' || this.camera === 'chest') && fx?.view.character && p.crash <= 0) mount = this.camera;
    else if (this.camera === 'free') this.free.update(cam, dt);
    else this.chase(p, step);
    this.shotKind = kind;
    this.free.enabled = this.camera === 'free';
    // First-person cameras on the focus rider.
    if (mount !== this.firstPerson) this.setFirstPerson(mount);
    if (mount && fx?.view.character) {
      if (!this.host.helmet.update(p, Math.max(step, 1e-3), fx.view.character, false, mount)) this.setFirstPerson(null);
    } else if (this.camera !== 'tv' || !kind.startsWith('tv:spot')) {
      // The chase and free cameras keep their own field of view.
    }
    if (this.camera === 'free' && !mount) {
      if (Math.abs(cam.fov - this.ui.fov) > 0.05) {
        cam.fov = this.ui.fov;
        cam.updateProjectionMatrix();
      }
    }
    r.followSun(new Vector3(p.x, p.y, p.z));
    r.blurAmount.value = this.paused || this.photo ? 0 : clamp((p.speed - 14) / 26, 0, 1) * 0.35 * Math.min(1, this.speed);
    cam.updateMatrixWorld();
    // Photo mode: auto focus on the rider.
    if (this.photo && this.ui.autoFocus) r.dofFocus.value = Math.max(0.5, cam.position.distanceTo(_tmp.set(p.x, p.y + 0.9, p.z)));
  }

  private setFirstPerson(mount: 'helmet' | 'chest' | null) {
    const r = this.host.renderer;
    const ch = this.riders[this.focus]?.view.character;
    this.firstPerson = mount;
    ch?.setFirstPerson(!!mount, mount ?? 'helmet');
    if (mount) {
      r.camera.layers.disable(HELMET_LAYER);
      r.setLens(mount);
    } else {
      r.camera.layers.enable(HELMET_LAYER);
      r.setLens('chase');
      r.camera.fov = this.camera === 'free' ? this.ui.fov : 60;
      r.camera.updateProjectionMatrix();
    }
    this.host.helmet.reset();
  }

  /** Debug and checks: what the replay is doing. */
  debug() {
    const cam = this.host.renderer.camera;
    const p = this.focusPose();
    return {
      t: this.t,
      duration: this.duration,
      paused: this.paused,
      speed: this.speed,
      camera: this.camera,
      view: this.shotKind,
      photo: this.photo,
      riders: this.riders.length,
      fov: Math.round(cam.fov * 10) / 10,
      distance: Math.round(cam.position.distanceTo(_tmp.set(p.x, p.y + 0.9, p.z)) * 10) / 10,
      /** Distance (m) of the focus rider's bike from its recorded position (large: a bike thrown away by a bad crash start). */
      bikeOff: this.riders[this.focus] ? Math.round(this.riders[this.focus].view.rig.bike.getWorldPosition(_tmp.set(0, 0, 0)).distanceTo(_look.set(p.x, p.y, p.z)) * 10) / 10 : 0,
      crash: this.riders[this.focus]?.view.motionDebug() ?? null,
      ...this.stats,
    };
  }

  /** Save the frame as a PNG (photo mode). */
  async savePhoto(): Promise<boolean> {
    const blob = await this.host.renderer.capturePNG();
    if (!blob) return false;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `downhill-${this.host.seedLabel.replace(/[^A-Za-z0-9_-]/g, '')}-${Math.round(this.t * 100)}.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    return true;
  }

  exit() {
    this.dispose();
    this.host.onExit();
  }

  dispose() {
    if (this.photo) this.setPhoto(false);
    this.setFirstPerson(null);
    for (const x of this.riders) x.view.dispose();
    this.riders = [];
    this.free.dispose();
    this.ui.dispose();
    this.host.hideGame(false);
    const r = this.host.renderer;
    r.setPhotoDof(false);
    r.photoExposure.value = 1;
    r.camera.fov = this.fovBefore;
    r.camera.updateProjectionMatrix();
  }
}
