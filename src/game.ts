import { Vector3 } from 'three/webgpu';
import { Track, TRACK_STEP } from './track/track';
import { World } from './render/world';
import { rain, recordSurfaceNodes, rutWater, wetness } from './render/materials';
import { conditionLabel, isCondition, isConditionChoice, resolveCondition, type Condition, type ConditionChoice } from './track/conditions';
import { parseSetup, parseSetupCode, setupCode, type BikeSetup } from './physics/setup';
import type { GhostRun } from './race/ghost';
import { trackHash } from './track/trackHash';
import { Atmosphere } from './render/atmosphere';
import { Renderer, qualityPreset, type QualityLevel } from './render/renderer';
import { bakeImpostor, type Impostor } from './render/forest';
import { ChaseCamera } from './render/camera';
import { HELMET_LAYER } from './render/character';
import { HelmetCamera, type CameraMount } from './render/helmetCam';
import { RiderView } from './render/riderView';
import { setMotionTrack } from './motion/world';
import { CRASH } from './motion/ragdoll';
import { ReplaySession } from './replay/session';
import { SpeedLines } from './render/speedlines';
import { RaceProps } from './render/raceProps';
import { Venue, venueDebug } from './render/venue';
import { crowdBudget } from './render/crowd';
import { raceCourse } from './race/course';
import { BikeSim, emptyPose, type RiderPose, type SimEvent } from './physics/bike';
import { AiController, aiSetup, makeAiProfiles } from './ai/ai';
import { InputManager, isTouchDevice } from './input/input';
import { isMobileDevice } from './util/device';
import { tiltKeysLine, tiltLabel } from './input/gyro';
import { emptyInput, type RiderInput } from './input/types';
import { ContactSystem, CONTACT, bodyOf, bounce, coreNormal, emptyBody, judge, type ContactEvent, type ContactRider } from './physics/contact';
import { startSlot } from './physics/grid';
import type { Neighbour } from './ai/ai';
import { MotionWatch, REF_FLOOR, believedTime, checkHit, checkSplit, creditedProgress, type TrailPoint } from './net/validate';
import type { HitData, HotSeatInfo } from './net/protocol';
import type { GameMode } from './physics/tuning';
import { RaceRun } from './race/run';
import { Juice, juiceQuality } from './render/juice';
import { applyAssists, isAssisted, parseAssists, washWarning, PRESETS, type Assists } from './race/assist';
import { dailyKeyOfText, dailySeed, dailySeedText, dayKey } from './race/daily';
import type { Challenge } from './race/link';
import { parseSeedText } from './race/seedtext';
import { DailyHub } from './ui/dailyHub';
import { WeekendHub } from './ui/weekendHub';
import { refreshSetupEditors, setupEditor } from './ui/setupEditor';
import { loadHotSeat } from './race/records';
import { ACTIONS, bindKey, bindPad, bindingText, keyAllowed, keyConflict, keyName, resetBindings, saveBindings, swapKey, type Action } from './input/bindings';
import type { Device } from './input/input';
import type { AssetLibrary } from './assets/library';
import type { GameAudio } from './audio/audio';
import { UI } from './ui/ui';
import { NetSession, AI_NAMES, DEFAULT_BROKER } from './net/session';
import { SnapshotBuffer } from './net/interp';
import { decodePose, encodePose, type NetState, type PlayerInfo, type ResultRow } from './net/protocol';
import { Rng } from './util/rng';
import { clamp } from './util/math';

type Phase = 'boot' | 'menu' | 'lobby' | 'countdown' | 'race' | 'results';

interface RiderEntry {
  id: string;
  name: string;
  slot: number;
  kind: 'local' | 'ai' | 'remote';
  isAi: boolean;
  sim?: BikeSim;
  ctl?: AiController;
  view: RiderView;
  pose: RiderPose;
  buffer?: SnapshotBuffer;
  finishTime: number | null;
  /** The rider uses assists that change the controls (ours from the settings, a remote rider's from its messages). */
  assisted: boolean;
  score: number;
  lastStateAt: number;
  /** Host: the most progress (track s) that this remote rider could really have made. */
  credS: number;
  /** Rider-to-rider contact body. */
  contact: ContactRider;
  /** For the AI: where this rider is. */
  nb: Neighbour;
  /** Riders we own: our recent positions, to check hit messages. */
  trail: TrailPoint[];
  /** Riders we own: when we last accepted a hit from each attacker (ms). */
  hitAt: Map<string, number>;
  /** Riders we own: when each attacker last took us down (ms). One takedown per attacker in a few seconds. */
  takedownAt: Map<string, number>;
  /** Remote riders: a rider whose snapshots jump cannot touch or hit anyone for a few seconds. */
  watch: MotionWatch;
}

interface Settings {
  name: string;
  seed: string;
  broker: string;
  quality: QualityLevel;
  /** Camera view: the helmet camera (first person) or the chase camera. */
  camera: CameraChoice;
  sound: boolean;
  /** Music volume 0..1. */
  music: number;
  /** Game mode for solo and hosted races. */
  mode: GameMode;
  /** First-run riding tips in Race. */
  tips: boolean;
  /** Personal-best and leader ghosts in Race. */
  ghosts: boolean;
  /** Riding assists (Race). */
  assists: Assists;
  /** Blue and orange split colours with signs. */
  colorBlind: boolean;
  /** Track conditions: the seed's own, or always dry, damp or wet. */
  condition: ConditionChoice;
  /** Realism: flat tyres and arm pump (off by default). */
  realism: boolean;
  /** Bike setup (Race, weekend and Head-to-head). */
  setup: BikeSetup;
}

/** A run of a race weekend: what the game needs to start it (see ui/weekendHub.ts). */
export interface WeekendRun {
  seed: number;
  seedText: string;
  cond: Condition;
  wear: number;
  /** Rain strength (0..1, wet only; left out: 1). */
  rain?: number;
  /** The leader of the session at the start (the hot seat in the final): ghost and splits as the target. */
  rival: { label: string; run: GhostRun } | null;
  /** A ranked run (Q1, Q2, final): one run only (no restart). Practice is free. */
  ranked: boolean;
  /** The line on the results screen ("Q1 · Val Ferrand"). */
  title: string;
}

/** Section kinds as the HUD names them. */
const KIND_LABEL: Record<string, string> = {
  start: 'START',
  fastOpen: 'FAST AND OPEN',
  woodsTech: 'WOODS TECH',
  rockGarden: 'ROCK GARDEN',
  chute: 'A/B LINES · CHUTE',
  bermSeries: 'BERMS',
  flatTurns: 'FLAT TURNS',
  drop: 'A/B LINES · DROP',
  roadGap: 'A/B LINES · ROAD GAP',
  woodFeature: 'BRIDGE AND LADDER DROP',
  compression: 'COMPRESSION',
  finishJump: 'FINISH JUMP',
};

const STEP = 1 / 120;
const COUNTDOWN = 3.5;
/** Race start hut: five short beeps a second apart, then the long one (the clock starts on it). */
const RACE_COUNTDOWN = 6.3;

const RIDER_NAMES = ['Rider', 'Shredder', 'Dropper', 'Flowline'];

export function parseSeed(text: string): number {
  return parseSeedText(text);
}

function randomSeedText(): string {
  const words = ['PINE', 'SCREE', 'LOAM', 'RIDGE', 'GULLY', 'CEDAR', 'GRANITE', 'FERN', 'ALDER', 'SHALE', 'TALUS', 'MOSS'];
  const w = words[Math.floor(Math.random() * words.length)];
  return `${w}${Math.floor(Math.random() * 90 + 10)}`;
}

/** Owns the game state machine: menu, lobby, countdown, race and results. */
export class Game {
  private track!: Track;
  private world: World | null = null;
  private atmosphere: Atmosphere | null = null;
  private impostors: (Impostor | null)[] | undefined = undefined;
  private impostorTrees: unknown = null;
  /** Debug and screenshot hook: a fixed camera in track coordinates (s, d, height) looking at another point. */
  private debugCam: { s: number; d: number; h: number; ls: number; ld: number; lh: number } | null = null;
  /** Debug and screenshot hook: camera beside the local rider (metres to the right, up, ahead). */
  private sideCam: { right: number; up: number; ahead: number } | null = null;
  /** Debug screenshot tool: the simulation stops, the cameras and the rendering go on. */
  private shotFreeze = false;
  private cam!: ChaseCamera;
  private helmetCam!: HelmetCamera;
  private firstPerson = false;
  /** Mount of the first-person camera in use. */
  private mount: CameraMount = 'helmet';
  private speedlines: SpeedLines;
  private riders: RiderEntry[] = [];
  private local: RiderEntry | null = null;
  phase: Phase = 'boot';
  private raceTime = 0;
  private countdown = 0;
  private countdownEnd = 0;
  private acc = 0;
  private clock = 0;
  private last = performance.now();
  private paused = false;
  private net: NetSession | null = null;
  private hostLost = false;
  /** A broker from the URL (?broker=). It is used for this visit only and never saved. */
  private urlBroker: string | null = null;
  /** Debug and test hooks (window.__downhill, ?autopilot=1): dev build or ?debug=1 only. */
  private debug = false;
  private selfId = 'me';
  private autopilot: AiController | null = null;
  private autopilotOn = false;
  private sendAcc = 0;
  private resultsAcc = 0;
  private hostRows: ResultRow[] | null = null;
  private resultsFinal = false;
  private resultsShown = false;
  private lastPublished = '';
  private settings: Settings;
  private touch = isTouchDevice();
  private projectV = new Vector3();
  private lastCamPos = new Vector3();
  private fps = 60;
  private lastHudTime = 0;
  private contact = new ContactSystem();
  private neighbours: Neighbour[] = [];
  /** Hits we claimed: award the takedown when the victim's own state shows the crash. */
  private pendingTakedowns: { attacker: RiderEntry; victimId: string; until: number }[] = [];
  /** Last hit message sent per attacker and victim (ms). */
  private hitSentAt = new Map<string, number>();
  private hitStats = { sent: 0, received: 0, accepted: 0, bumped: 0, ignored: 0, lastIgnored: '' };
  private contactLog: string[] = [];
  /** Debug hook: riders we own that are held still (until they are knocked down). */
  private debugHeld = new Set<string>();
  /** Debug hook: false makes remote riders not solid here, so only hit messages can knock our rider down. */
  private debugRemoteContact = true;
  private tmpVel = { x: 0, z: 0 };
  /** Game mode of the current race: Race (timed run, ghosts) or Head-to-head (contact). */
  private mode: GameMode = 'race';
  /** Race mode: splits, ghosts, hot seat, tips and commentary of the current run. */
  private race: RaceRun | null = null;
  /** Start hut and hot-seat board. */
  private props: RaceProps | null = null;
  /** The Blender race venue (start gate, finish arena, course dressing, crowd); null when its files did not load. */
  private venue: Venue | null = null;
  /** The input of this frame (polled once per frame, also while paused). */
  private frameInput: RiderInput = emptyInput();
  private helpOpen = false;
  /** Host: the last split accepted from each remote rider (index, race clock, penalty). */
  private splitSeen = new Map<string, { last: number; time: number; pen: number }>();
  /** Host: the best finisher of the room, across its races (Race). */
  private roomHot: HotSeatInfo | null = null;
  /** Device shown in the Settings controls table. */
  private ctlDevice: Device = 'keyboard';
  /** A rebinding in progress in Settings. */
  private rebinding: { action: Action; slot: number; device: 'keyboard' | 'gamepad'; until: number } | null = null;
  private lastCountBeep = 99;
  /** The daily, challenge, share and assist parts of the menu and the results. */
  private hub!: DailyHub;
  /** What the current solo Race is: the daily day, a challenge, a weekend run, the assists locked at the start. */
  private soloRun: { daily: string | null; challenge: Challenge | null; seedText: string; weekend?: WeekendRun } | null = null;
  /** The race weekend and series screens. */
  private weekend!: WeekendHub;
  /** The track wear the world mesh was built with (wet mud ruts): a run with other ruts builds it again. */
  private worldMud = 0;
  private runAssists: Assists = { ...PRESETS.pro };
  private washAt = 0;
  private challengeNext: Challenge | null = null;
  /** Roost, landing dust, fern bend and camera shake. */
  private juice!: Juice;
  private roughUntil = 0;
  /** Background assets: the models are being applied (decoded, then the world is built again). */
  private upgrading: Promise<void> | null = null;
  /** The models changed while a room or a race was on: the world is built again at the next menu or results screen. */
  private worldPending = false;
  /** Runs started (it seeds the mechanicals of each run). */
  private runCount = 0;
  /** The section and the fork line the local rider was in at the last HUD update. */
  private lastSection = -1;
  private lastLine: 'A' | 'B' | null = null;
  /** Replays: the recording of the current run and the player (see replay/session.ts). */
  private replays = new ReplaySession();
  /** Frees the texture nodes of the current world (see recordSurfaceNodes). */
  private releaseNodes: (() => void) | null = null;

  constructor(
    private r: Renderer,
    private assets: AssetLibrary,
    private ui: UI,
    private input: InputManager,
    private audio: GameAudio,
  ) {
    this.settings = this.loadSettings();
    this.speedlines = new SpeedLines(document.getElementById('app')!);
    const params = new URLSearchParams(location.search);
    this.debug = import.meta.env.DEV || params.get('debug') === '1';
    this.urlBroker = params.get('broker')?.trim() || null;
    if (params.get('seed')) this.settings.seed = params.get('seed')!;
    this.autopilotOn = this.debug && params.get('autopilot') === '1';
  }

  // ================================================================== boot

  start() {
    this.bindUi();
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const self = this;
    this.hub = new DailyHub({
      assists: this.settings.assists,
      get colorBlind() {
        return self.settings.colorBlind;
      },
      set colorBlind(v: boolean) {
        self.settings.colorBlind = v;
      },
      save: () => this.saveSettings(),
      startDaily: () => this.startDaily(),
      startChallenge: (ch) => this.startChallenge(ch),
      seedText: () => this.ui.el.seed.value || this.settings.seed,
      track: () => this.track,
      riderName: () => this.playerName(),
    });
    this.hub.bind();
    this.weekend = new WeekendHub({
      playerName: () => this.playerName(),
      seedText: () => (this.ui.el.seed.value || this.settings.seed).trim(),
      ride: (run) => this.startWeekendRun(run),
      show: () => this.showWeekend(),
      toMenu: () => this.toMenu(),
      setup: () => this.settings.setup,
      setSetup: (su) => {
        this.settings.setup = su;
        this.saveSettings();
      },
    });
    this.weekend.bind();
    setupEditor(document.getElementById('menu-setup')!, () => this.settings.setup, (su) => {
      this.settings.setup = su;
      this.saveSettings();
    });
    document.getElementById('btn-replay')?.addEventListener('click', () => this.openReplay(false));
    document.getElementById('btn-replay-target')?.addEventListener('click', () => this.openReplay(true));
    this.juice = new Juice(juiceQuality(this.settings.quality));
    this.r.scene.add(this.juice.group);
    this.buildTrack(parseSeed(this.settings.seed));
    this.phase = 'menu';
    this.ui.show('menu');
    this.r.renderer.setAnimationLoop(() => this.frame());
  }

  private loadSettings(): Settings {
    let saved: Partial<Settings> = {};
    try {
      saved = JSON.parse(localStorage.getItem('downhill.settings') || '{}');
    } catch {
      /* ignore */
    }
    return {
      name: saved.name || `${RIDER_NAMES[Math.floor(Math.random() * RIDER_NAMES.length)]}${Math.floor(Math.random() * 90 + 10)}`,
      seed: saved.seed || 'PINE42',
      broker: saved.broker || DEFAULT_BROKER,
      quality: saved.quality ?? ((saved as { hq?: boolean }).hq === false ? 'low' : isMobileDevice() ? 'mobile' : this.touch ? 'low' : 'high'),
      camera: parseCamera(saved.camera),
      sound: saved.sound ?? true,
      music: saved.music ?? 0.5,
      mode: saved.mode === 'h2h' ? 'h2h' : 'race',
      tips: saved.tips ?? true,
      ghosts: saved.ghosts ?? true,
      // A new player starts on Normal (the wash-out warning on). A player with saved settings from before assists existed keeps
      // the old behaviour: every assist off, no warning, until they choose a preset.
      assists: saved.assists === undefined && Object.keys(saved).length > 0 ? { ...PRESETS.pro } : saved.assists === undefined ? { ...PRESETS.normal } : parseAssists(saved.assists),
      colorBlind: saved.colorBlind === true,
      condition: isConditionChoice(saved.condition) ? saved.condition : 'auto',
      realism: saved.realism === true,
      setup: parseSetup(saved.setup),
    };
  }

  /** The broker in use: the URL one, else the saved one. */
  private get broker(): string {
    return this.urlBroker ?? this.settings.broker;
  }

  private saveSettings() {
    try {
      localStorage.setItem('downhill.settings', JSON.stringify(this.settings));
    } catch {
      /* private mode */
    }
  }

  private bindUi() {
    const e = this.ui.el;
    const s = this.settings;
    e.name.value = s.name;
    e.seed.value = s.seed;
    e.broker.value = this.broker;
    e.quality.value = s.quality;
    e.camera.value = s.camera;
    e.sound.checked = s.sound;
    e.music.value = String(Math.round(s.music * 100));
    e.tips.checked = s.tips;
    e.ghosts.checked = s.ghosts;
    e.cond.value = s.condition;
    e.lobbyCond.value = s.condition;
    e.realism.checked = s.realism;
    (s.mode === 'race' ? e.modeRace : e.modeH2h).checked = true;
    this.mode = s.mode;
    this.ui.setMode(s.mode);
    this.audio.setMuted(!s.sound);
    this.audio.setMusicVolume(s.music);
    this.r.setQuality(qualityPreset(s.quality));

    const gesture = () => this.audio.unlock();
    window.addEventListener('pointerdown', gesture);
    window.addEventListener('keydown', gesture);

    e.name.addEventListener('change', () => {
      s.name = e.name.value.trim().slice(0, 16) || s.name;
      this.saveSettings();
    });
    e.seed.addEventListener('change', () => {
      s.seed = e.seed.value.trim() || 'PINE42';
      this.saveSettings();
      this.buildTrack(parseSeed(s.seed));
    });
    e.dice.addEventListener('click', () => {
      e.seed.value = randomSeedText();
      e.seed.dispatchEvent(new Event('change'));
    });
    e.broker.addEventListener('change', () => {
      // An edit by the player replaces the URL broker, and only this is saved.
      this.urlBroker = null;
      s.broker = e.broker.value.trim() || DEFAULT_BROKER;
      this.saveSettings();
    });
    const credits = document.getElementById('credits-dialog') as HTMLDialogElement | null;
    document.getElementById('btn-credits')?.addEventListener('click', () => credits?.showModal());
    e.camera.addEventListener('change', () => {
      s.camera = parseCamera(e.camera.value);
      this.saveSettings();
    });
    e.quality.addEventListener('change', () => {
      s.quality = (e.quality.value as QualityLevel) || 'medium';
      this.r.setQuality(qualityPreset(s.quality));
      this.juice?.setQuality(juiceQuality(s.quality));
      // The textures are decoded already: a different texture detail (mip skip) applies on the next load.
      // The crowd files are not loaded when the quality at load time had no crowd: a quality with a crowd needs a reload.
      const needsCrowdFiles = this.assets.skipCrowd && crowdBudget(this.r.quality) !== null;
      document.getElementById('quality-note')?.classList.toggle('hidden', (this.r.quality.textureMipSkip ?? 0) === this.assets.mipSkip && !needsCrowdFiles);
      this.saveSettings();
      // The world density depends on the quality: rebuild it.
      this.buildTrack(this.track.seed, true);
      for (const r of this.riders) r.view.setShadows(this.r.quality.shadows);
    });
    e.music.addEventListener('input', () => {
      s.music = Number(e.music.value) / 100;
      this.audio.setMusicVolume(s.music);
      this.saveSettings();
    });
    e.sound.addEventListener('change', () => {
      s.sound = e.sound.checked;
      this.audio.setMuted(!s.sound);
      this.saveSettings();
    });
    for (const r of [e.modeRace, e.modeH2h]) {
      r.addEventListener('change', () => {
        s.mode = e.modeH2h.checked ? 'h2h' : 'race';
        this.mode = s.mode;
        this.ui.setMode(s.mode);
        this.saveSettings();
      });
    }
    e.tips.addEventListener('change', () => {
      s.tips = e.tips.checked;
      this.saveSettings();
    });
    e.cond.addEventListener('change', () => {
      s.condition = (e.cond.value as ConditionChoice) || 'auto';
      this.saveSettings();
      if (this.phase === 'menu' || this.phase === 'results') this.applyCondition(resolveCondition(this.track.seed, s.condition));
    });
    e.lobbyCond.addEventListener('change', () => {
      if (!this.net?.isHost) return;
      // The room's condition is for this room only: the solo menu setting stays as it is.
      this.net.setCondition(resolveCondition(this.net.seed, (e.lobbyCond.value as ConditionChoice) || 'auto'));
    });
    e.realism.addEventListener('change', () => {
      s.realism = e.realism.checked;
      this.saveSettings();
    });
    e.ghosts.addEventListener('change', () => {
      s.ghosts = e.ghosts.checked;
      this.race?.setGhostsVisible(s.ghosts);
      this.saveSettings();
    });
    e.lobbyMode.addEventListener('change', () => {
      if (!this.net?.isHost) return;
      const m: GameMode = e.lobbyMode.value === 'h2h' ? 'h2h' : 'race';
      this.net.setMode(m);
    });
    e.ctlReset.addEventListener('click', () => {
      this.input.bindings = resetBindings();
      this.rebinding = null;
      this.input.capture = null;
      this.renderControls();
    });
    e.ctlTabs.querySelectorAll<HTMLButtonElement>('button[data-dev]').forEach((b) =>
      b.addEventListener('click', () => {
        this.ctlDevice = b.dataset.dev as Device;
        this.rebinding = null;
        this.input.capture = null;
        this.renderControls();
      }),
    );
    e.helpClose.addEventListener('click', () => this.setHelp(false));
    this.ctlDevice = this.input.lastDevice;
    this.input.onDevice = (d) => {
      if (!this.rebinding) this.ctlDevice = d;
      this.renderControls();
    };
    this.renderControls();
    e.solo.addEventListener('click', () => this.startSolo());
    e.host.addEventListener('click', () => this.hostRoom());
    e.join.addEventListener('click', () => this.joinRoom(e.code.value));
    e.code.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') this.joinRoom(e.code.value);
    });
    e.copy.addEventListener('click', () => {
      if (this.net) navigator.clipboard?.writeText(this.net.code).catch(() => {});
    });
    e.fillAi.addEventListener('change', () => this.net?.setFillAi(e.fillAi.checked));
    e.lobbySeed.addEventListener('change', () => {
      if (!this.net?.isHost) return;
      s.seed = e.lobbySeed.value.trim() || s.seed;
      this.net.setSeed(parseSeed(s.seed));
      this.net.setCondition(resolveCondition(this.net.seed, (e.lobbyCond.value as ConditionChoice) || 'auto'));
    });
    e.lobbyDice.addEventListener('click', () => {
      e.lobbySeed.value = randomSeedText();
      e.lobbySeed.dispatchEvent(new Event('change'));
    });
    e.start.addEventListener('click', () => this.hostStart());
    e.leave.addEventListener('click', () => this.toMenu());
    e.again.addEventListener('click', () => {
      if (this.soloRun?.weekend) {
        this.endWeekendRun();
        this.soloRun = null;
        this.showWeekend();
        this.weekend.back();
      } else if (this.net?.isHost && !this.hostLost) {
        this.net.endRace();
        this.toLobby();
      } else this.startSolo();
    });
    e.menu.addEventListener('click', () => this.toMenu());
    e.resume.addEventListener('click', () => this.setPaused(false));
    e.course.addEventListener('click', () => {
      this.setPaused(false);
      this.local?.sim?.requestReset();
    });
    e.restart.addEventListener('click', () => {
      this.setPaused(false);
      // A weekend practice run starts again on the same ground; a ranked run has no restart.
      const wr = this.soloRun?.weekend;
      if (wr) {
        if (!wr.ranked) this.startWeekendRun(wr);
        return;
      }
      this.startSolo();
    });
    e.quit.addEventListener('click', () => {
      this.setPaused(false);
      this.toMenu();
    });
    this.input.bindTouch(this.ui.touchRoot);
    this.input.gyro?.subscribe(() => this.renderControls());
    if (this.debug) this.installDebugApi();
    if (this.debug) this.installContactDebug();
    if (this.debug) this.installRaceDebug();
  }

  private setPaused(p: boolean) {
    // Multiplayer cannot pause the world; the menu still opens.
    this.paused = p && !this.net;
    this.helpOpen = false;
    this.ui.show(p ? 'pause' : 'none');
    const wr = this.soloRun?.weekend;
    this.ui.el.restart.style.display = this.net || wr?.ranked ? 'none' : '';
    this.ui.el.quit.textContent = wr ? (wr.ranked ? 'Back to the weekend (no time)' : 'Back to the weekend') : 'Quit to menu';
    this.ui.el.course.textContent = this.mode === 'race' ? 'Back to the course (+5 s)' : 'Back to the checkpoint';
    this.input.enabled = !p;
    if (p) this.renderControls();
  }

  /** The controls help (H): the full table for the input in use. Solo races pause under it. */
  private setHelp(on: boolean) {
    this.helpOpen = on;
    this.paused = on && !this.net;
    this.ui.show(on ? 'help' : 'none');
    this.input.enabled = !on;
    if (on) this.renderControls();
  }

  /** Controls tables: Settings (rebindable), the pause menu and the help (the input in use). */
  private renderControls() {
    const b = this.input.bindings;
    const devName = { keyboard: 'Keyboard', gamepad: 'Gamepad (standard layout)', touch: 'Touch' };
    const modeNote = (a: (typeof ACTIONS)[number]) => (a.only === 'h2h' ? 'Head-to-head' : '');
    // Steer left and right share one row for gamepad and touch.
    const rowsFor = (dev: Device, edit: boolean) =>
      ACTIONS.filter((a) => !(dev !== 'keyboard' && a.id === 'steerRight' && !edit) && !(dev === 'touch' && (a.id === 'flip' || a.id === 'spin' || a.id === 'grab'))).map((a) => {
        if (dev === 'keyboard' && edit) {
          const keys = b.keys[a.id];
          const fixedEsc = a.id === 'pause';
          const cells = [0, 1].map((slot) => {
            const code = keys[slot];
            const waiting = this.rebinding?.action === a.id && this.rebinding.slot === slot && this.rebinding.device === 'keyboard';
            if (fixedEsc && code === 'Escape') return { text: 'Esc' };
            return { text: waiting ? 'Press a key…' : code ? keyName(code) : '+', wait: waiting, onClick: () => this.startRebind(a.id, slot, 'keyboard') };
          });
          return { label: a.label, mode: modeNote(a), cells };
        }
        if (dev === 'gamepad' && edit) {
          const waiting = this.rebinding?.action === a.id && this.rebinding.device === 'gamepad';
          const text = bindingText(b, a.id, 'gamepad');
          return { label: a.label, mode: modeNote(a), cells: [{ text: waiting ? 'Press a button…' : text, wait: waiting, onClick: () => this.startRebind(a.id, 0, 'gamepad') }] };
        }
        const label = dev !== 'keyboard' && a.id === 'steerLeft' ? 'Steer (ground) / lean and whip (air)' : a.label;
        const text = (dev === 'touch' ? tiltLabel(this.input.gyro, a.id) : null) ?? (dev !== 'keyboard' && a.id === 'steerLeft' ? (dev === 'touch' ? 'Left virtual stick' : 'Left stick left/right') : bindingText(b, a.id, dev));
        return { label, mode: modeNote(a), cells: [{ text }] };
      });
    this.ui.el.ctlTabs.querySelectorAll<HTMLButtonElement>('button[data-dev]').forEach((x) => x.classList.toggle('on', x.dataset.dev === this.ctlDevice));
    this.ui.setText('ctl-note', this.ctlDevice === 'keyboard' ? 'Click a key to change it, then press the new key (Esc cancels). Browser keys (Ctrl, Alt, F-keys) are not allowed.' : this.ctlDevice === 'gamepad' ? 'Click a binding, then press a button or move a stick on the gamepad.' : 'Touch controls have a fixed layout.');
    this.ui.controls('controls-menu', rowsFor(this.ctlDevice, this.ctlDevice !== 'touch'));
    const dev = this.input.lastDevice;
    this.ui.controls('controls-pause', rowsFor(dev, false));
    this.ui.controls('controls-help', rowsFor(dev, false));
    this.ui.setText('pause-dev', `Controls: ${devName[dev]}`);
    this.ui.setText('help-dev', `${devName[dev]}. Change them in Menu > Settings and controls.`);
    this.ui.loadKeys(this.keysLine());
  }

  private startRebind(action: Action, slot: number, device: 'keyboard' | 'gamepad') {
    this.rebinding = { action, slot, device, until: performance.now() + 8000 };
    if (device === 'keyboard') {
      this.input.capture = (code) => {
        const rb = this.rebinding;
        this.rebinding = null;
        if (!rb || code === 'Escape') return this.renderControls();
        if (!keyAllowed(code)) {
          this.ui.error('That key belongs to the browser. Choose another key.');
          return this.renderControls();
        }
        // A key that another action uses: say so, and offer to swap the two keys (or just take it).
        const other = keyConflict(this.input.bindings, rb.action, code);
        if (other && !(other.action === 'pause' && code === 'Escape')) {
          const name = (a: Action) => ACTIONS.find((x) => x.id === a)?.label ?? a;
          const prev = this.input.bindings.keys[rb.action][rb.slot];
          const done = (swap: boolean) => {
            if (swap) swapKey(this.input.bindings, rb.action, rb.slot, code);
            else bindKey(this.input.bindings, rb.action, rb.slot, code);
            saveBindings(this.input.bindings);
            this.ui.ctlNotice('');
            this.renderControls();
          };
          this.ui.ctlNotice(
            `${keyName(code)} is used for "${name(other.action)}". ${prev ? `Swap gives "${name(other.action)}" the key ${keyName(prev)}.` : 'Taking it leaves that action with its other key.'}`,
            [
              ...(prev ? [{ text: 'Swap', onClick: () => done(true) }] : []),
              { text: prev ? 'Take it' : 'Use it', onClick: () => done(false) },
              { text: 'Cancel', onClick: () => (this.ui.ctlNotice(''), this.renderControls()) },
            ],
          );
          return this.renderControls();
        }
        this.ui.ctlNotice('');
        bindKey(this.input.bindings, rb.action, rb.slot, code);
        saveBindings(this.input.bindings);
        this.renderControls();
      };
    } else this.input.padCapture();
    this.renderControls();
  }

  /** Settings: a gamepad rebinding waits for a button or a stick. */
  private pollRebind(now: number) {
    const rb = this.rebinding;
    if (!rb || rb.device !== 'gamepad') return;
    const got = this.input.padCapture();
    if (got) {
      this.rebinding = null;
      bindPad(this.input.bindings, rb.action, got);
      saveBindings(this.input.bindings);
      this.renderControls();
    } else if (now > rb.until) {
      this.rebinding = null;
      this.renderControls();
    }
  }

  /** One-line key reminder (loading screen and start hut). */
  private keysLine(): string {
    const dev = this.input.lastDevice === 'touch' ? 'touch' : this.input.lastDevice;
    const k = (a: Action) => `<b>${bindingText(this.input.bindings, a, dev).split(' / ')[0]}</b>`;
    if (dev === 'touch') return tiltKeysLine(this.input.gyro) ?? 'Stick: steer, weight · <b>PEDAL</b> · <b>BRAKE</b> · <b>PUMP</b> hold to pump, release to hop · <b>?</b> help';
    return `${k('pedal')} pedal · ${k('brake')} brake · ${k('steerLeft')}/${k('steerRight')} steer · ${k('weightBack')} weight back · ${k('weightForward')} forward · ${k('pump')} pump/hop · ${k('reset')} back to course · ${k('help')} help`;
  }

  // ================================================================== track

  /**
   * Track conditions: the grip of the track, the look of the ground (darker, a wet sheen on rock and roots), the light,
   * the particles and the HUD chip. The shape of the track does not change, so the world is not built again.
   */
  private applyCondition(c: Condition) {
    if (!this.track) return;
    this.track.condition = c;
    const wet = c === 'wet';
    wetness.value = c === 'damp' ? 1 : wet ? 1.25 : 0;
    rain.value = wet ? 1 : 0;
    rutWater.value = this.track.mud;
    this.r.setDamp(c !== 'dry', wet);
    this.juice?.setDamp(c !== 'dry', wet);
    this.atmosphere?.setWeather(wet ? 1 : 0, c !== 'dry');
    this.audio.setRain(wet ? 1 : 0);
    const own = this.track.seededCondition;
    this.ui.setText('cond-note', `This track: ${conditionLabel(own).toLowerCase()}${c !== own ? ` · riding ${conditionLabel(c).toLowerCase()} (practice)` : ''}`);
    this.ui.condChip(conditionLabel(c).toUpperCase(), c);
  }

  private buildTrack(seed: number, force = false, cond?: Condition, wear = 0, rain = 1) {
    const want = cond ?? resolveCondition(seed >>> 0, this.settings.condition);
    if (!force && this.track && this.track.seed === seed >>> 0 && this.world) {
      this.track.wear = wear;
      this.track.rain = rain;
      this.track.condition = want;
      // The mud ruts of a wet weekend are in the ground mesh: other ruts build the world again.
      if (Math.abs(this.track.mud - this.worldMud) < 0.02) {
        this.applyCondition(want);
        return;
      }
    }
    const t0 = performance.now();
    this.world?.dispose();
    this.releaseNodes?.();
    if (!this.track || this.track.seed !== seed >>> 0) this.track = new Track(seed);
    this.track.wear = wear;
    this.track.rain = rain;
    this.track.condition = want;
    this.worldMud = this.track.mud;
    setMotionTrack(this.track, () => this.r.quality.level);
    // The far-tree pictures belong to the tree species they were made from: new species need new pictures.
    if (this.impostors !== undefined && this.impostorTrees !== this.assets.trees()) {
      for (const i of this.impostors) i?.dispose();
      this.impostors = undefined;
    }
    if (this.impostors === undefined) {
      this.impostorTrees = this.assets.trees();
      this.impostors = this.assets.trees().map((sp) => {
        try {
          return bakeImpostor(this.r.renderer, sp);
        } catch (err) {
          console.warn(`[downhill] tree impostor for ${sp.id} failed, far trees use the low mesh`, err);
          return null;
        }
      });
    }
    const stopRecord = recordSurfaceNodes();
    this.world = new World(this.track, this.assets, this.r.quality.world, this.impostors);
    this.releaseNodes = stopRecord();
    // Models that arrived in background mode are in this world now: the parts they replaced can go.
    this.worldPending = false;
    this.assets.releaseRetired();
    this.r.scene.add(this.world.group);
    this.atmosphere?.dispose();
    this.atmosphere = new Atmosphere(this.track, this.r.sunDir, this.r.quality.atmosphere, this.r.haze);
    this.r.scene.add(this.atmosphere.group);
    this.props?.dispose();
    const vf = this.assets.venue();
    this.props = new RaceProps(this.track, { hut: !vf.start, board: !vf.finish });
    this.r.scene.add(this.props.group);
    this.props.setHotSeat(loadHotSeat(this.track.seed));
    // A rebuild for the same track (a quality change in a race) keeps the start gate and the board as they are.
    const keep = this.venue && this.venue.trackSeed === this.track.seed ? this.venue.keepState() : null;
    this.venue?.dispose();
    this.venue = null;
    if (vf.start || vf.finish || vf.dressing || vf.crowd) {
      try {
        if (venueDebug.fail) throw new Error('venue failure forced by the debug switch');
        this.venue = new Venue(this.track, this.assets, this.world, this.r.quality, raceCourse(this.track));
        this.r.scene.add(this.venue.group);
        this.venue.setHotSeat(loadHotSeat(this.track.seed));
        if (keep) this.venue.restoreState(keep);
        // Compile the venue pipelines now, so the first countdown does not stall on them.
        // (`?debug=1&precompile=0` leaves it out, to measure the stall it removes.)
        if (!(this.debug && new URLSearchParams(location.search).get('precompile') === '0'))
          void this.r.renderer.compileAsync(this.venue.group, this.r.camera, this.r.scene).catch((err) => console.warn('[downhill] venue precompile failed', err));
      } catch (err) {
        console.warn('[downhill] the race venue failed, the code-made props take its place', err);
        this.venue = null;
        // The code-made hut, board, tape and gates stand in for the venue files.
        this.props.dispose();
        this.props = new RaceProps(this.track);
        this.r.scene.add(this.props.group);
        this.props.setHotSeat(loadHotSeat(this.track.seed));
        this.world.useCodeMadeProps();
      }
    }
    if (!this.helmetCam) this.helmetCam = new HelmetCamera(this.r.camera);
    if (!this.cam) this.cam = new ChaseCamera(this.r.camera, this.track);
    else this.cam.setTrack(this.track);
    this.applyCondition(want);
    console.info(`[downhill] track ${seed} built in ${Math.round(performance.now() - t0)} ms`, this.world.stats);
  }

  // ================================================================== modes

  /** The name in the menu field (it may not have fired its change event yet), saved as the player's name. */
  private playerName(): string {
    const v = this.ui.el.name.value.trim().slice(0, 16);
    if (v && v !== this.settings.name) {
      this.settings.name = v;
      this.saveSettings();
    }
    return this.settings.name;
  }

  /** Today's daily: the seed field shows the daily seed, the mode is Race, and the result is recorded as ranked or practice. */
  private startDaily() {
    this.hub.dismissChallenge();
    this.ui.el.seed.value = dailySeedText(dayKey(Date.now()));
    this.ui.el.modeRace.checked = true;
    this.ui.el.modeRace.dispatchEvent(new Event('change'));
    this.startSolo();
  }

  /** A friend's challenge: their seed (the daily seed when they rode the daily), Race mode, their ghost as the target. */
  private startChallenge(ch: Challenge) {
    this.challengeNext = ch;
    this.ui.el.seed.value = ch.day && dailySeed(ch.day) === ch.seed ? dailySeedText(ch.day) : `#${ch.seed}`;
    this.ui.el.modeRace.checked = true;
    this.ui.el.modeRace.dispatchEvent(new Event('change'));
    this.startSolo();
  }

  /** Background assets: models and the sky that arrived are applied between runs, never during one. */
  private maybeUpgradeWorld(): Promise<void> | null {
    if (!this.upgrading && this.assets.hasDeferredReady()) {
      this.upgrading = this.upgradeWorld().finally(() => {
        this.upgrading = null;
      });
    }
    return this.upgrading;
  }

  /** True when no run is on and no room is open: the world may be built again. */
  private canRebuildWorld() {
    return !this.net && (this.phase === 'menu' || this.phase === 'results');
  }

  /** Build the world again from the new models, and free what they replaced. */
  private rebuildWorld() {
    this.buildTrack(this.track.seed, true);
  }

  /** Counts the solo starts that wait for a model upgrade: a newer one, or a room, cancels the older. */
  private soloToken = 0;

  private async upgradeWorld() {
    this.ui.downloadChip('Loading the new models…', 1);
    try {
      await this.assets.applyDeferred();
      this.r.setEnvironment(this.assets);
      // The player may have started a room or a race while the files decoded: then the world waits for the next menu.
      if (this.canRebuildWorld()) this.rebuildWorld();
      else this.worldPending = true;
    } catch (err) {
      console.warn('[downhill] applying the downloaded models failed', err);
    }
    this.ui.downloadChip(this.assets.backgroundBusy ? 'Downloading…' : null, 1);
  }

  private startSolo() {
    // Models that arrived while the player rode are applied before the next run.
    const up = this.maybeUpgradeWorld();
    if (up) {
      this.ui.toast('Loading the new models…', 2);
      // The solo start goes on only when the player is still where they were (not in a room or a race meanwhile).
      const phase = this.phase;
      const token = ++this.soloToken;
      void up.then(() => {
        if (token === this.soloToken && this.phase === phase && !this.net) this.startSolo();
      });
      return;
    }
    this.soloToken++;
    this.leaveNet();
    const seedText = (this.ui.el.seed.value || this.settings.seed).trim();
    const seed = parseSeed(seedText);
    // A challenge applies to its own seed only. The daily counts when the seed text is today's.
    const ch = this.challengeNext ?? (this.hub.challenge && this.hub.challenge.seed === seed ? this.hub.challenge : null);
    this.challengeNext = null;
    const dk = dailyKeyOfText(seedText);
    this.soloRun = { daily: dk !== null && dk === dayKey(Date.now()) ? dk : null, challenge: ch && ch.seed === seed ? ch : null, seedText };
    // The daily rides the track's own condition (every player the same). A challenge rides the condition (and the wear)
    // of its link. Else the menu choice.
    const cond = this.soloRun.challenge ? this.soloRun.challenge.condition : this.soloRun.daily ? resolveCondition(seed, 'auto') : resolveCondition(seed, this.settings.condition);
    this.buildTrack(seed, false, cond, this.soloRun.challenge?.wear ?? 0);
    this.selfId = 'me';
    const players: PlayerInfo[] = [{ id: 'me', name: this.playerName(), slot: 0 }];
    for (let i = 1; i <= 3; i++) players.push({ id: `ai-${i}`, name: AI_NAMES[i - 1], slot: i, ai: true });
    this.setupRace(players, true, undefined, this.settings.mode);
  }

  /** A run of a race weekend: the venue seed, the weather and the wear of the rider's start slot, the rival ghost. */
  private startWeekendRun(run: WeekendRun) {
    const up = this.maybeUpgradeWorld();
    if (up) {
      this.ui.toast('Loading the new models…', 2);
      const token = ++this.soloToken;
      void up.then(() => {
        if (token === this.soloToken && !this.net) this.startWeekendRun(run);
      });
      return;
    }
    this.soloToken++;
    this.leaveNet();
    this.hub.dismissChallenge();
    this.soloRun = { daily: null, challenge: null, seedText: run.seedText, weekend: run };
    this.buildTrack(run.seed, false, run.cond, run.wear, run.rain ?? 1);
    this.selfId = 'me';
    // The field rides in the worker: only the player is on the course (the rival rides as a ghost).
    this.setupRace([{ id: 'me', name: this.playerName(), slot: 0 }], true, undefined, 'race');
  }

  /** The weekend screen (between the runs of a weekend). */
  private showWeekend() {
    this.leaveNet();
    this.clearRace();
    this.phase = 'menu';
    this.paused = false;
    this.input.enabled = true;
    this.ui.showHud(false, false);
    this.ui.show('weekend');
  }

  /** The local rider leaves a weekend run (quit or the results screen): the time goes to the weekend. */
  private endWeekendRun(): boolean {
    const run = this.soloRun?.weekend;
    if (!run || !this.weekend.riding) return false;
    const t = this.local?.finishTime ?? null;
    this.weekend.runDone(t);
    return true;
  }

  private async hostRoom() {
    this.leaveNet();
    this.ui.el.host.disabled = true;
    try {
      const seedText = this.ui.el.seed.value || this.settings.seed;
      const net = await NetSession.host(this.playerName(), this.broker, parseSeed(seedText));
      net.mode = this.settings.mode;
      net.cond = resolveCondition(net.seed, this.settings.condition);
      this.ui.el.lobbyCond.value = this.settings.condition;
      this.attachNet(net);
      this.ui.el.lobbySeed.value = seedText;
      this.toLobby();
    } catch (err) {
      this.ui.error((err as Error).message);
    } finally {
      this.ui.el.host.disabled = false;
    }
  }

  private async joinRoom(code: string) {
    if (!code.trim()) {
      this.ui.error('Enter the room code from the host.');
      return;
    }
    this.leaveNet();
    this.ui.el.join.disabled = true;
    try {
      const net = await NetSession.join(code, this.playerName(), this.broker);
      this.attachNet(net);
      this.toLobby();
      this.buildTrack(net.seed, false, net.cond);
    } catch (err) {
      this.ui.error((err as Error).message);
    } finally {
      this.ui.el.join.disabled = false;
    }
  }

  private attachNet(net: NetSession) {
    this.net = net;
    this.hostLost = false;
    this.selfId = net.selfId;
    net.setHandlers({
      lobby: (_players, seed, _fillAi, mode, cond) => {
        this.mode = mode;
        this.ui.setMode(mode);
        if (!net.isHost && (this.phase === 'race' || this.phase === 'countdown' || this.phase === 'results')) this.toLobby();
        if (this.phase === 'lobby') {
          this.refreshLobby();
          if (!net.isHost) this.buildTrack(seed, false, cond);
        }
      },
      start: (seed, players, countdown, mode, cond) => {
        net.inRace = true;
        const t0 = performance.now();
        this.buildTrack(seed, false, cond);
        const lost = (performance.now() - t0) / 1000;
        this.setupRace(players, false, Math.max(0.5, countdown - lost), mode);
      },
      state: (id, st) => this.onRemoteState(id, st),
      canFinish: (id, time, pen) => this.acceptFinish(id, time, pen),
      finish: (id, time, score, assisted) => {
        const e = this.riders.find((r) => r.id === id);
        if (e && e.finishTime === null) {
          if (e.kind === 'remote' && !e.isAi) e.assisted = assisted;
          e.finishTime = time;
          e.score = score;
          if (e.kind === 'remote') this.race?.finished(e, time);
        }
      },
      canSplit: (id, i, time, pen) => this.acceptSplit(id, i, time, pen),
      split: (id, i, time, assisted) => {
        const e = this.riders.find((r) => r.id === id);
        if (e && e.kind === 'remote') {
          if (!e.isAi && assisted) e.assisted = true;
          this.race?.remoteSplit(id, e.name, i, time, this.local);
        }
      },
      hotseat: (hot) => {
        this.race?.setRoomHotSeat(hot);
      },
      results: (rows, final) => {
        this.hostRows = rows;
        // The host knows who rides with assists: a client that missed a split still learns it here.
        for (const row of rows) {
          const e = this.riders.find((r) => r.id === row.id);
          if (e && e.kind === 'remote' && !e.isAi && row.as) e.assisted = true;
        }
        this.resultsFinal = final;
        if (this.phase === 'results') this.showResults();
      },
      hit: (from, to, h) => this.onNetHit(from, to, h),
      left: (id) => this.removeRider(id),
      hostLost: () => {
        this.hostLost = true;
        this.ui.error('The host left. Your race goes on; results are local.');
        if (this.phase === 'lobby') this.toMenu();
      },
      error: (msg) => this.ui.error(msg),
    });
    // Host keeps lobby state on the client side too.
    if (!net.isHost) net.inRace = false;
  }

  private refreshLobby() {
    const net = this.net;
    if (!net) return;
    this.ui.lobby(net.code, net.players, net.selfId, net.isHost, this.ui.el.lobbySeed.value || this.settings.seed, net.fillAi, brokerHost(this.broker));
    this.ui.el.lobbyMode.value = net.mode;
    this.ui.setText('lobby-mode', `Mode: ${net.mode === 'race' ? 'Race (timed run, ghosts)' : 'Head-to-head (contact, boost)'} · ${conditionLabel(net.cond)}`);
  }

  private toLobby() {
    this.clearRace();
    this.phase = 'lobby';
    this.ui.show('lobby');
    this.ui.showHud(false, false);
    if (this.net && !this.net.isHost) this.net.inRace = false;
    this.refreshLobby();
  }

  private hostStart() {
    const net = this.net;
    if (!net?.isHost) return;
    this.buildTrack(net.seed, false, net.cond);
    const players = net.startRace(net.mode === 'race' ? RACE_COUNTDOWN : COUNTDOWN);
    this.splitSeen.clear();
    this.setupRace(players, true, undefined, net.mode);
    if (net.mode === 'race' && this.roomHot) {
      net.publishHotSeat(this.roomHot);
      this.race?.setRoomHotSeat(this.roomHot);
    }
  }

  private leaveNet() {
    this.roomHot = null;
    if (this.net) {
      this.net.close();
      this.net = null;
    }
    this.hostLost = false;
  }

  private toMenu() {
    // Quitting a weekend run: a ranked run counts as not finished; then back to the weekend screen.
    if (this.phase !== 'menu' && this.endWeekendRun()) {
      this.soloRun = null;
      this.showWeekend();
      this.weekend.back();
      return;
    }
    this.leaveNet();
    this.clearRace();
    this.phase = 'menu';
    this.paused = false;
    this.input.enabled = true;
    this.ui.show('menu');
    this.ui.showHud(false, false);
    this.weekend?.menuLines();
    // Back from a weekend or a challenge: the menu shows the menu's condition and a track without ruts.
    if (this.track && (this.track.wear > 0 || this.track.condition !== resolveCondition(this.track.seed, this.settings.condition))) this.buildTrack(this.track.seed);
  }

  // ================================================================== race setup

  /** Watch the last run again (or the challenge ghost), with the broadcast cameras and the photo mode. */
  private openReplay(target: boolean) {
    if (this.phase !== 'results' || this.net) return;
    this.firstPerson = false;
    const ok = this.replays.open(
      {
        renderer: this.r,
        track: this.track,
        assets: this.assets,
        chase: this.cam,
        helmet: this.helmetCam,
        seedLabel: this.soloRun?.seedText ?? String(this.track.seed),
        blocked: this.world ? (x, z, r) => this.world!.blockedAt(x, z, r) : undefined,
        hideGame: (on) => {
          for (const r of this.riders) r.view.setHidden(on);
          this.race?.setGhostsVisible(on ? false : this.settings.ghosts);
          this.juice.update(0, null);
        },
        onExit: () => {
          this.cam.setTrack(this.track);
          this.r.blurAmount.value = 0;
        },
      },
      target ? this.race?.challengeRun ?? null : null,
    );
    if (!ok) this.ui.toast('No replay of this run', 1.5);
  }

  private clearRace() {
    this.replays.close();
    for (const r of this.riders) {
      r.view.dispose();
      this.ui.removeTag(r.id);
    }
    this.riders = [];
    this.local = null;
    this.autopilot = null;
    this.pendingTakedowns = [];
    this.hitSentAt.clear();
    this.contact.reset();
    this.contactLog = [];
    this.debugHeld.clear();
    this.race?.dispose();
    this.race = null;
    this.input.gameActive = false;
    this.ui.resetHud();
  }

  private setupRace(players: PlayerInfo[], simulateAi: boolean, countdown?: number, mode: GameMode = this.mode) {
    this.clearRace();
    // A room race is not a solo run: the daily, the challenge and the seed text of the last solo run do not apply.
    if (this.net) this.soloRun = null;
    this.mode = mode;
    this.ui.setMode(mode);
    const race = mode === 'race';
    // The assists are fixed for the whole run.
    this.runAssists = race ? { ...this.settings.assists } : { ...PRESETS.pro };
    this.ui.setAssisted(race && isAssisted(this.runAssists));
    countdown ??= race ? RACE_COUNTDOWN : COUNTDOWN;
    const tr = this.track;
    const profiles = makeAiProfiles(tr.seed, 6);
    let aiIndex = 0;
    for (const p of players) {
      const view = new RiderView(this.assets, p.slot);
      view.addTo(this.r.scene);
      view.setShadows(this.r.quality.shadows);
      const entry: RiderEntry = {
        id: p.id,
        name: p.name,
        slot: p.slot,
        kind: 'remote',
        isAi: !!p.ai,
        view,
        pose: emptyPose(),
        finishTime: null,
        assisted: p.id === this.selfId && race && isAssisted(this.runAssists),
        score: 0,
        lastStateAt: performance.now(),
        credS: tr.startS,
        contact: { id: p.id, name: p.name, sim: null, pose: emptyPose(), vx: 0, vz: 0, active: false },
        nb: { id: p.id, s: tr.startS, d: 0, x: 0, z: 0, speed: 0, active: false },
        trail: [],
        hitAt: new Map(),
        takedownAt: new Map(),
        watch: new MotionWatch(),
      };
      entry.contact.pose = entry.pose;
      // Head-to-head: the start grid, two riders per row, so no two bikes overlap at the gate. Race: every rider
      // leaves the start hut on the same line (the others are ghosts).
      const slot = race ? { s: tr.startS, d: 0 } : startSlot(tr, p.slot);
      if (p.id === this.selfId || (p.ai && simulateAi)) {
        const sim = new BikeSim(tr, mode);
        sim.lane = slot.d;
        sim.placeAt(slot.s, slot.d, 0);
        // Realism (flat tyres, arm pump) for the riders this machine simulates, Race only. Each run gets its own
        // mechanicals stream (track seed, slot and the run count).
        sim.realism = race && this.settings.realism;
        // The bike setup: the player's from the settings, an AI rider's own choice for the condition.
        sim.setup = p.id === this.selfId ? { ...this.settings.setup } : aiSetup(profiles[aiIndex % profiles.length], tr);
        sim.seedMechanicals((tr.seed ^ Math.imul(p.slot + 1, 0x9e3779b1) ^ Math.imul(++this.runCount, 0x85ebca6b)) >>> 0);
        entry.sim = sim;
        entry.contact.sim = sim;
        entry.kind = p.id === this.selfId ? 'local' : 'ai';
        if (entry.kind === 'ai') {
          entry.ctl = new AiController(tr, sim, profiles[aiIndex++ % profiles.length]);
          entry.ctl.selfId = p.id;
          entry.ctl.others = race ? [] : this.neighbours;
        }
        sim.pose(entry.pose);
      } else {
        entry.buffer = new SnapshotBuffer();
        // Until the first state arrives, show them on the start grid.
        const pt = tr.pointXZ(slot.s, slot.d);
        Object.assign(entry.pose, emptyPose(), { x: pt.x, z: pt.z, y: tr.surface(pt.x, pt.z, 0).h, yaw: tr.yawAt(slot.s), s: slot.s });
      }
      view.update(entry.pose, 0);
      this.riders.push(entry);
      if (entry.kind === 'local') this.local = entry;
    }
    this.neighbours.length = 0;
    for (const r of this.riders) this.neighbours.push(r.nb);
    if (race) {
      const net = this.net;
      this.race = new RaceRun({
        track: tr,
        scene: this.r.scene,
        assets: this.assets,
        ui: this.ui,
        audio: this.audio,
        input: this.input,
        selfId: this.selfId,
        ghosts: this.settings.ghosts,
        tips: this.settings.tips,
        solo: !net,
        assists: this.runAssists,
        daily: !net ? this.soloRun?.daily ?? null : null,
        challenge: !net ? this.soloRun?.challenge ?? null : null,
        practice: tr.condition !== tr.seededCondition,
        setup: this.settings.setup,
        rival: !net ? this.soloRun?.weekend?.rival ?? null : null,
        weekend: !net && !!this.soloRun?.weekend,
        sendSplit: net ? (id, i, time, pen, assisted) => !this.hostLost && net.sendSplit(id, i, time, pen, assisted) : undefined,
      });
      if (net?.isHost) this.startReference(tr.seed, tr.condition);
      for (const r of this.riders) {
        this.race.addRider(r);
        // Other riders are ghosts in Race: see-through, no contact.
        if (r.kind !== 'local') r.view.setGhost(true, 0.3);
      }
    }
    this.input.gameActive = true;
    this.r.lensDrops.clear();
    (document.activeElement as HTMLElement | null)?.blur?.();
    this.lastCountBeep = 99;
    if (this.local?.sim) {
      this.autopilot = new AiController(tr, this.local.sim, { skill: this.autopilotSkill, style: 0.7, line: 0, seed: 99 });
      this.autopilot.selfId = this.local.id;
      this.autopilot.others = race ? [] : this.neighbours;
    }
    this.raceTime = 0;
    this.lastSection = -1;
    this.lastLine = null;
    // Wall-clock countdown, so slow frames do not delay the start relative to other peers.
    this.countdownEnd = performance.now() + countdown * 1000;
    this.countdown = countdown;
    this.acc = 0;
    this.hostRows = null;
    this.resultsFinal = false;
    this.resultsShown = false;
    this.lastPublished = '';
    this.phase = 'countdown';
    this.venue?.resetStart();
    this.paused = false;
    this.input.enabled = true;
    this.ui.show('none');
    this.ui.showHud(true, this.touch);
    this.ui.resetHud();
    this.audio.unlock();
    this.input.runStart();
  }

  /**
   * A peer that sends nothing for 10 s during the race is treated as dropped, so
   * the race goes on for the others. The host also closes its connection.
   */
  private dropSilentPeers(now: number) {
    if (!this.net || this.phase === 'countdown') return;
    for (const r of [...this.riders]) {
      if (r.kind !== 'remote' || r.finishTime !== null || now - r.lastStateAt < 10000) continue;
      if (this.net.isHost && !this.hostLost) this.net.dropPeer(r.id);
      this.removeRider(r.id);
    }
  }

  /** Host: is this finish message from a remote rider believable? */
  private acceptFinish(id: string, time: number, pen = 0): number | null {
    if (!this.net?.isHost || (this.phase !== 'race' && this.phase !== 'results') || this.resultsFinal) return null;
    const e = this.riders.find((r) => r.id === id);
    if (!e || e.kind !== 'remote' || e.isAi || e.finishTime !== null) return null;
    const tr = this.track;
    const wall = (performance.now() - this.countdownEnd) / 1000;
    // The rider's clock starts a little after ours (the start message takes time to arrive).
    if (!(time <= wall + 2.5)) return null;
    // The rider must have reported a position past every checkpoint and at the finish.
    const lastCp = tr.checkpoints.length ? tr.checkpoints[tr.checkpoints.length - 1] : tr.startS;
    if (!(e.credS >= lastCp && e.credS >= tr.finishS - 15)) return null;
    // Penalties (Race resets) come in 5 s steps and never go down.
    const seen = this.splitSeen.get(id);
    if (pen % 5 !== 0 || (seen && pen < seen.pen)) return null;
    // A low time is not rejected (a hidden tab or a slow device runs the rider's clock slow),
    // but it is raised to what the host can believe, so it cannot beat honest riders by much.
    return believedTime(this.mode, time, pen, wall, tr.finishS - tr.startS, this.mode === 'race' && this.refTime ? REF_FLOOR.finish * this.refTime : 0);
  }

  /** Host: is this split message from a remote rider believable? Returns the split time (penalty in it), or null. */
  private acceptSplit(id: string, i: number, time: number, pen: number): number | null {
    if (!this.net?.isHost || this.mode !== 'race' || !this.race || (this.phase !== 'race' && this.phase !== 'results')) return null;
    const e = this.riders.find((r) => r.id === id);
    if (!e || e.kind !== 'remote' || e.isAi || e.finishTime !== null) return null;
    const seen = this.splitSeen.get(id) ?? { last: -1, time: 0, pen: 0 };
    const v = checkSplit(i, time, pen, {
      splitS: this.race.course.splits,
      mode: this.mode,
      finishS: this.track.finishS,
      refTime: this.refTime,
      startS: this.track.startS,
      credS: e.credS,
      wall: (performance.now() - this.countdownEnd) / 1000,
      last: seen.last,
      lastTime: seen.time,
      lastPen: seen.pen,
    });
    if (!v.ok) {
      this.logContact(`split ${i} from ${id} ignored: ${v.reason}`);
      this.splitStats.ignored++;
      this.splitStats.lastIgnored = v.reason;
      return null;
    }
    this.splitStats.accepted++;
    this.splitSeen.set(id, { last: i, time, pen });
    this.race.remoteSplit(id, e.name, i, v.time, this.local);
    return v.time;
  }
  private splitStats = { accepted: 0, ignored: 0, lastIgnored: '' };

  /** Host, Race: the fastest AI time on this seed (s), from a worker. It sets a floor for the times of remote riders. */
  private refTime: number | null = null;
  private refWorker: Worker | null = null;

  private startReference(seed: number, cond: Condition) {
    this.refWorker?.terminate();
    this.refWorker = null;
    this.refTime = null;
    try {
      const w = new Worker(new URL('./race/reference.worker.ts', import.meta.url), { type: 'module' });
      w.onmessage = (e: MessageEvent<{ seed: number; time: number | null }>) => {
        if (e.data.seed === seed && typeof e.data.time === 'number' && e.data.time > 20) this.refTime = e.data.time;
        w.terminate();
        if (this.refWorker === w) this.refWorker = null;
      };
      w.onerror = () => {
        w.terminate();
        if (this.refWorker === w) this.refWorker = null;
      };
      w.postMessage({ seed, cond });
      this.refWorker = w;
    } catch {
      /* no worker: the progress limit and the clock floor stay */
    }
  }

  private removeRider(id: string) {
    const i = this.riders.findIndex((r) => r.id === id);
    if (i < 0) return;
    const r = this.riders[i];
    r.view.dispose();
    this.ui.removeTag(id);
    this.riders.splice(i, 1);
    this.ui.toast(`${r.name} left the race`);
  }

  private onRemoteState(id: string, st: NetState) {
    const e = this.riders.find((r) => r.id === id);
    if (!e || e.kind !== 'remote' || !e.buffer) return;
    const now = performance.now();
    const pose = emptyPose();
    const d = decodePose(st, pose);
    if (this.net?.isHost) {
      // Host: remember how far the rider can really be by now (used to check a finish).
      const wall = Math.max(0, (now - this.countdownEnd) / 1000);
      e.credS = Math.max(e.credS, Math.min(pose.s, this.track.startS + creditedProgress(this.mode, wall)));
    }
    e.buffer.push(now, pose);
    e.watch.push(now, pose.x, pose.z, pose.speed);
    e.lastStateAt = now;
    if (d.finishTime !== null && e.finishTime === null) {
      e.finishTime = d.finishTime;
      this.race?.finished(e, d.finishTime);
    }
    e.score = d.score;
  }

  // ================================================================== frame

  private frame() {
    const now = performance.now();
    const dt = Math.min(0.1, (now - this.last) / 1000);
    this.last = now;
    this.clock += dt;
    this.fps = this.fps * 0.95 + (dt > 0 ? 1 / dt : 60) * 0.05;
    this.frameInput = this.input.poll(dt);
    this.metaInput(now);

    if (this.phase === 'menu' || this.phase === 'lobby' || this.phase === 'boot') {
      if (this.firstPerson) {
        this.firstPerson = false;
        this.r.camera.layers.enable(HELMET_LAYER);
        this.r.setHelmetLens(false);
      }
      this.hub.tickMenu(now);
      this.weekend.tick(now);
      this.juice.update(dt, null);
      this.cam.flyover(this.clock, dt);
      this.r.followSun(this.r.camera.position);
      this.audio.update(0, false, true, false, false);
      this.speedlines.draw(0, false);
    } else if (this.replays.active) {
      this.replays.frame(dt);
    } else if (!this.paused) {
      this.updateRace(dt * this.debugSpeed, now);
    }
    // First visit: real textures swap in one surface per frame, and only when the frame is not slow.
    if (dt < 0.03) this.assets.tickUpgrades();
    if (this.canRebuildWorld() && this.worldPending) this.rebuildWorld();
    else if (this.phase === 'menu') this.maybeUpgradeWorld();
    this.ui.tick(dt);
    if (this.debugCam) {
      const c = this.debugCam;
      const tr = this.track;
      const p = tr.pointXZ(c.s, c.d);
      const q = tr.pointXZ(c.ls, c.ld);
      const y0 = tr.surface(p.x, p.z, c.s / 2, false).h;
      const y1 = tr.surface(q.x, q.z, c.ls / 2, false).h;
      this.r.camera.position.set(p.x, y0 + c.h, p.z);
      this.r.camera.lookAt(q.x, y1 + c.lh, q.z);
      this.r.followSun(this.r.camera.position);
    }
    if (this.sideCam && this.local) {
      const p = this.local.pose;
      const fx = Math.sin(p.yaw);
      const fz = -Math.cos(p.yaw);
      const c = this.sideCam;
      this.r.camera.position.set(p.x - fz * c.right + fx * c.ahead, p.y + c.up, p.z + fx * c.right + fz * c.ahead);
      this.r.camera.lookAt(p.x, p.y + 0.9, p.z);
    }
    this.juice.applyShake(this.r.camera, dt);
    // Rain drops and mud on the lens of the helmet or chest camera (the chase camera and the menu have none).
    const onRider = this.firstPerson && (this.phase === 'race' || this.phase === 'countdown') && !this.replays.active;
    this.r.lensDrops.update(this.paused ? 0 : dt, this.track?.condition === 'wet' ? 1 : 0, this.local?.pose.speed ?? 0, onRider, this.r.lensFx);
    // A dry or damp track shows no drops (the pipeline always has the read; the uniform keeps it off).
    this.r.lensWet.value = this.r.lensFx && this.track?.condition === 'wet' ? this.r.lensDrops.strength : 0;
    this.r.camera.updateMatrixWorld();
    // A camera jump (respawn, reset) gives one frame of huge motion vectors: no blur on that frame.
    if (this.r.camera.position.distanceToSquared(this.lastCamPos) > 225) this.r.blurAmount.value = 0;
    this.lastCamPos.copy(this.r.camera.position);
    this.world?.update(this.r.camera);
    this.venue?.update(dt, this.r.camera, this.local?.pose.s ?? -1e9, this.phase === 'race');
    this.atmosphere?.update(this.r.camera, this.riders, this.phase === 'race' || this.phase === 'results' ? dt : 0);
    this.r.render();
    // Boot timing (time since the navigation started): the first frames of the game are drawn.
    if (this.frames < 3) {
      this.frames++;
      const b = (window as unknown as { __boot?: Record<string, number> }).__boot;
      if (b) b[`frame${this.frames}`] = Math.round(performance.now());
    }
  }

  private frames = 0;

  /** Debug: the skill of the autopilot (1 = a fast AI rider). */
  private autopilotSkill = 1;
  /** Debug: simulation speed-up for the browser checks (1 = real time). */
  private debugSpeed = 1;
  /** Touch: a swipe down shows the splits for a few seconds. */
  private splitsUntil = 0;

  /** Pause, help, ghosts and the gamepad rebinding: they work on every frame, also while paused. */
  private metaInput(now: number) {
    this.pollRebind(now);
    const inRace = this.phase === 'race' || this.phase === 'countdown';
    const inp = this.input;
    if (!inRace) return;
    if (inp.pressed('pause')) {
      if (this.helpOpen) this.setHelp(false);
      else this.setPaused(!this.paused);
    }
    if (inp.pressed('help')) this.setHelp(!this.helpOpen);
    if (inp.pressed('ghost') && this.mode === 'race') {
      this.settings.ghosts = !this.settings.ghosts;
      this.ui.el.ghosts.checked = this.settings.ghosts;
      this.race?.setGhostsVisible(this.settings.ghosts);
      this.ui.toast(this.settings.ghosts ? 'Ghosts on' : 'Ghosts off', 1);
      this.saveSettings();
    }
    if (inp.pressed('splits') && inp.lastDevice === 'touch') this.splitsUntil = now + 3500;
  }

  private updateRace(dt: number, now: number) {
    const input = this.frameInput;
    const local = this.local;
    const racing = this.mode === 'race';

    if (this.phase === 'countdown') {
      const before = Math.ceil(this.countdown);
      this.countdown = (this.countdownEnd - now) / 1000;
      const after = Math.ceil(this.countdown);
      // Race: five short beeps, then the long one; Head-to-head: three and GO.
      const beeps = racing ? 5 : 3;
      if (after !== before && after > 0 && after <= beeps && after < this.lastCountBeep) {
        this.lastCountBeep = after;
        if (racing) this.audio.startBeep(false);
        else this.audio.play('beep', 1);
        this.venue?.startBeep(beeps - after + 1, beeps, String(after));
      }
      if (this.countdown <= 0) {
        this.phase = 'race';
        this.input.runStart();
        for (const r of this.riders) r.lastStateAt = now;
        if (racing) this.audio.startBeep(true);
        else this.audio.play('beep', 2);
        this.venue?.startBeep(beeps + 1, beeps, 'GO');
        this.race?.start(local);
        this.replays.start(this.track.seed, this.mode);
        const bootStats = (window as unknown as { __boot?: Record<string, number> }).__boot;
        if (bootStats && bootStats.go === undefined) bootStats.go = Math.round(performance.now());
        this.ui.countdown('GO!');
        setTimeout(() => this.ui.countdown(''), 700);
      } else {
        this.ui.countdown(after <= beeps ? String(after) : '');
        this.race?.countdownFrame(this.keysLine());
      }
    }
    const locked = this.phase === 'countdown';

    // Rubber-band the AI a little around the local rider.
    const ls = local?.sim?.s ?? local?.pose.s ?? 0;
    for (const r of this.riders) {
      // Race: AI riders are honest time references (no rubber band).
      if (r.ctl && r.sim) r.ctl.rubber = racing ? 0 : clamp((ls - r.sim.s) / 900, -0.1, 0.12);
    }
    this.updateNeighbours(now);

    // Fixed-step simulation for riders we own.
    if (input.reset && local?.sim) local.sim.requestReset();
    this.acc += dt;
    if (this.shotFreeze) this.acc = 0;
    let steps = 0;
    while (this.acc >= STEP && steps < 10) {
      this.acc -= STEP;
      steps++;
      // The race clock is the simulated time, so a slow device is not penalised for dropped steps.
      if (!locked) this.raceTime += STEP;
      for (const r of this.riders) {
        if (!r.sim) continue;
        let inp: RiderInput;
        if (r.kind === 'ai') inp = r.ctl!.update(STEP);
        else if (r.sim.finished) inp = this.coastInput();
        else if (this.autopilotOn && this.autopilot) inp = this.autopilot.update(STEP);
        else inp = r.kind === 'local' && racing ? applyAssists(this.runAssists, input, r.sim, this.track) : input;
        if (r.sim.crashed) this.debugHeld.delete(r.id);
        const held = this.debugHeld.size > 0 && this.debugHeld.has(r.id);
        r.sim.step(inp, STEP, locked || held);
        if (r.sim.events.length) this.handleEvents(r, r.sim.events);
        r.sim.events.length = 0;
        if (this.race && !locked) this.race.afterStep(r, this.raceTime);
      }
      // Race riders are ghosts: no contact.
      if (!locked && !racing) this.contactStep(now);
    }
    if (steps === 10) this.acc = 0;
    if (racing && this.phase === 'race' && this.runAssists.warn && local?.sim && washWarning(local.sim) && now - this.washAt > 900) {
      this.washAt = now;
      this.input.rumble(0.6, 0.8, 160);
      this.ui.washFlash();
    }

    // The local rider's pedalling turns the cranks (and silences the freehub, see audio.update below).
    if (local) local.view.setPedalHint(!local.sim?.finished && (this.autopilotOn ? 0.5 : input.pedal) > 0.1);
    // Poses: own riders from the sim, remote ones from the snapshot buffer.
    for (const r of this.riders) {
      if (r.sim) r.sim.pose(r.pose);
      else if (r.buffer) {
        r.buffer.sample(now, r.pose);
        // The network sends the pitch of the ground only; add the roots and stones from our own track.
        if (r.pose.grounded) {
          const sf = this.track.surface(r.pose.x, r.pose.z, Math.floor(r.pose.s / TRACK_STEP), false, false);
          r.pose.pitch += this.track.detailPitch(sf.s, sf.d);
        }
      }
      r.view.update(r.pose, dt, this.r.camera.position);
    }
    if (this.phase === 'race') this.replays.capture(this.raceTime, this.riders, this.firstPerson ? this.mount : 'chase', racing);
    this.afterContactFrame(now);
    this.race?.frame(dt, this.phase === 'countdown' ? 0 : this.raceTime, this.riders, this.local, this.input.isHeld('splits') || now < this.splitsUntil, this.r.camera);

    // Camera, sun, speed effects, audio.
    if (local) {
      const p = local.pose;
      if (this.input.cameraPressed) {
        // Helmet -> chest -> chase -> helmet.
        const order: CameraChoice[] = ['helmet', 'chest', 'chase'];
        this.settings.camera = order[(order.indexOf(this.settings.camera) + 1) % order.length];
        this.r.setHelmetLens(false);
        this.ui.toast(`${this.settings.camera[0].toUpperCase()}${this.settings.camera.slice(1)} camera`, 1);
        this.saveSettings();
        this.ui.el.camera.value = this.settings.camera;
      }
      // The chase camera takes over for a crash and the respawn after it, and for the results.
      const mount = this.settings.camera === 'chest' ? 'chest' : 'helmet';
      const wantHelmet = this.settings.camera !== 'chase' && this.phase !== 'results' && p.crash <= 0 && !p.ghost && !local.sim?.crashed;
      const cv = local.view.character;
      let usingHelmet = false;
      if (wantHelmet && cv) {
        if (mount !== this.mount) {
          this.mount = mount;
          this.helmetCam.reset();
          if (this.firstPerson) {
            this.r.setLens(mount);
            cv.setFirstPerson(true, mount);
          }
        }
        usingHelmet = this.helmetCam.update(p, dt, cv, p.boosting, mount);
      }
      if (usingHelmet !== this.firstPerson) {
        this.firstPerson = usingHelmet;
        cv?.setFirstPerson(usingHelmet, mount);
        if (usingHelmet) this.r.camera.layers.disable(HELMET_LAYER);
        else {
          this.r.camera.layers.enable(HELMET_LAYER);
          this.r.camera.fov = 68;
          this.r.camera.updateProjectionMatrix();
        }
        this.r.setLens(usingHelmet ? mount : 'chase');
        this.helmetCam.reset();
        this.cam.setTrack(this.track);
      }
      if (!usingHelmet) {
        if (this.phase === 'results') this.cam.orbit(p, this.clock);
        else this.cam.update(p, dt, p.boosting);
      }
      // Another rider close to the helmet camera (leaning on us) is not drawn.
      if (usingHelmet) {
        const cp = this.r.camera.position;
        for (const r of this.riders) {
          if (r === local) continue;
          const dx = r.pose.x - cp.x;
          const dy = r.pose.y + 0.9 - cp.y;
          const dz = r.pose.z - cp.z;
          if (dx * dx + dy * dy + dz * dz < 1.8 * 1.8) r.view.object.visible = false;
        }
      }
      this.r.followSun(new Vector3(p.x, p.y, p.z));
      this.speedlines.draw(this.phase === 'results' ? 0 : p.speed, p.boosting);
      this.r.blurAmount.value = this.phase === 'results' ? 0 : clamp((p.speed - 14) / 26, 0, 1) * 0.35;
      this.audio.update(p.speed, p.grounded, local.sim?.onTrack ?? true, p.boosting, this.phase !== 'results', {
        pedal: (this.autopilotOn ? 0.5 : input.pedal) > 0.1,
        crowd: this.venue ? this.venue.crowdLevel(p.s) : this.race ? this.race.crowdNear(p.s) : this.crowdNear(p.s),
        slide: local.sim?.slide ?? 0,
      });
      const sim = local.sim!;
      if (sim.flatTyre !== 'none' && sim.grounded && !sim.crashed && this.phase === 'race') this.audio.rim(sim.speed, dt);
      if (sim.liveTrick && !sim.grounded) this.ui.trick(sim.liveTrick, null);
      const left = sim.resetIn();
      this.ui.warn(left !== null ? `Back to the course! ${left.toFixed(1)}${racing ? '  (+5 s)' : ''}` : '');
    }

    // Network send at ~20 Hz.
    if (this.net && !this.hostLost && this.phase !== 'countdown') {
      this.sendAcc += dt;
      if (this.sendAcc >= 0.05) {
        this.sendAcc = 0;
        const list: [string, NetState][] = [];
        for (const r of this.riders) {
          if (r.kind === 'local' || (r.kind === 'ai' && this.net.isHost)) {
            list.push([r.id, encodePose(r.pose, r.finishTime, r.sim?.totalScore ?? 0, r.sim?.groundPitch)]);
          }
        }
        this.net.sendStates(list);
      }
    }

    this.dropSilentPeers(now);
    this.updateJuice(dt, now);
    this.updateHud(now);
    this.updateResults(dt);
  }

  /** Roost, dust and the bend of the ferns follow the local rider; they stop when nothing rides. */
  private updateJuice(dt: number, now: number) {
    const l = this.local;
    const sim = l?.sim;
    if (!l || !sim || this.phase === 'countdown' || sim.finished) {
      this.juice.update(dt, null);
      return;
    }
    this.juice.update(dt, {
      pose: l.pose,
      brake: this.frameInput.brake,
      bank: this.track.bankAt(sim.s),
      steer: this.frameInput.steer,
      slide: sim.slide,
      rough: now < this.roughUntil,
    });
  }

  private coastInput(): RiderInput {
    const i = emptyInput();
    i.brake = 0.6;
    if (this.autopilot) i.steer = this.autopilot.update(STEP).steer;
    return i;
  }

  /** 0..1: how close the rider is to the start, a checkpoint or the finish, where spectators stand. */
  private crowdNear(s: number): number {
    const tr = this.track;
    let best = 1e9;
    for (const c of [tr.startS, ...tr.checkpoints, tr.finishS]) best = Math.min(best, Math.abs(s - c));
    return clamp(1 - best / 90, 0, 1);
  }

  private handleEvents(r: RiderEntry, events: SimEvent[]) {
    const isLocal = r.kind === 'local';
    for (const ev of events) {
      if (ev.type === 'finish') {
        r.view.setCelebrate(true);
        const pen = r.sim?.penalty ?? 0;
        r.finishTime = this.raceTime + pen;
        r.score = r.sim?.totalScore ?? 0;
        if (isLocal) {
          this.ui.toast(`FINISH!  ${formatSplit(r.finishTime)}`, 2.5);
          this.audio.play('beep', 2);
          // A ranked weekend time is saved at the finish line (a reload after it keeps the time).
          if (this.soloRun?.weekend && !this.net) this.weekend.runFinished(r.finishTime);
          this.net?.sendFinish(this.raceTime, r.score, pen, r.assisted);
        }
        this.race?.finished(r, r.finishTime);
        continue;
      }
      if (!isLocal) continue;
      this.race?.localEvent(r, ev);
      switch (ev.type) {
        case 'land':
          r.view.impact(ev.impact / 12);
          this.audio.play('land', ev.impact / 12);
          this.juice.landing(r.pose, ev.impact);
          if (ev.impact > 9) {
            // A big landing: a deep thump and a short shake of the camera.
            this.juice.shake(clamp((ev.impact - 7) / 10, 0.2, 1));
            this.audio.thump(clamp((ev.impact - 7) / 10, 0.3, 1));
          }
          this.cam.bump(clamp(ev.impact / 18, 0, 0.8));
          this.helmetCam.kick(clamp(ev.impact / 14, 0, 1));
          // In the mud a landing throws dirt onto the lens.
          if (this.track.condition === 'wet' && this.firstPerson && ev.impact > 4) this.r.lensDrops.addMud(ev.impact > 8 ? 4 : 2);
          this.input.rumble(clamp(ev.impact / 16, 0.1, 1), 0.3, 120);
          if (ev.verdict === 'cased') this.ui.trick('Cased!', null, true);
          else if (ev.verdict === 'flat' && ev.loss > 0.15) this.ui.trick('Flat landing', null, true);
          if (ev.trick) {
            this.ui.trick(ev.trick.perfect ? `${ev.trick.name} · Perfect!` : ev.trick.name, ev.trick.score);
            this.audio.trick(ev.trick.score);
          }
          break;
        case 'crash':
          this.audio.play('crash');
          this.cam.bump(1);
          this.input.rumble(1, 1, 450);
          this.ui.trick(ev.reason, null, true);
          break;
        case 'respawn':
          if (ev.reason === 'crash') this.ui.toast('Back on the bike', 1.2);
          else if (ev.penalty > 0) this.ui.toast(`Back to the course  +${ev.penalty} s`, 1.8);
          else this.ui.toast(ev.reason === 'offtrack' ? 'Reset to checkpoint' : 'Reset', 1.2);
          break;
        case 'dab':
          this.input.rumble(0.55, 0.45, 180);
          this.cam.bump(0.3);
          this.helmetCam.kick(0.4);
          this.ui.trick('Dab!', null, true);
          break;
        case 'roughBrake':
          this.roughUntil = performance.now() + 500;
          if (this.track.condition === 'wet' && this.firstPerson) this.r.lensDrops.addMud(1);
          this.input.rumble(0.2, 0.75, 110);
          break;
        case 'style':
          this.ui.trick(ev.name, null);
          break;
        case 'checkpoint':
          this.ui.toast(`Checkpoint ${ev.index + 1}  ·  ${formatSplit(this.raceTime)}`);
          this.audio.checkpoint();
          break;
        case 'flat':
          this.audio.flatTyre();
          this.input.rumble(0.8, 0.9, 260);
          this.ui.trick(`Flat ${ev.wheel} tyre!`, null, true);
          this.ui.comment('Puncture! Riding it out on the rim.', 4);
          break;
        case 'armpump':
          this.ui.toast('Arm pump! Less brake power: let go on the smooth parts', 2.6);
          break;
        case 'tape':
          this.input.rumble(0.35, 0.4, 120);
          this.ui.trick('Tape!', null, true);
          break;
        default:
          break;
      }
    }
  }

  private standings(): RiderEntry[] {
    return [...this.riders].sort((a, b) => {
      if (a.finishTime !== null && b.finishTime !== null) return a.finishTime - b.finishTime;
      if (a.finishTime !== null) return -1;
      if (b.finishTime !== null) return 1;
      return b.pose.s - a.pose.s;
    });
  }

  private updateHud(now: number) {
    const local = this.local;
    if (!local?.sim) return;
    if (now - this.lastHudTime < 50) return;
    this.lastHudTime = now;
    const order = this.standings();
    const tr = this.track;
    const sim = local.sim;
    const race = this.race;
    const splitsDone = race ? race.splitsOf(local.id).filter((x) => x !== undefined).length : 0;
    this.ui.hudUpdate({
      pos: order.indexOf(local) + 1,
      of: order.length,
      time: local.finishTime ?? this.raceTime + sim.penalty,
      speed: local.pose.speed,
      boost: sim.boost,
      score: sim.totalScore,
      cp: sim.lastCheckpoint + 1,
      cps: tr.checkpoints.length,
      boosting: sim.boosting,
      cpText: race ? `SPLIT ${splitsDone}/${race.course.splits.length}` : undefined,
      scoreText: race ? (sim.penalty > 0 ? `+${sim.penalty} s penalty` : '') : undefined,
    });
    // Section names: the name of each section as the rider enters it, and the line taken in a fork.
    const si = tr.sectionIndexAt(sim.s);
    if (si !== this.lastSection && this.phase === 'race') {
      this.lastSection = si;
      const sec = tr.sections[si];
      if (sec.kind !== 'start') this.ui.sectionName(sec.name, KIND_LABEL[sec.kind] ?? '');
    }
    if (sim.forkLine !== this.lastLine) {
      this.lastLine = sim.forkLine;
      const f = tr.forkAt(sim.s);
      if (sim.forkLine && f && tr.forkW(f, sim.s) > 0.6) this.ui.sectionName(`${sim.forkLine}-line`, sim.forkLine === 'A' ? 'FASTER · RISKIER' : 'SAFER · SLOWER', 1.6);
      else if (!sim.forkLine) this.lastLine = null;
    }
    this.ui.mechHud(!!race && sim.realism, sim.flatTyre !== 'none' ? `FLAT ${sim.flatTyre.toUpperCase()}` : '', sim.armPump);
    this.ui.progress(
      this.riders.map((r) => ({ id: r.id, slot: r.slot, frac: r.pose.s / tr.finishS, me: r === local })),
      (race ? race.course.splits : tr.checkpoints).map((c) => c / tr.finishS),
    );
    if (race) {
      this.props?.setHotSeat(race.hotSeat());
      this.venue?.setHotSeat(race.hotSeat());
      this.venue?.setResults(race.finishers());
    }
    // Name tags over other riders.
    const cam = this.r.camera;
    const w = window.innerWidth;
    const h = window.innerHeight;
    for (const r of this.riders) {
      if (r === local) continue;
      const v = this.projectV.set(r.pose.x, r.pose.y + 2.3, r.pose.z);
      const dist = v.distanceTo(cam.position);
      v.project(cam);
      const visible = v.z < 1 && dist < 220 && Math.abs(v.x) < 1.1 && Math.abs(v.y) < 1.1;
      this.ui.tag(r.id, r.name, r.slot, visible ? ((v.x + 1) / 2) * w : null, ((1 - v.y) / 2) * h);
    }
    if (this.net) {
      const stale = this.riders.filter((r) => r.kind === 'remote' && now - r.lastStateAt > 3000).length;
      this.ui.net(
        `room ${this.net.code} · ${this.net.isHost ? 'host' : 'client'} · peers ${this.net.connectedPeers}` +
          (stale ? ` · ${stale} waiting` : '') +
          (this.hostLost ? ' · host left' : '') +
          ` · ${Math.round(this.fps)} fps`,
      );
    }
  }

  // ================================================================== rider contact

  /** Where every rider is, for the AI traffic logic, and the contact state of the remote riders. */
  private updateNeighbours(now: number) {
    const tr = this.track;
    for (const r of this.riders) {
      const nb = r.nb;
      if (r.sim) {
        nb.s = r.sim.s;
        nb.d = r.sim.d;
        nb.x = r.sim.pos.x;
        nb.z = r.sim.pos.z;
        nb.speed = r.sim.speed;
        nb.active = !r.sim.crashed && r.sim.ghostTimer <= 0 && !r.sim.finished;
      } else {
        const p = r.pose;
        const sf = tr.surface(p.x, p.z, Math.floor(p.s / TRACK_STEP), false, false);
        nb.s = sf.s;
        nb.d = sf.d;
        nb.x = p.x;
        nb.z = p.z;
        nb.speed = p.speed;
        // A remote rider that sends nothing for a second is not solid (we do not know where it is).
        const fresh = now - r.lastStateAt < 1000;
        nb.active = fresh && p.crash <= 0 && !p.ghost && r.finishTime === null && !r.watch.suspect(now);
        r.contact.active = nb.active && this.debugRemoteContact && this.mode !== 'race';
        // Velocity: the reported speed along the bike, the sideways part from the snapshots (a shove lunge).
        const v = r.buffer ? r.buffer.velocity(now, this.tmpVel) : { x: 0, z: 0 };
        const fx = Math.sin(p.yaw);
        const fz = -Math.cos(p.yaw);
        const side = v.x * -fz + v.z * fx;
        r.contact.vx = fx * p.speed - fz * side;
        r.contact.vz = fz * p.speed + fx * side;
      }
    }
  }

  /** One fixed step of rider contact for the riders we own. */
  private contactStep(now: number) {
    if (this.riders.length < 2) return;
    const list = this.riders.map((r) => r.contact);
    this.contact.step(list, STEP);
    for (const e of this.contact.events) this.onContactEvent(e, now);
    this.contact.events.length = 0;
  }

  private entryOf(c: ContactRider): RiderEntry | undefined {
    return this.riders.find((r) => r.contact === c);
  }

  private logContact(text: string) {
    this.contactLog.push(`${this.raceTime.toFixed(2)} ${text}`);
    if (this.contactLog.length > 40) this.contactLog.shift();
  }

  private onContactEvent(e: ContactEvent, now: number) {
    const local = this.local;
    switch (e.type) {
      case 'bump': {
        this.logContact(`bump ${e.a.id} ${e.b.id} ${e.strength.toFixed(1)}`);
        const ea = this.entryOf(e.a);
        const eb = this.entryOf(e.b);
        if (ea === local || eb === local) {
          const k = clamp(e.strength / 6, 0.2, 1);
          this.audio.play('bump', k);
          this.cam.bump(0.25 * k);
          this.helmetCam.kick(0.35 * k);
          this.input.rumble(0.35 * k, 0.6 * k, 90);
          local?.view.impact(0.4 * k);
        }
        if (e.strength >= 1.5) {
          ea?.ctl?.provoke(e.b.id);
          eb?.ctl?.provoke(e.a.id);
        }
        break;
      }
      case 'shove': {
        this.logContact(`shove ${e.rider.id} -> ${e.target?.id ?? 'nobody'}`);
        const er = this.entryOf(e.rider);
        if (er === local) {
          this.audio.play('shove');
          if (!e.target) this.ui.toast('Nobody in reach', 0.6);
        }
        if (e.target) this.entryOf(e.target)?.ctl?.provoke(e.rider.id);
        break;
      }
      case 'takedown': {
        this.logContact(`takedown ${e.attacker.id} -> ${e.victim.id} (${e.kind})`);
        const att = this.entryOf(e.attacker);
        const vic = this.entryOf(e.victim);
        if (vic === local) this.input.rumble(1, 1, 500);
        if (att?.sim && vic) this.awardTakedown(att, vic);
        break;
      }
      case 'hit': {
        const att = this.entryOf(e.attacker);
        const vic = this.entryOf(e.victim);
        if (!att || !vic || !this.net || this.hostLost) break;
        const key = `${att.id}>${vic.id}`;
        if (now - (this.hitSentAt.get(key) ?? -1e9) < 700) break;
        this.hitSentAt.set(key, now);
        this.logContact(`hit sent ${att.id} -> ${vic.id} rel ${e.rel.toFixed(1)}`);
        this.hitStats.sent++;
        this.net.sendHit(att.id, vic.id, { x: e.x, z: e.z, rel: e.rel, time: this.raceTime });
        this.pendingTakedowns.push({ attacker: att, victimId: vic.id, until: now + 1500 });
        break;
      }
      case 'selfcrash':
        this.logContact(`selfcrash ${e.attacker.id} (${e.kind})`);
        break;
    }
  }

  /** Score and boost for a takedown; the HUD shows it when it is ours. */
  private awardTakedown(att: RiderEntry, vic: RiderEntry) {
    const sim = att.sim;
    if (!sim) return;
    sim.totalScore += CONTACT.takedownScore;
    sim.boost = Math.min(1, sim.boost + CONTACT.takedownBoost);
    att.score = sim.totalScore;
    if (att === this.local) {
      this.ui.trick('Takedown!', CONTACT.takedownScore);
      this.ui.toast(`You took down ${vic.name}`, 1.6);
      this.audio.takedown();
    }
  }

  /** Per frame: trails of our own riders, and hits we claimed that the victim has now confirmed with a crash. */
  private afterContactFrame(now: number) {
    for (const r of this.riders) {
      if (!r.sim) continue;
      r.trail.push({ t: now, x: r.sim.pos.x, z: r.sim.pos.z });
      while (r.trail.length && now - r.trail[0].t > 1500) r.trail.shift();
    }
    if (this.pendingTakedowns.length) {
      this.pendingTakedowns = this.pendingTakedowns.filter((p) => {
        const vic = this.riders.find((r) => r.id === p.victimId);
        if (vic && vic.pose.crash > 0) {
          this.logContact(`takedown confirmed ${p.attacker.id} -> ${vic.id}`);
          this.contact.stats.takedowns++;
          this.awardTakedown(p.attacker, vic);
          return false;
        }
        return now < p.until && !!vic;
      });
    }
  }

  /** A hit message for a rider we own: check it against our own view, then decide the crash ourselves. */
  private onNetHit(from: string, to: string, h: HitData) {
    this.hitStats.received++;
    const ignore = (why: string) => {
      this.hitStats.ignored++;
      this.hitStats.lastIgnored = why;
      this.logContact(`hit from ${from} ignored: ${why}`);
    };
    if (this.phase !== 'race') return ignore('not racing');
    const victim = this.riders.find((r) => r.id === to && r.sim && (r.kind === 'local' || (r.kind === 'ai' && !!this.net?.isHost)));
    const attacker = this.riders.find((r) => r.id === from);
    if (!victim?.sim || !attacker || attacker === victim) return ignore('unknown rider');
    const sim = victim.sim;
    const now = performance.now();
    const vb = bodyOf(victim.contact, emptyBody());
    const ab = bodyOf(attacker.contact, emptyBody());
    const verdict = checkHit(h, {
      trail: victim.trail,
      victim: { x: vb.x, z: vb.z, vx: vb.vx, vz: vb.vz, canCrash: vb.active },
      attacker: attacker.nb.active ? { x: ab.x, z: ab.z, vx: ab.vx, vz: ab.vz } : null,
      raceTime: this.raceTime,
      now,
      lastAcceptedAt: victim.hitAt.get(from),
      lastTakedownAt: victim.takedownAt.get(from),
    });
    if (!verdict.ok) return ignore(verdict.reason);
    victim.hitAt.set(from, now);
    // Our own judgement: the attacker (as we see its heading) at the claimed point, we where it saw us, closing
    // along the normal between the two bikes at the speed we accept.
    ab.x = h.x;
    ab.z = h.z;
    ab.y = vb.y;
    ab.lx = ab.lz = 0;
    const at = { ...vb, x: verdict.px, z: verdict.pz };
    const nrm = { nx: verdict.nx, nz: verdict.nz, depth: 0 };
    coreNormal(ab, at, nrm);
    // A normal that points away from the claimed motion would turn the hit around: keep the checked one.
    if (nrm.nx * verdict.nx + nrm.nz * verdict.nz < 0) {
      nrm.nx = verdict.nx;
      nrm.nz = verdict.nz;
    }
    ab.vx = vb.vx + nrm.nx * verdict.rel;
    ab.vz = vb.vz + nrm.nz * verdict.rel;
    const j = judge(ab, vb, nrm.nx, nrm.nz);
    const dv = bounce(verdict.rel);
    if (j.attacker !== 0 || !j.crashVictim) {
      this.hitStats.bumped++;
      sim.applyImpulse(nrm.nx * dv * 0.5, nrm.nz * dv * 0.5);
      this.logContact(`hit from ${from} only a bump (${j.kind}, rel ${verdict.rel.toFixed(1)})`);
      return;
    }
    sim.applyImpulse(nrm.nx * dv, nrm.nz * dv);
    if (sim.knockDown(`Taken down by ${attacker.name}`)) {
      victim.takedownAt.set(from, now);
      this.hitStats.accepted++;
      this.contact.stats.takedowns++;
      this.logContact(`takedown by hit ${from} -> ${to} (${j.kind}, rel ${verdict.rel.toFixed(1)})`);
      if (victim === this.local) this.input.rumble(1, 1, 500);
    }
  }

  /** Debug and test hooks for rider contact (added to window.__downhill). */
  private installContactDebug() {
    const w = window as unknown as { __downhill?: Record<string, unknown> };
    const api = w.__downhill ?? (w.__downhill = {});
    const placeSim = (sim: BikeSim, s: number, d: number, speed: number) => {
      sim.placeAt(s, d, speed);
      sim.ghostTimer = 0;
      sim.lastCheckpoint = this.track.checkpoints.filter((c) => c < s).length - 1;
    };
    Object.assign(api, {
      contactState: () => ({
        stats: { ...this.contact.stats },
        hits: { ...this.hitStats },
        deepest: this.riders.length > 1 ? this.contact.deepest(this.riders.map((r) => r.contact)) : null,
        log: [...this.contactLog],
        held: [...this.debugHeld],
        riders: this.riders.map((r) => ({
          id: r.id,
          name: r.name,
          kind: r.kind,
          s: Math.round(r.nb.s * 100) / 100,
          d: Math.round(r.nb.d * 100) / 100,
          crash: r.pose.crash,
          ghost: r.pose.ghost,
          active: r.nb.active,
          score: r.sim?.totalScore ?? r.score,
          shoveCooldown: r.sim ? Math.max(0, Math.round(r.sim.shoveCooldown * 100) / 100) : null,
        })),
      }),
      /** Put the local rider at track position s, lateral d, with a speed. */
      place: (s: number, d: number, speed = 0) => {
        if (this.local?.sim) placeSim(this.local.sim, s, d, speed);
      },
      /** A straight piece of trail at or after `from` with at least `halfWidth` metres to each side. */
      wideSpot: (from: number, halfWidth = 1.8) => {
        let s = from;
        for (let k = 0; k < 200 && (this.track.halfWidthAt(s) < halfWidth || Math.abs(this.track.curvatureAt(s)) > 0.01); k++) s += 5;
        return { s, d: this.track.lineAt(s), hw: this.track.halfWidthAt(s) };
      },
      remoteContact: (on: boolean) => {
        this.debugRemoteContact = on;
      },
      /** Put a rider we own (the local rider, or an AI rider on the host) at s, d with a speed. */
      placeRider: (id: string, s: number, d: number, speed = 0) => {
        const r = this.riders.find((e) => e.id === id && e.sim);
        if (r?.sim) placeSim(r.sim, s, d, speed);
        return !!r;
      },
      /** Hold a rider we own still (default: the local rider) until it is knocked down. */
      hold: (on: boolean, id?: string) => {
        const key = id ?? this.local?.id;
        if (!key) return;
        if (on) this.debugHeld.add(key);
        else this.debugHeld.delete(key);
      },
      /**
       * Put the local rider and an AI rider we simulate side by side: the AI `gap` metres (centre to centre) to the
       * `side` of the local rider, both at `speed`. Returns the side.
       */
      sideBySide: (o: { id?: string; gap?: number; speed?: number; s?: number; side?: 'left' | 'right' } = {}) => {
        const local = this.local?.sim;
        const other = this.riders.find((r) => (o.id ? r.id === o.id : r.kind === 'ai') && r.sim);
        if (!local || !other?.sim) return null;
        const gap = o.gap ?? 1;
        // A straight, wide enough piece of trail for both bikes.
        let s = o.s ?? Math.max(this.track.startS + 60, local.s);
        for (let k = 0; k < 100 && (this.track.halfWidthAt(s) < gap / 2 + 1.1 || Math.abs(this.track.curvatureAt(s)) > 0.01); k++) s += 5;
        const sign = o.side === 'left' ? -1 : 1;
        const hw = this.track.halfWidthAt(s);
        const mid = this.track.lineAt(s);
        const dl = sign > 0 ? clamp(mid - gap / 2, -hw + 0.4, hw - 0.4 - gap) : clamp(mid + gap / 2, -hw + 0.4 + gap, hw - 0.4);
        placeSim(local, s, dl, o.speed ?? 12);
        placeSim(other.sim, s, dl + sign * gap, o.speed ?? 12);
        return { id: other.id, side: sign > 0 ? 'right' : 'left', local: dl, other: dl + sign * gap, hw };
      },
      /** Put the local rider `gap` metres beside another rider (any kind) as we see it now. */
      placeBeside: (id: string, gap = 1, speed?: number) => {
        const local = this.local?.sim;
        const other = this.riders.find((r) => r.id === id);
        if (!local || !other) return null;
        const hw = this.track.halfWidthAt(other.nb.s);
        const side = other.nb.d - gap > -hw + 0.3 ? -1 : 1;
        placeSim(local, other.nb.s, other.nb.d + side * gap, speed ?? other.pose.speed);
        // From the local rider, the other one is on the opposite side.
        return { side: side < 0 ? 'right' : 'left', s: other.nb.s, d: other.nb.d + side * gap, otherD: other.nb.d };
      },
    });
  }

  /** Debug and test hooks for Race mode (added to window.__downhill). */
  private installRaceDebug() {
    const w = window as unknown as { __downhill?: Record<string, unknown> };
    const api = w.__downhill ?? (w.__downhill = {});
    Object.assign(api, {
      /** Sections, forks, bridges, roads and the condition of the current track. */
      trackInfo: () => {
        const tr = this.track;
        const rc = raceCourse(tr);
        return {
          seed: tr.seed,
          hash: trackHash(tr),
          length: tr.length,
          drop: Math.round(tr.drop),
          condition: tr.condition,
          seededCondition: tr.seededCondition,
          splits: rc.splits,
          splitNames: rc.splitNames,
          sections: tr.sections.map((s) => ({ kind: s.kind, name: s.name, s0: s.s0, s1: s.s1, fork: s.fork })),
          forks: tr.forks.map((f) => ({ kind: f.kind, s0: f.s0, s1: f.s1, ramp: f.ramp, featS: f.featS, roadS: f.roadS, aSide: f.aSide, dA: tr.laneD(f, 'A', f.featS), dB: tr.laneD(f, 'B', f.featS) })),
          bridges: tr.bridges.map((b) => ({ s0: b.s0, s1: b.s1 })),
          rockGardens: tr.rockGardens,
        };
      },
      /** Ride with a condition now (dry, damp or wet); null goes back to the menu choice. */
      setCondition: (c: Condition | null) => {
        this.applyCondition(isCondition(c) ? c : resolveCondition(this.track.seed, this.settings.condition));
        return this.track.condition;
      },
      /** The bike setup (a 4-letter code, see physics/setup.ts) for the next runs; returns the code in use. */
      setSetup: (code: string) => {
        const su = parseSetupCode(code);
        if (su) {
          this.settings.setup = su;
          this.saveSettings();
          refreshSetupEditors();
        }
        return setupCode(this.settings.setup);
      },
      /** The setup of the local rider and the AI riders of this run. */
      setups: () => this.riders.map((r) => ({ id: r.id, su: r.sim ? setupCode(r.sim.setup) : null })),
      /** Rain on the lens: the drop and mud count and the strength. */
      lens: () => ({ drops: this.r.lensDrops.count, mud: this.r.lensDrops.mudCount, strength: Math.round(this.r.lensDrops.strength * 100) / 100, fx: this.r.lensFx, wear: this.track.wear, mud2: this.track.mud }),
      /** Throw mud on the lens (for the screenshots). */
      lensMud: (n = 6) => this.r.lensDrops.addMud(n),
      /** The race weekend: its state, and the controls of the checks. */
      weekend: () => this.weekend.debug(),
      weekendOpen: (kind: 'weekend' | 'series' = 'weekend') => (kind === 'series' ? this.weekend.openSeries() : this.weekend.openWeekend()),
      weekendNew: (kind: 'weekend' | 'series' = 'weekend') => this.weekend.restart(kind),
      weekendSkip: () => this.weekend.skip(),
      weekendFakeRun: (t: number | null) => this.weekend.fakeRun(t),
      /** The skill of the autopilot for the next runs (0.85..1.08; 1 is a fast AI rider). */
      autopilotSkill: (k: number) => (this.autopilotSkill = clamp(k, 0.85, 1.08)),
      weekendBoardSpeed: (k: number) => (this.weekend.boardSpeed = clamp(k, 1, 50)),
      /** Click the main weekend button (ride, next session, next round) by its id. */
      weekendClick: (id: string) => {
        const b = document.getElementById(id) as HTMLButtonElement | null;
        if (!b || b.disabled) return false;
        b.click();
        return true;
      },
      /** Let a tyre of the local rider go flat now (realism indicators on for this run). */
      forceFlat: (wheel: 'front' | 'rear' = 'rear') => {
        const sim = this.local?.sim;
        if (!sim) return false;
        sim.realism = true;
        sim.forceFlat(wheel);
        return sim.flatTyre;
      },
      /** Set the arm pump of the local rider (0..1). */
      armPump: (v: number) => {
        const sim = this.local?.sim;
        if (!sim) return null;
        sim.realism = true;
        sim.armPump = clamp(v, 0, 1);
        return sim.armPump;
      },
      /** The autopilot rides this line in every fork (null: by skill). */
      autopilotLine: (line: 'A' | 'B' | null) => {
        if (this.autopilot) this.autopilot.forceLine = line;
        return !!this.autopilot;
      },
      /** Put the local rider at s on a line (in a fork: the lane of that line, else the worn line). */
      placeLine: (s: number, line: 'A' | 'B' | null, speed = 12) => {
        const sim = this.local?.sim;
        if (!sim || !Number.isFinite(s)) return null;
        const tr = this.track;
        const f = tr.forkAt(s);
        const d = f && line ? tr.laneD(f, line, s) : tr.lineAt(s);
        sim.placeAt(s, d, speed);
        sim.lastCheckpoint = tr.checkpoints.filter((c) => c < s).length - 1;
        if (this.autopilot) this.autopilot.forceLine = line;
        return { s, d };
      },
      /** Realism and fork state of the local rider. */
      localRide: () => {
        const sim = this.local?.sim;
        if (!sim) return null;
        return { s: sim.s, d: sim.d, speed: sim.speed, forkLine: sim.forkLine, flatTyre: sim.flatTyre, armPump: sim.armPump, realism: sim.realism, surface: sim.surface, crashed: sim.crashed, stats: { ...sim.stats }, section: this.track.sectionAt(sim.s).name };
      },
      raceState: () => {
        const sim = this.local?.sim;
        const race = this.race;
        return {
          mode: this.mode,
          phase: this.phase,
          raceTime: this.raceTime,
          course: race?.course ?? null,
          splits: race && this.local ? race.splitsOf(this.local.id).map((x) => (x === undefined ? null : Math.round(x * 100) / 100)) : [],
          ghosts: race ? { count: race.ghostCount, visible: race.ghostsVisible(), list: race.ghostDebug() } : null,
          hotSeat: race?.hotSeat() ?? null,
          splitStats: { ...this.splitStats },
          local: sim
            ? { s: sim.s, d: sim.d, speed: sim.speed, crashed: sim.crashed, crashTimer: sim.crashTimer, penalty: sim.penalty, finished: sim.finished, finishTime: this.local!.finishTime, stats: { ...sim.stats }, x: sim.pos.x, z: sim.pos.z }
            : null,
          riders: this.riders.map((r) => ({ id: r.id, kind: r.kind, s: Math.round(r.pose.s), finishTime: r.finishTime, splits: race ? race.splitsOf(r.id).map((x) => x ?? null) : [] })),
          hud: {
            split: document.getElementById('hud-split')?.textContent ?? '',
            splitClass: [...(document.querySelectorAll('#hud-split .chip') as NodeListOf<HTMLElement>)].map((c) => c.className),
            comm: document.getElementById('hud-comm')?.textContent ?? '',
            trap: document.getElementById('hud-trap')?.textContent ?? '',
          },
        };
      },
      /** Simulation speed-up for the browser checks (1..6). */
      speed: (k: number) => {
        this.debugSpeed = clamp(k, 0.25, 6);
      },
      /** Knock the local rider down (to check the tumble and the remount). */
      crashLocal: () => this.local?.sim?.knockDown('Test crash') ?? false,
      /** The crash ragdoll, suspension and replay state of the local rider. */
      motion: () => this.local?.view.motionDebug() ?? null,
      /** Replays: the state, open the last run (or the challenge ghost), and drive the player. */
      replay: () => this.replays.debug(),
      replayStrip: () => this.replays.stripCrashFrames(),
      replayOpen: (target = false) => {
        this.openReplay(target);
        return this.replays.active;
      },
      replayDo: (cmd: { seek?: number; speed?: number; camera?: string; pause?: boolean; photo?: boolean; exit?: boolean }) => {
        const p = this.replays.player;
        if (!p) return null;
        if (cmd.seek !== undefined) p.seek(cmd.seek);
        if (cmd.speed !== undefined) p.setSpeed(cmd.speed);
        if (cmd.camera) p.setCamera(cmd.camera as 'tv');
        if (cmd.pause !== undefined && cmd.pause !== p.paused) p.togglePause();
        if (cmd.photo !== undefined) p.setPhoto(cmd.photo);
        if (cmd.exit) p.exit();
        return this.replays.player?.debug() ?? null;
      },
      /** Rock gardens of the course (track s from, to), for the suspension check. */
      rockGardens: () => this.track.rockGardens.map((g) => [g.s0, g.s1]),
      /** Knock the local rider down with a crash of one kind (the ragdoll starts differently for each). */
      crashAs: (kind: 'otb' | 'washout' | 'casing' | 'tree') =>
        this.local?.sim?.knockDown({ otb: 'Over the bars', washout: 'Washed out', casing: 'Cased it', tree: 'Hit a tree' }[kind] ?? 'Test crash', CRASH[kind]) ?? false,
      setMode: (m: GameMode) => {
        this.settings.mode = m;
        this.mode = m;
        (m === 'race' ? this.ui.el.modeRace : this.ui.el.modeH2h).checked = true;
        this.ui.setMode(m);
        if (this.net?.isHost) this.net.setMode(m);
      },
      help: (on: boolean) => this.setHelp(on),
      pause: (on: boolean) => this.setPaused(on),
    });
  }

  // ================================================================== results

  private localRows(): ResultRow[] {
    return this.standings().map((r) => ({
      id: r.id,
      name: r.name,
      slot: r.slot,
      ai: r.isAi,
      ...(r.assisted ? { as: true } : {}),
      time: r.finishTime,
      score: r.kind === 'remote' ? r.score : r.sim?.totalScore ?? r.score,
    }));
  }

  private isOwner() {
    return !this.net || this.net.isHost || this.hostLost;
  }

  private updateResults(dt: number) {
    const local = this.local;
    if (!local) return;
    if (local.finishTime !== null && !this.resultsShown && this.raceTime > local.finishTime + 2.5) {
      this.resultsShown = true;
      this.phase = 'results';
      this.replays.stop();
      this.ui.showHud(false, false);
      this.ui.show('results');
      this.showResults();
    }
    if (!this.isOwner()) return;
    // Decide when results are final.
    const humans = this.riders.filter((r) => !r.isAi);
    const all = this.riders.every((r) => r.finishTime !== null);
    const humansDone = humans.every((r) => r.finishTime !== null);
    const lastHuman = Math.max(...humans.map((r) => r.finishTime ?? 0));
    const firstFinish = Math.min(...this.riders.map((r) => r.finishTime ?? Infinity));
    const final =
      all || (humansDone && this.raceTime > lastHuman + 25) || (isFinite(firstFinish) && this.raceTime > firstFinish + 120);
    if (final !== this.resultsFinal) {
      this.resultsFinal = final;
      if (this.phase === 'results') this.showResults();
    }
    this.resultsAcc += dt;
    if (this.resultsAcc > 1 && this.phase === 'results') {
      this.resultsAcc = 0;
      this.showResults();
    }
    if (this.net?.isHost && !this.hostLost && this.mode === 'race') {
      // The room's hot seat: the best finisher across the room's races.
      for (const r of this.riders) {
        // An assisted run never takes the hot seat.
        if (r.finishTime === null || r.assisted || (this.roomHot && this.roomHot.time <= r.finishTime)) continue;
        this.roomHot = { name: r.name, time: r.finishTime };
        this.net.publishHotSeat(this.roomHot);
        this.race?.setRoomHotSeat(this.roomHot);
      }
    }
    if (this.net?.isHost && !this.hostLost && isFinite(firstFinish)) {
      const rows = this.localRows();
      const key = JSON.stringify(rows.map((r) => [r.id, r.time])) + final;
      if (key !== this.lastPublished) {
        this.lastPublished = key;
        this.net.publishResults(rows, final);
      }
    }
  }

  private showResults() {
    const rows = this.isOwner() || !this.hostRows ? this.localRows() : this.hostRows;
    const canRestart = this.isOwner();
    this.race?.updateResultHot();
    const race = this.race;
    const dk = this.soloRun?.daily ?? null;
    // In a room the seed is the room's: the host's own text, or the number for a guest.
    const seedText = this.soloRun?.seedText ?? (this.net && !this.net.isHost ? String(this.track.seed) : this.ui.el.seed.value || this.settings.seed);
    if (race) this.hub.setRun(race.lastRun ? race : null, this.track.seed, seedText, this.net ? null : dk);
    // Replays: the last run (solo only), and the friend's challenge ghost when this run raced one.
    document.getElementById('btn-replay')?.classList.toggle('hidden', !!this.net || !this.replays.data);
    document.getElementById('btn-replay-target')?.classList.toggle('hidden', !!this.net || !race?.challengeRun);
    const wr = this.soloRun?.weekend;
    this.ui.results(rows, this.selfId, this.resultsFinal, canRestart, race ? { hot: race.resultHot, pb: race.resultPb, challenge: race.resultChallenge, assisted: race.assisted, daily: race.lastRun && !this.net ? this.hub.dailyLine(race.daily, dk, race.assisted) : '', canShare: !!race.lastRun } : undefined);
    // A weekend run: the results go back to the weekend (the board, the next session).
    this.ui.el.again.textContent = wr ? 'Back to the weekend' : 'Race again';
    if (wr && race && this.local) {
      const line = this.weekend.resultLine(this.local.finishTime);
      const hot = document.getElementById('res-hot');
      if (hot && line) hot.textContent = line;
    }
    if (wr) this.ui.setText('res-title', `${wr.title.toUpperCase()} · ${conditionLabel(wr.cond).toUpperCase()}${wr.wear > 0.02 && wr.cond === 'wet' ? ` · RUTS ${Math.round(wr.wear * 100)} %` : ''}`);
  }

  // ================================================================== debug / test hooks

  /** Debug screenshot tool: `n` seeded random track positions (s), the same for every build of a track. */
  private shotPlan(n: number, seed: number): number[] {
    const tr = this.track;
    const rng = new Rng(seed ^ tr.seed);
    const out: number[] = [];
    // One random position in each of n equal parts of the course, so the shots spread over the whole course.
    const a = tr.startS + 60;
    const len = (tr.finishS - 40 - a) / n;
    for (let i = 0; i < n; i++) out.push(Math.round(a + len * (i + rng.next())));
    return out;
  }

  /**
   * Debug screenshot tool: put the local rider 16 m before `s` at `speed` m/s on the autopilot, let it ride for
   * 1 s, then stop the simulation and let the camera settle. The HUD is hidden. The caller takes the screenshot,
   * then calls shot() again or shotEnd().
   */
  private async shot(s: number, camera: CameraChoice, speed: number) {
    if (!Number.isFinite(s)) return null;
    if (this.phase !== 'race') {
      this.startSolo();
      this.countdownEnd = performance.now();
      await frames(3);
    }
    const sim = this.local?.sim;
    if (!sim) return null;
    document.body.classList.add('debug-shot');
    this.settings.camera = camera;
    this.shotFreeze = false;
    const s0 = Math.max(this.track.startS + 2, s - 16);
    sim.placeAt(s0, this.autopilot ? this.autopilot.targetD(s0) : this.track.lineAt(s0), speed);
    sim.lastCheckpoint = this.track.checkpoints.filter((c) => c < s0).length - 1;
    this.autopilotOn = true;
    this.helmetCam.reset();
    this.cam.setTrack(this.track);
    this.r.resetExposure();
    const t0 = performance.now();
    while (performance.now() - t0 < 1000) await frames(1);
    this.shotFreeze = true;
    await frames(30);
    const p = this.local!.pose;
    const info = this.r.renderer.info.render;
    return {
      s: Math.round(p.s * 10) / 10,
      kmh: Math.round(p.speed * 3.6),
      camera: this.firstPerson ? this.mount : 'chase',
      backend: this.r.backend,
      quality: this.r.quality.level,
      drawCalls: info.drawCalls,
      triangles: info.triangles,
      fps: Math.round(this.fps),
      exposure: await this.r.readExposure(),
    };
  }

  private installDebugApi() {
    const api = {
      state: () => ({
        phase: this.phase,
        backend: this.r.backend,
        fps: Math.round(this.fps),
        seed: this.track?.seed,
        jumps: this.track ? { kickers: this.track.kickers.map((k) => k.s0), tabletops: this.track.tabletops.map((t) => t.s0), finishS: this.track.finishS } : null,
        air: this.local?.sim ? { grounded: this.local.sim.grounded, trick: this.local.sim.liveTrick } : null,
        raceTime: this.raceTime,
        camera: { mode: this.firstPerson ? this.mount : 'chase', pos: this.r.camera.position.toArray().map((v) => Math.round(v * 100) / 100), fov: Math.round(this.r.camera.fov) },
        pose: this.local ? [this.local.pose.x, this.local.pose.y, this.local.pose.z].map((v) => Math.round(v * 100) / 100) : null,
        world: this.world?.stats,
        render: { drawCalls: this.r.renderer.info.render.drawCalls, triangles: this.r.renderer.info.render.triangles, quality: this.r.quality.level, cpuMs: Math.round(this.r.timing.cpuMs * 100) / 100, gpuMs: Math.round(this.r.timing.gpuMs * 100) / 100 },
        local: this.local
          ? { id: this.local.id, s: this.local.pose.s, speed: this.local.pose.speed, finishTime: this.local.finishTime, crashed: this.local.sim?.crashed }
          : null,
        riders: this.riders.map((r) => ({
          id: r.id,
          name: r.name,
          kind: r.kind,
          s: Math.round(r.pose.s * 10) / 10,
          x: Math.round(r.pose.x * 10) / 10,
          z: Math.round(r.pose.z * 10) / 10,
          snapshots: r.buffer?.count ?? 0,
          finishTime: r.finishTime,
        })),
        net: this.net
          ? { code: this.net.code, role: this.net.role, selfId: this.net.selfId, players: this.net.players, peers: this.net.connectedPeers, stats: this.net.stats, hostLost: this.hostLost }
          : null,
        results: this.phase === 'results' ? { final: this.resultsFinal, rows: this.isOwner() || !this.hostRows ? this.localRows() : this.hostRows } : null,
        assets: this.assets.log,
      }),
      autopilot: (on: boolean) => {
        this.autopilotOn = on;
      },
      teleport: (s: number) => {
        const sim = this.local?.sim;
        if (!sim) return;
        sim.placeAt(s, this.track.safeD(s, this.track.lineNear(s, 0)), 18);
        sim.lastCheckpoint = this.track.checkpoints.filter((c) => c < s).length - 1;
      },
      solo: () => this.startSolo(),
      debugObjects: () => ({ camera: this.r.camera, view: this.local?.view, scene: this.r.scene }),
      assetInfo: () => this.assets.debugInfo(),
      venue: () => this.venue?.debugInfo() ?? null,
      /** Force the next track build to fail in the Venue constructor (tests the code-made fallback), then rebuild now. */
      venueFail: (on: boolean) => {
        venueDebug.fail = on;
        this.buildTrack(this.track.seed, true);
        return this.venue === null;
      },
      venueSkinned: (n: number) => this.venue?.debugSkinned(n),
      venueGround: () => this.venue?.groundReport() ?? null,
      assetState: () => this.assets.debugState(),
      juice: () => ({ alive: this.juice.alive, brake: this.frameInput.brake, speed: this.local?.pose.speed ?? 0 }),
      sideCamera: (v: { right: number; up: number; ahead: number } | null) => {
        this.sideCam = v;
      },
      camera: (v: { s: number; d: number; h: number; ls: number; ld: number; lh: number } | null) => {
        this.debugCam = v;
      },
      shotPlan: (n = 10, seed = 2026) => this.shotPlan(n, seed),
      shot: (s: number, camera: CameraChoice, speed = 11) => this.shot(s, camera, speed),
      shotEnd: () => {
        this.shotFreeze = false;
        document.body.classList.remove('debug-shot');
      },
      host: () => this.hostRoom(),
      join: (code: string) => this.joinRoom(code),
      start: () => this.hostStart(),
    };
    (window as unknown as { __downhill: typeof api }).__downhill = api;
  }
}

type CameraChoice = 'helmet' | 'chest' | 'chase';

function parseCamera(v: unknown): CameraChoice {
  return v === 'chase' || v === 'chest' ? v : 'helmet';
}

/** Wait for `n` rendered frames. */
function frames(n: number): Promise<void> {
  return new Promise((resolve) => {
    const tick = () => (n-- <= 0 ? resolve() : requestAnimationFrame(tick));
    requestAnimationFrame(tick);
  });
}

/** Host name of a broker URL, for the lobby. */
function brokerHost(url: string): string {
  try {
    return new URL(url.includes('://') ? url : `https://${url}`).host;
  } catch {
    return url.slice(0, 40);
  }
}

function formatSplit(t: number) {
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `${m}:${s.toFixed(2).padStart(5, '0')}`;
}
