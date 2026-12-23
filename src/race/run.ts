import { Vector3, type PerspectiveCamera, type Scene } from 'three/webgpu';
import type { Track } from '../track/track';
import type { BikeSim, RiderPose, SimEvent } from '../physics/bike';
import { emptyPose } from '../physics/bike';
import { FEEL } from '../physics/feel';
import type { AssetLibrary } from '../assets/library';
import type { GameAudio } from '../audio/audio';
import type { InputManager } from '../input/input';
import { bindingText, type Action } from '../input/bindings';
import { RiderView } from '../render/riderView';
import { ASSIST_MARK, type UI, type SplitChip } from '../ui/ui';
import { formatTime } from '../util/math';
import type { Condition } from '../track/conditions';
import { raceCourse, type RaceCourse } from './course';
import { GhostPlayer, GhostRecorder, type GhostRun } from './ghost';
import { discardRecord, loadHotSeat, loadPb, markTipShown, offerHotSeat, savePbIfBetter, tipsShown, type HotSeat } from './records';
import { Commentator, deltaText } from './commentator';
import { assistCode, isAssisted, type Assists } from './assist';
import { recordDailyRun, type DailyOutcome } from './daily';
import { challengeResultLine, type Challenge } from './link';
import { DEFAULT_SETUP, parseSetupCode, setupCode, setupShort, type BikeSetup } from '../physics/setup';

/** What the Race run needs to know about a rider (the game's rider entry has these). */
export interface RaceRider {
  id: string;
  name: string;
  slot: number;
  kind: 'local' | 'ai' | 'remote';
  isAi: boolean;
  sim?: BikeSim;
  pose: RiderPose;
  view: RiderView;
  finishTime: number | null;
  /** A remote rider that told us it uses assists (finish and split messages). */
  assisted?: boolean;
}

interface RiderTrack {
  /** Split times (s, penalties in them); undefined where not crossed yet. */
  splits: (number | undefined)[];
  nextSplit: number;
  trapDone: boolean;
  trap: number;
  recorder: GhostRecorder;
  lastS: number;
}

interface GhostSlot {
  player: GhostPlayer;
  view: RiderView;
  pose: RiderPose;
  label: string;
}

export interface RaceDeps {
  track: Track;
  scene: Scene;
  assets: AssetLibrary;
  ui: UI;
  audio: GameAudio;
  input: InputManager;
  selfId: string;
  /** Show the personal-best and leader ghosts. */
  ghosts: boolean;
  /** First-run riding tips. */
  tips: boolean;
  /** A solo run (no room): the AI riders' times may be kept as the stored hot seat. */
  solo: boolean;
  /** The assists the local rider uses in this run. */
  assists: Assists;
  /** The bike setup of the local rider in this run (records, ghosts and links carry it). */
  setup?: BikeSetup;
  /** Weekend: no personal best, hot seat or daily result is offered for the AI field (the weekend has its own board). */
  weekend?: boolean;
  /** The day key when this run is the daily seed (its result is recorded as ranked or practice). */
  daily?: string | null;
  /**
   * A weekend rival: the leader of the session when the player starts (the hot seat in the final). Their ghost and
   * splits are the target, like a challenge. `label` names them in the split bubble ("HOT SEAT", "LEADER").
   */
  rival?: { label: string; run: GhostRun } | null;
  /** A friend's challenge: their ghost and splits are the target. */
  challenge?: Challenge | null;
  /** A practice run (the condition is not the track's own): no personal best, hot seat or daily result is saved. */
  practice?: boolean;
  /** Multiplayer: our split goes to the host; the host also sends its AI riders' splits. */
  sendSplit?: (id: string, i: number, time: number, pen: number, assisted: boolean) => void;
}

const _d = new Vector3();
const _dir = new Vector3();
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/**
 * One Race run: split points and the speed trap, split deltas against the personal best and the leader, ghost
 * recording and playback, the hot seat, first-run tips, commentary and crowd noise.
 */
export class RaceRun {
  readonly course: RaceCourse;
  private riders = new Map<string, RiderTrack>();
  private pb: GhostRun | null;
  private hot: HotSeat | null;
  /** The room's best finisher (multiplayer), from the host. */
  private roomHot: { name: string; time: number } | null = null;
  /** The best finisher of this room that is not stored: remote riders and the host's AI riders. Memory only. */
  private memHot: HotSeat | null = null;
  private ghostSlots: GhostSlot[] = [];
  private ghostsOn: boolean;
  private comm = new Commentator();
  private tipsDone: Set<string>;
  private tipCooldown = 0;
  private crowdNext = 0;
  private started = false;
  /** Result lines for the results screen. */
  /** Finishers of this run, for the board in the finish arena. */
  private finishLog: { name: string; time: number; assisted: boolean }[] = [];
  resultHot = '';
  resultPb = '';
  resultChallenge = '';
  /** The local run, when it finished (for the challenge link and the result card). */
  lastRun: GhostRun | null = null;
  /** The track condition this run started with (a link carries it, so a friend rides the same ground). */
  readonly condition: Condition;
  /** True when the local run used assists that change the controls. */
  readonly assisted: boolean;
  /** The bike setup of the local run, and the track wear at the start (for the challenge link). */
  readonly setup: BikeSetup;
  readonly wear: number;
  /** How the daily run was recorded (null when this is not a daily run, or it did not finish). */
  daily: DailyOutcome | null = null;
  private target: { name: string; time: number; splits: number[]; sub: string } | null = null;

  constructor(private d: RaceDeps) {
    const tr = d.track;
    this.course = raceCourse(tr);
    this.condition = tr.condition;
    this.assisted = isAssisted(d.assists);
    this.setup = { ...(d.setup ?? DEFAULT_SETUP) };
    this.wear = tr.wear;
    // An assisted run is compared with the assisted best when there is one, else with the unassisted best.
    this.pb = (this.assisted ? loadPb(tr.seed, true) : null) ?? loadPb(tr.seed);
    // A weekend run has the weekend's hot seat (the leader when the player starts), not the stored one of the seed.
    this.hot = d.weekend ? null : loadHotSeat(tr.seed);
    if (d.weekend && d.rival) this.memHot = { name: d.rival.run.name, time: d.rival.run.time, splits: d.rival.run.splits, ai: true, ghost: null };
    this.ghostsOn = d.ghosts;
    this.tipsDone = tipsShown();
    // Recorded ghosts: the personal best, and the hot-seat holder when that is someone else.
    if (this.pb) this.addGhost(this.pb, withSetup('Your best', this.pb.su));
    if (this.hot?.ghost && (!this.pb || Math.abs(this.hot.time - this.pb.time) > 0.005 || this.hot.ghost.name !== this.pb.name)) {
      // An AI leader already rides live in a solo run (the AI is deterministic): no second copy.
      if (!this.hot.ai) this.addGhost(this.hot.ghost, withSetup(`Leader: ${this.hot.name}`, this.hot.ghost.su));
    }
    const ch = d.challenge;
    if (ch && ch.seed === tr.seed >>> 0) {
      this.target = { name: ch.run.name, time: ch.run.time, splits: ch.run.splits, sub: `TARGET ${ch.run.name.toUpperCase()}` };
      this.addGhost(ch.run, withSetup(`Challenge: ${ch.run.name}`, ch.run.su));
    } else if (d.rival && d.rival.run.seed === tr.seed >>> 0) {
      const rv = d.rival.run;
      this.target = { name: rv.name, time: rv.time, splits: rv.splits, sub: `${d.rival.label} ${rv.name.toUpperCase()}` };
      this.addGhost(rv, withSetup(`${d.rival.label === 'HOT SEAT' ? 'Hot seat' : 'Leader'}: ${rv.name}`, rv.su));
    }
    this.setGhostsVisible(this.ghostsOn);
  }

  private addGhost(run: GhostRun, label: string) {
    let player: GhostPlayer;
    try {
      player = new GhostPlayer(run);
    } catch {
      // A damaged record (bad base64): remove it so the next run starts clean.
      discardRecord(this.d.track.seed, run);
      return;
    }
    if (player.length < 2) return;
    const view = new RiderView(this.d.assets, run.ai ? 5 : 4);
    view.addTo(this.d.scene);
    view.setShadows(false);
    view.setGhost(true, 0.38);
    const pose = emptyPose();
    player.sample(0, pose);
    view.update(pose, 0);
    this.ghostSlots.push({ player, view, pose, label });
  }

  /** The ghost of the friend's challenge in this run (for its replay), or null. */
  get challengeRun(): GhostRun | null {
    const ch = this.d.challenge;
    return ch && ch.seed === this.d.track.seed >>> 0 ? ch.run : null;
  }

  /** The ghosts of this run with their labels (the label has the setup when it is not the default). */
  ghostLabels(): string[] {
    return this.ghostSlots.map((g) => g.label);
  }

  /** Debug: where the ghosts are. */
  ghostDebug() {
    return this.ghostSlots.map((g) => ({ label: g.label, s: g.pose.s, x: g.pose.x, y: g.pose.y, z: g.pose.z, visible: g.view.object.visible, samples: g.player.length }));
  }

  get ghostCount() {
    return this.ghostSlots.length;
  }

  ghostsVisible() {
    return this.ghostsOn;
  }

  setGhostsVisible(on: boolean) {
    this.ghostsOn = on;
    for (const g of this.ghostSlots) g.view.setHidden(!on || !this.started);
  }

  /** Register a rider at the start. */
  addRider(r: RaceRider) {
    this.riders.set(r.id, {
      splits: new Array(this.course.splits.length),
      nextSplit: 0,
      trapDone: false,
      trap: 0,
      recorder: new GhostRecorder(10),
      lastS: r.pose.s,
    });
  }

  removeRider(id: string) {
    this.riders.delete(id);
  }

  /** The hot-seat holder now: the room's best or the stored record, whichever is faster. */
  hotSeat(): { name: string; time: number } | null {
    let best: { name: string; time: number } | null = this.hot ? { name: this.hot.name, time: this.hot.time } : null;
    for (const c of [this.roomHot, this.memHot]) if (c && (!best || c.time < best.time)) best = { name: c.name, time: c.time };
    return best;
  }

  setRoomHotSeat(h: { name: string; time: number } | null) {
    this.roomHot = h;
  }

  /** Countdown: the key reminder in the start hut. */
  countdownFrame(keysHtml: string) {
    this.d.ui.hudKeys(keysHtml);
  }

  /** The long beep: the clock starts. */
  start(local: RaceRider | null) {
    this.started = true;
    this.setGhostsVisible(this.ghostsOn);
    this.d.ui.hudKeys('');
    if (local) this.d.ui.comment(this.comm.line('start', { name: local.name }));
  }

  // ---------------------------------------------------------------- timing

  /** Best time at split i of anyone but `self`: riders in this run, and the hot-seat record. */
  private leaderAt(i: number, self: string): { time: number; name: string } | null {
    let best: { time: number; name: string } | null = null;
    for (const [id, t] of this.riders) {
      const v = t.splits[i];
      if (id === self || v === undefined || v < 0) continue;
      if (!best || v < best.time) best = { time: v, name: this.names.get(id) ?? id };
    }
    for (const h of [this.hot, this.memHot]) {
      const v = h?.splits[i];
      if (h && v !== undefined && v >= 0 && (!best || v < best.time)) best = { time: v, name: h.name };
    }
    return best;
  }

  private names = new Map<string, string>();

  /** After each fixed step for a rider we simulate: split and speed-trap crossings. */
  afterStep(r: RaceRider, raceTime: number) {
    const t = this.riders.get(r.id);
    const sim = r.sim;
    if (!t || !sim || sim.finished || !this.started) return;
    this.names.set(r.id, r.name);
    const s = sim.s;
    const time = raceTime + sim.penalty;
    while (t.nextSplit < this.course.splits.length && s >= this.course.splits[t.nextSplit]) {
      const i = t.nextSplit++;
      // A rider put far past a split (a debug jump) does not get a time for it.
      if (t.lastS > this.course.splits[i] + 30) continue;
      t.splits[i] = time;
      this.d.sendSplit?.(r.id, i, raceTime, sim.penalty, r.kind === 'local' && this.assisted);
      if (r.kind === 'local') this.localSplit(r, i, time);
    }
    if (!t.trapDone && s >= this.course.trap) {
      t.trapDone = true;
      t.trap = sim.speed;
      if (r.kind === 'local' && t.lastS < this.course.trap + 10) {
        this.d.ui.speedTrap(sim.speed * 3.6);
        this.d.ui.comment(this.comm.line('trap', { v: Math.round(sim.speed * 3.6) }));
      }
    }
    t.lastS = Math.max(t.lastS, s);
  }

  private localSplit(r: RaceRider, i: number, time: number) {
    const chips: SplitChip[] = [];
    const pbT = this.pb?.splits[i];
    if (pbT !== undefined && pbT >= 0) {
      const dt = time - pbT;
      chips.push({ text: deltaText(dt), sub: 'YOUR BEST', kind: dt < 0 ? 'green' : 'red' });
    }
    const tg = this.target?.splits[i];
    const lead = this.target ? null : this.leaderAt(i, r.id);
    let line = '';
    if (this.target && tg !== undefined && tg >= 0) {
      const dt = time - tg;
      chips.push({ text: deltaText(dt), sub: this.target.sub, kind: dt < 0 ? 'green' : 'red' });
      line = this.comm.line(dt < 0 ? 'green' : 'red', { name: r.name, d: Math.abs(dt).toFixed(2), i: i + 1 });
    } else if (lead) {
      const dt = time - lead.time;
      chips.push({ text: deltaText(dt), sub: `LEADER ${lead.name.toUpperCase()}`, kind: dt < 0 ? 'green' : 'red' });
      line = this.comm.line(dt < 0 ? 'green' : 'red', { name: r.name, d: Math.abs(dt).toFixed(2), i: i + 1 });
    } else {
      chips.push({ text: formatTime(time), sub: 'FIRST TIME', kind: 'neutral' });
      line = this.comm.line('first', { name: r.name, i: i + 1, t: formatTime(time) });
    }
    // The HUD keeps the delta of the last split: against the personal best, else against the leader.
    const c0 = chips[0];
    this.d.ui.hudDelta(c0.kind === 'neutral' ? '' : c0.text, c0.sub, c0.kind === 'neutral' ? 'neutral' : c0.kind);
    this.d.ui.splitBubble(`SPLIT ${i + 1}  ${formatTime(time)}`, chips);
    this.d.ui.comment(line);
    this.d.audio.crowdCheer(0.8);
  }

  /** A split of a rider we do not simulate (multiplayer), checked by the host. */
  remoteSplit(id: string, name: string, i: number, time: number, local: RaceRider | null) {
    const t = this.riders.get(id);
    if (!t || i < 0 || i >= this.course.splits.length || t.splits[i] !== undefined) return;
    this.names.set(id, name);
    t.splits[i] = time;
    t.nextSplit = Math.max(t.nextSplit, i + 1);
    const mine = local ? this.riders.get(local.id)?.splits[i] : undefined;
    if (mine !== undefined) {
      const dt = time - mine;
      this.d.ui.comment(this.comm.line('peerSplit', { name, d: Math.abs(dt).toFixed(2), i: i + 1, ahead: dt < 0 ? 1 : 0 }), 3);
    } else {
      const lead = this.leaderAt(i, id);
      if (!lead || time < lead.time) this.d.ui.comment(this.comm.line('green', { name, d: lead ? (lead.time - time).toFixed(2) : '0.00', i: i + 1 }), 3);
    }
  }

  /** Splits of a rider (for the host's check). */
  splitsOf(id: string): (number | undefined)[] {
    const t = this.riders.get(id);
    return t ? Array.from({ length: this.course.splits.length }, (_, i) => t.splits[i]) : [];
  }

  // ---------------------------------------------------------------- events

  /** Sim events of the local rider: commentary, crowd and rumble. */
  localEvent(r: RaceRider, ev: SimEvent) {
    const ui = this.d.ui;
    switch (ev.type) {
      case 'dab':
        ui.comment(this.comm.line('dab', { name: r.name }), 2.5);
        this.d.audio.crowdCheer(0.4);
        break;
      case 'crash':
        ui.comment(this.comm.line('crash', { name: r.name }), 3);
        this.d.audio.crowdCheer(0.6);
        break;
      case 'style':
        ui.comment(this.comm.line('style', { name: r.name, s: ev.name.toLowerCase() }), 2.5);
        this.d.audio.crowdCheer(0.9);
        break;
      case 'land':
        if (ev.verdict === 'cased') ui.comment(this.comm.line('cased', { name: r.name }), 2.5);
        break;
      case 'respawn':
        if (ev.penalty > 0) ui.comment(this.comm.line('reset', { p: ev.penalty }), 3);
        break;
      default:
        break;
    }
  }

  /** A rider finished: personal best, hot seat, ghost records. `time` has the penalties in it. */
  finished(r: RaceRider, time: number) {
    const t = this.riders.get(r.id);
    if (!t) return;
    const seed = this.d.track.seed;
    const splits = t.splits.map((x) => x ?? -1);
    const local = r.kind === 'local';
    const as = local ? assistCode(this.d.assists) : '';
    const su = setupCode(local ? this.setup : r.sim?.setup ?? DEFAULT_SETUP);
    const run = t.recorder.finish({ seed, name: r.name, time, splits, trap: t.trap, ai: r.isAi, ...(as ? { as } : {}), su });
    const before = this.hotSeat();
    const entry: HotSeat = { name: r.name, time, splits, ai: r.isAi, ghost: run.n > 10 ? run : null };
    // Only our own run, and the AI riders of a solo run, are written to localStorage. Riders of a room (a stranger
    // can send any time) stay in memory for this room only.
    // An assisted run (ours, or a remote rider's that says so) never takes the hot seat: it is the board of unassisted times.
    const assistedRun = local ? this.assisted : !!r.assisted;
    if (assistedRun) {
      /* no hot seat */
    } else if (this.d.practice || (this.d.weekend && !local)) {
      /* practice: no stored hot seat; a weekend's AI field has the weekend board */
    } else if (local || (r.kind === 'ai' && this.d.solo)) {
      if (offerHotSeat(seed, entry)) this.hot = loadHotSeat(seed);
    } else if (time > 0 && (!this.memHot || time < this.memHot.time)) this.memHot = { ...entry, ghost: null };
    // A weekend run: the board in the finish arena shows the weekend's hot seat (the rival, or you when you beat it).
    if (this.d.weekend && local && !assistedRun && time > 0 && (!this.memHot || time < this.memHot.time)) this.memHot = { ...entry, ghost: null };
    if (local) {
      this.lastRun = run;
      const oldPb = loadPb(seed, this.assisted);
      // Records count on the track's own condition only: a run on another condition is practice.
      const isPb = !this.d.practice && savePbIfBetter(run);
      const kind = this.assisted ? 'Assisted personal best' : 'Personal best';
      this.resultPb = isPb
        ? oldPb
          ? `${kind}! ${deltaText(time - oldPb.time)} on your last best (${formatTime(oldPb.time)}).`
          : `${kind} saved. Your ghost rides with you next time (G hides it).`
        : oldPb
          ? `Your ${this.assisted ? 'assisted ' : ''}best is ${formatTime(oldPb.time)} (${deltaText(time - oldPb.time)}).`
          : '';
      if (this.assisted) this.resultPb += `${this.resultPb ? ' ' : ''}Assisted runs have their own records.`;
      if (this.d.practice) this.resultPb += `${this.resultPb ? ' ' : ''}Practice: records count on the track's own condition (${this.d.track.seededCondition}).`;
      if (this.target) {
        this.resultChallenge = challengeResultLine(time, this.target.time, this.target.name);
      }
      if (this.d.daily && !this.d.practice) this.daily = recordDailyRun(this.d.daily, time, this.assisted);
      if (isPb) this.d.ui.comment(this.comm.line('pb', { name: r.name }), 3);
      const holder = this.hotSeat();
      if (!this.assisted && (!before || time < before.time)) {
        this.d.ui.comment(this.comm.line('hotseat', { name: r.name, t: formatTime(time) }), 5);
        this.d.audio.crowdCheer(1);
      } else if (holder) this.d.ui.comment(this.comm.line('miss', { name: r.name, d: (time - holder.time).toFixed(2) }), 5);
    } else if (!before || time < before.time) {
      this.d.ui.comment(this.comm.line('hotseat', { name: r.name, t: formatTime(time) }), 4);
    }
    if (time > 0) this.finishLog.push({ name: r.name, time, assisted: assistedRun });
    this.updateResultHot();
  }

  /** The finishers of this run, fastest first. */
  finishers(): { name: string; time: number; assisted: boolean }[] {
    return [...this.finishLog].sort((a, b) => a.time - b.time);
  }

  updateResultHot() {
    const h = this.hotSeat();
    this.resultHot = h ? `HOT SEAT <b>${esc(h.name)}</b> ${formatTime(h.time)}` : '';
  }

  // ---------------------------------------------------------------- per frame

  /** Per rendered frame: ghosts, recordings, tips, crowd, HUD lines. */
  frame(dt: number, raceTime: number, riders: RaceRider[], local: RaceRider | null, splitsHeld: boolean, camera?: PerspectiveCamera) {
    // Ghost playback on the race clock. The ghosts wait out of sight until the clock starts: in the start hut they
    // stand on the start line, right in front of the player.
    const eye = camera?.position;
    const dir = camera ? camera.getWorldDirection(_dir) : null;
    for (const g of this.ghostSlots) {
      g.player.sample(this.started ? raceTime : 0, g.pose);
      if (this.ghostsOn) g.view.update(g.pose, dt, eye);
      this.fade(g.view, g.pose, 0.38, eye, dir);
    }
    for (const r of riders) {
      if (r.kind === 'local') continue;
      r.view.setHidden(!this.started);
      this.fade(r.view, r.pose, 0.3, eye, dir);
    }
    if (this.started) {
      for (const r of riders) {
        const t = this.riders.get(r.id);
        if (t && r.finishTime === null) t.recorder.push(raceTime, r.pose);
      }
    }
    const h = this.hotSeat();
    this.d.ui.hotLine(h ? `HOT SEAT <b>${esc(h.name)}</b> ${formatTime(h.time)}` : 'HOT SEAT empty');
    this.d.ui.splitsPanel(splitsHeld ? this.panelHtml(riders, local) : null);
    if (local?.sim && this.started && !local.sim.finished) {
      this.tips(local.sim, dt);
      this.crowd(local.sim);
    }
  }

  /** A ghost that is within a few metres in front of the camera fades out, so it never blocks the view. */
  private fade(view: RiderView, p: RiderPose, base: number, eye?: Vector3, dir?: Vector3 | null) {
    if (!eye || !dir) return;
    _d.set(p.x - eye.x, p.y + 0.9 - eye.y, p.z - eye.z);
    const dist = _d.length();
    const ahead = dist > 1e-3 ? _d.dot(dir) / dist : 1;
    // Full opacity from 7 m, gone inside 2 m; only for riders in front of the camera.
    const k = ahead > 0.1 ? Math.min(1, Math.max(0, (dist - 2) / 5)) : 1;
    view.setGhostOpacity(base * k);
  }

  /** Crowd spots: cowbells, horns and chainsaws as the rider passes. */
  private crowd(sim: BikeSim) {
    const spots = this.course.crowd;
    while (this.crowdNext < spots.length && spots[this.crowdNext] < sim.s - 5) this.crowdNext++;
    if (this.crowdNext < spots.length && sim.s > spots[this.crowdNext] - 25) {
      this.d.audio.crowdCheer(0.7);
      this.crowdNext++;
    }
  }

  /** Crowd loudness 0..1 near the crowd spots (the crowd loop). */
  crowdNear(s: number): number {
    let best = 1e9;
    for (const c of [this.d.track.startS, ...this.course.crowd]) best = Math.min(best, Math.abs(s - c));
    return Math.max(0, Math.min(1, 1 - best / 70));
  }

  private key(a: Action) {
    return bindingText(this.d.input.bindings, a, this.d.input.lastDevice).split(' / ')[0];
  }

  /** First-run riding tips, once each. */
  private tips(sim: BikeSim, dt: number) {
    if (!this.d.tips) return;
    this.tipCooldown -= dt;
    if (this.tipCooldown > 0 || sim.crashed || !sim.grounded) return;
    const tr = this.d.track;
    const show = (id: string, text: string) => {
      if (this.tipsDone.has(id)) return false;
      this.tipsDone.add(id);
      markTipShown(id);
      this.d.ui.tip(text);
      this.tipCooldown = 4;
      return true;
    };
    // A corner ahead that is faster than the grip allows.
    for (let a = 18; a <= 45; a += 3) {
      const k = Math.abs(tr.curvatureAt(sim.s + a));
      if (k < 0.008) continue;
      const vc = Math.sqrt((sim.cfg.grip * FEEL.g * (1 + FEEL.bermExtra * Math.min(1, Math.abs(tr.bankAt(sim.s + a)) / 0.46)) * 0.9) / k);
      if (sim.speed > vc + 1.5 && show('brake', `Hold ${this.key('brake')} to brake before the corner`)) return;
      break;
    }
    for (const r of tr.rollers) if (sim.s > r.s0 - 15 && sim.s < r.s0 + 10 && show('pump', `Hold ${this.key('pump')} on the back of the roller to pump`)) return;
    const steep = (tr.sampleArr(tr.baseY, sim.s + 10) - tr.sampleArr(tr.baseY, sim.s + 40)) / 30;
    if (steep > 0.36 && show('steep', `Hold ${this.key('weightBack')} on steep drops`)) return;
    const j = tr.nextJump(sim.s);
    if (j && j.lipS - sim.s < 30 && j.lipS - sim.s > 12 && sim.speed > 14) show('scrub', `Steer + ${this.key('pump')} at the lip to scrub`);
  }

  /** The splits and standings panel (hold Tab). */
  private panelHtml(riders: RaceRider[], local: RaceRider | null): string {
    const n = this.course.splits.length;
    const mine = local ? this.riders.get(local.id) : undefined;
    let html = '<div class="cap">SPLITS</div><table><tr><th>Split</th><th>Section</th><th>You</th><th>Your best</th><th>' + (this.target ? 'Target' : 'Leader') + '</th></tr>';
    for (let i = 0; i < n; i++) {
      const me = mine?.splits[i];
      const pb = this.pb?.splits[i];
      const tgt = this.target?.splits[i];
      const lead = this.target ? (tgt !== undefined && tgt >= 0 ? { time: tgt } : null) : local ? this.leaderAt(i, local.id) : null;
      const cell = (ref: number | undefined) => {
        if (ref === undefined || ref < 0) return '<td>-</td>';
        if (me === undefined) return `<td>${formatTime(ref)}</td>`;
        const d = me - ref;
        return `<td class="${d < 0 ? 'g' : 'r'}">${deltaText(d)}</td>`;
      };
      html += `<tr><td>${i + 1}</td><td class="sec">${esc(this.course.splitNames[i] ?? '')}</td><td>${me !== undefined ? formatTime(me) : '-'}</td>${cell(pb)}${cell(lead?.time)}</tr>`;
    }
    html += '</table>';
    const labels = this.ghostSlots.map((g) => g.label);
    if (labels.length) html += `<div class="cap">GHOSTS</div><div class="sec">${labels.map(esc).join(' · ')}</div>`;
    html += `<div class="cap">YOUR SETUP</div><div class="sec">${esc(setupShort(this.setup) || 'Default setup')}</div>`;
    html += '<div class="cap">STANDINGS</div><table>';
    const rows = riders
      .map((r) => {
        const t = this.riders.get(r.id);
        let k = -1;
        if (t) for (let i = 0; i < n; i++) if (t.splits[i] !== undefined) k = i;
        return { r, k, last: t && k >= 0 ? t.splits[k]! : Infinity };
      })
      .sort((a, b) => {
        if (a.r.finishTime !== null && b.r.finishTime !== null) return a.r.finishTime - b.r.finishTime;
        if (a.r.finishTime !== null) return -1;
        if (b.r.finishTime !== null) return 1;
        return b.k - a.k || a.last - b.last;
      });
    rows.forEach((x, i) => {
      const where = x.r.finishTime !== null ? formatTime(x.r.finishTime) : x.k >= 0 ? `split ${x.k + 1} ${formatTime(x.last)}` : 'on course';
      html += `<tr><td>${i + 1}</td><td>${esc(x.r.name)}${x.r.isAi ? ' (AI)' : ''}${(x.r.kind === 'local' ? this.assisted : !!x.r.assisted) ? ASSIST_MARK : ''}</td><td>${where}</td></tr>`;
    });
    html += '</table>';
    return html;
  }

  dispose() {
    for (const g of this.ghostSlots) g.view.dispose();
    this.ghostSlots = [];
  }
}

/** A ghost label with the setup of its run, when it is not the default: "Your best (mud, soft)". */
function withSetup(label: string, su: string | undefined): string {
  const s = parseSetupCode(su);
  const t = s ? setupShort(s) : '';
  return t ? `${label} (${t})` : label;
}
