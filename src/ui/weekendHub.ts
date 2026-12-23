import { formatTime } from '../util/math';
import { conditionLabel, type Condition } from '../track/conditions';
import { parseSeedText } from '../race/seedtext';
import { hashSeed } from '../util/rng';
import type { GhostRun } from '../race/ghost';
import type { FieldJob, FieldResult } from '../race/field';
import { simulateField } from '../race/field';
import {
  FINAL_POINTS,
  PLAYER_ID,
  beginRankedRun,
  finishRankedRun,
  pendingTime,
  Q1_TO_FINAL,
  Q2_TO_FINAL,
  SESSIONS,
  SESSION_LABEL,
  endPractice,
  finalists,
  hotSeatAfter,
  loadWeekend,
  newWeekend,
  playerIndex,
  recordFieldPractice,
  recordPractice,
  recordSession,
  riderRain,
  riderWear,
  riderWeather,
  saveWeekend,
  sessionProfile,
  startOrder,
  tyreWarning,
  weekendResults,
  type SessionId,
  type Times,
  type WeekendState,
} from '../race/weekend';
import { SERIES_ROUNDS, addRound, loadSeries, newSeries, saveSeries, seriesDone, seriesWeekend, standings, type SeriesState } from '../race/series';
import { canvasBlob, renderStandingsCard, shareCard, type StandingsCardData } from './card';
import type { WeekendRun } from '../game';
import { setupEditor } from './setupEditor';
import type { BikeSetup } from '../physics/setup';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** What the weekend screens need from the game. */
export interface WeekendHost {
  playerName(): string;
  /** The seed text in the menu (a weekend rides it; a series takes it as the series seed). */
  seedText(): string;
  /** Start a run of the weekend (the game shows its results screen with "Back to the weekend" after it). */
  ride(run: WeekendRun): void;
  /** Show the weekend screen (the game hides the others and stops the run). */
  show(): void;
  toMenu(): void;
  setup(): BikeSetup;
  setSetup(s: BikeSetup): void;
}

/** One AI result as it shows on the board. */
interface Shown {
  id: string;
  time: number | null;
  cond: Condition;
}

/** The session on the screen: its AI results as they come in, and how far the board has played. */
interface Live {
  session: SessionId;
  order: string[];
  results: Map<string, FieldResult>;
  /** Riders of the start order that have come down on the board (Q1, Q2, final). */
  shown: number;
  /** The player's time of this session (undefined: not ridden yet). */
  player?: number | null;
  /** The next board step (ms). */
  nextAt: number;
  /** All AI results are in. */
  done: boolean;
  /** A rival ghost was asked for (the leader when the player starts). */
  rival?: { id: string; run: GhostRun | null; waiting: boolean };
}

/** Seconds between two riders on the board (a TV edit of the session). */
const BOARD_STEP = 1100;

/**
 * The race weekend and series screens: the forecast, the session, the board (times come in as the AI riders finish),
 * the hot seat of the final, the bike setup, the points and the standings. The AI times come from a worker that runs
 * the same simulation as the AI riders in the game (`race/field.ts`).
 */
export class WeekendHub {
  w: WeekendState | null = null;
  series: SeriesState | null = null;
  private live: Live | null = null;
  private worker: Worker | null = null;
  private token = 0;
  private view: 'weekend' | 'standings' = 'weekend';
  private busy = false;
  /** True while the player rides a weekend run (the results screen shows "Back to the weekend"). */
  riding: WeekendRun | null = null;
  private ridingSession: SessionId | null = null;
  /** Debug and checks: the board plays this many times faster. */
  boardSpeed = 1;

  constructor(private h: WeekendHost) {}

  bind() {
    $('btn-weekend').addEventListener('click', () => this.openWeekend());
    $('btn-series').addEventListener('click', () => this.openSeries());
    $('btn-wk-menu').addEventListener('click', () => this.leave());
    $('btn-wk-standings').addEventListener('click', () => {
      this.view = this.view === 'standings' ? 'weekend' : 'standings';
      this.render();
    });
    setupEditor($('wk-setup'), () => this.h.setup(), (s) => {
      this.h.setSetup(s);
      this.renderTyreWarning();
    });
    this.menuLines();
  }

  /** The menu lines under the weekend and series buttons: new, or continue. */
  menuLines() {
    const w = loadWeekend('single');
    const s = loadSeries();
    $('weekend-sub').textContent = w ? `Continue: ${w.venue} · ${w.stage === 'done' ? 'results' : SESSION_LABEL[w.stage]}` : 'Practice, qualifying, final';
    $('series-sub').textContent = s ? (seriesDone(s) ? `Series ${s.seedText}: final standings` : `Continue: round ${s.round + 1}/${SERIES_ROUNDS} · ${s.venues[s.round].name}`) : `${SERIES_ROUNDS} venues, points`;
  }

  // ---------------------------------------------------------------- open, leave

  /** A single weekend: continue the saved one, or start one on the seed in the menu. */
  openWeekend() {
    let w = loadWeekend('single');
    if (!w || w.stage === 'done') {
      const text = this.h.seedText().trim() || 'PINE42';
      const seed = parseSeedText(text);
      w = newWeekend({ seed, seedText: text, venue: venueName(text), playerName: this.h.playerName() });
      saveWeekend(w, 'single', true);
    }
    this.series = null;
    this.enter(w);
  }

  /** A series: continue the saved one, or start one with the seed in the menu as the series seed. */
  openSeries() {
    let s = loadSeries();
    if (!s) {
      s = newSeries(this.h.seedText(), this.h.playerName());
      saveSeries(s);
    }
    this.series = s;
    // A round that was finished before a reload: show its results first ("Next round" goes on).
    const last = loadWeekend('series');
    if (last && last.stage === 'done' && last.series && last.series.id === s.seedText && last.series.round === s.round - 1) {
      this.enter(last);
      return;
    }
    if (seriesDone(s)) {
      this.w = null;
      this.view = 'standings';
      this.h.show();
      this.render();
      return;
    }
    let w = loadWeekend('series');
    if (!w || !w.series || w.series.id !== s.seedText || w.series.round !== s.round) {
      w = seriesWeekend(s)!;
      saveWeekend(w, 'series', true);
    }
    this.enter(w);
  }

  /**
   * Save the weekend. When another tab saved a newer one, it is loaded and shown instead of being overwritten (false:
   * the caller stops what it did with the old state).
   */
  private save(): boolean {
    const w = this.w;
    if (!w || saveWeekend(w)) return true;
    const kind = w.series ? 'series' : 'single';
    const fresh = loadWeekend(kind);
    if (!fresh) {
      saveWeekend(w, kind, true);
      return true;
    }
    this.stopWorker();
    if (this.series) this.series = loadSeries() ?? this.series;
    this.w = fresh;
    this.live = null;
    this.startSession();
    this.menuLines();
    this.render();
    $('wk-note').textContent = 'This weekend was changed in another tab. The newer state is loaded.';
    return false;
  }

  private enter(w: WeekendState) {
    this.w = w;
    this.view = 'weekend';
    this.live = null;
    this.h.show();
    this.startSession();
    this.render();
  }

  private leave() {
    this.stopWorker();
    this.live = null;
    this.menuLines();
    this.h.toMenu();
  }

  /** Start a new weekend or series from scratch (the saved one is dropped). */
  restart(kind: 'weekend' | 'series') {
    this.stopWorker();
    if (kind === 'series') {
      saveSeries(null);
      saveWeekend(null, 'series');
      this.openSeries();
    } else {
      saveWeekend(null, 'single');
      this.openWeekend();
    }
  }

  // ---------------------------------------------------------------- the AI field

  private stopWorker() {
    this.token++;
    this.worker?.terminate();
    this.worker = null;
  }

  /** Run AI jobs in the worker (or on the main thread, one per frame, when there is no worker). */
  private runJobs(jobs: FieldJob[], onResult: (r: FieldResult) => void, onDone: () => void) {
    const w = this.w!;
    const token = ++this.token;
    if (!jobs.length) {
      queueMicrotask(onDone);
      return;
    }
    try {
      if (!this.worker) this.worker = new Worker(new URL('../race/field.worker.ts', import.meta.url), { type: 'module' });
      this.worker.onmessage = (e: MessageEvent<{ token: number; result?: FieldResult; done?: boolean; error?: string }>) => {
        if (e.data.token !== token) return;
        if (e.data.result) onResult(e.data.result);
        if (e.data.error) console.warn('[downhill] field worker', e.data.error);
        if (e.data.done) onDone();
      };
      this.worker.onerror = (err) => {
        console.warn('[downhill] field worker failed, the main thread runs the field', err);
        this.worker?.terminate();
        this.worker = null;
        if (token === this.token) this.runJobs(jobs, onResult, onDone);
      };
      this.worker.postMessage({ seed: w.seed, jobs, token });
    } catch {
      // No worker: one rider per frame on the main thread.
      let i = 0;
      const step = () => {
        if (token !== this.token) return;
        if (i >= jobs.length) return onDone();
        onResult(simulateField(w.seed, [jobs[i++]])[0]);
        setTimeout(step, 0);
      };
      setTimeout(step, 0);
    }
  }

  /** The AI jobs of a session, in start order. */
  private jobsFor(session: SessionId): FieldJob[] {
    const w = this.w!;
    const order = startOrder(w, session);
    const jobs: FieldJob[] = [];
    order.forEach((id, i) => {
      const r = w.field.find((x) => x.id === id)!;
      if (!r.ai) return;
      const idx = session === 'practice' ? 0 : i;
      jobs.push({ id, name: r.name, profile: sessionProfile(r, session, w.seed), cond: riderWeather(w, session, idx), wear: riderWear(w, session, idx), rain: riderRain(w, session, idx) });
    });
    return jobs;
  }

  /** Start the session that is next: its AI runs go to the worker. */
  private startSession() {
    const w = this.w;
    if (!w || w.stage === 'done') return;
    const session = w.stage;
    if (this.live?.session === session) return;
    const order = startOrder(w, session);
    const live: Live = { session, order, results: new Map(), shown: 0, nextAt: performance.now() + 600, done: false };
    // A ranked run that was started is a ridden run: a time if it was finished, else a DNF (also after a reload).
    const stored = pendingTime(w, session);
    if (stored !== undefined) live.player = stored;
    this.live = live;
    if (session === 'practice' && Object.keys(w.practice.times).filter((id) => id !== PLAYER_ID).length >= order.length - 1) {
      // The field's practice times are stored already.
      live.done = true;
      return;
    }
    this.runJobs(
      this.jobsFor(session),
      (r) => {
        if (this.live !== live) return;
        live.results.set(r.id, r);
        this.render();
      },
      () => {
        if (this.live !== live) return;
        live.done = true;
        if (session === 'practice') {
          const t: Times = {};
          for (const [id, r] of live.results) t[id] = r.time;
          recordFieldPractice(w, t);
          this.save();
        }
        this.render();
      },
    );
  }

  // ---------------------------------------------------------------- the board

  /** Per frame while the weekend screen shows: the board plays the riders down one by one. */
  tick(now: number) {
    const live = this.live;
    const w = this.w;
    if (!live || !w || live.session === 'practice' || this.riding) return;
    if (now < live.nextAt) return;
    const me = playerIndex(w, live.session);
    let moved = false;
    while (live.shown < live.order.length && now >= live.nextAt) {
      const id = live.order[live.shown];
      // The player's own slot: wait for the run.
      if (id === PLAYER_ID) {
        if (live.player === undefined) break;
      } else if (!live.results.has(id)) break;
      live.shown++;
      moved = true;
      live.nextAt = now + BOARD_STEP / this.boardSpeed;
    }
    if (moved) {
      if (me >= 0 && live.shown === me) this.prepareRival();
      this.maybeComplete();
      this.render();
    }
  }

  /** Skip the board to the player's run (or to the end of the session after it). */
  skip() {
    const live = this.live;
    const w = this.w;
    if (!live || !w) return;
    const me = playerIndex(w, live.session);
    const target = me >= 0 && live.player === undefined ? me : live.order.length;
    while (live.shown < target) {
      const id = live.order[live.shown];
      if (id !== PLAYER_ID && !live.results.has(id)) break;
      live.shown++;
    }
    if (me >= 0 && live.shown === me) this.prepareRival();
    this.maybeComplete();
    this.render();
  }

  /** The leader when the player starts (the hot seat in the final): ask the worker for the ghost of that run. */
  private prepareRival() {
    const live = this.live;
    const w = this.w;
    if (!live || !w || live.rival) return;
    const before = live.order.slice(0, live.shown).filter((id) => id !== PLAYER_ID);
    let best: FieldResult | null = null;
    for (const id of before) {
      const r = live.results.get(id);
      if (r?.time != null && (!best || r.time < best.time!)) best = r;
    }
    if (!best) return;
    const rival = { id: best.id, run: null as GhostRun | null, waiting: true };
    live.rival = rival;
    const i = live.order.indexOf(best.id);
    const r = w.field.find((x) => x.id === best!.id)!;
const job: FieldJob = { id: r.id, name: r.name, profile: sessionProfile(r, live.session, w.seed), cond: riderWeather(w, live.session, i), wear: riderWear(w, live.session, i), rain: riderRain(w, live.session, i), ghost: true };
    // The rest of the session may still run in the worker: the ghost job runs on the main thread in one go (about 0.3 s).
    setTimeout(() => {
      if (this.live !== live) return;
      try {
        rival.run = simulateField(w.seed, [job])[0].ghost ?? null;
      } catch {
        rival.run = null;
      }
      rival.waiting = false;
      this.render();
    }, 30);
  }

  /** When every rider has come down (the player too), the session goes into the weekend. */
  private maybeComplete() {
    const live = this.live;
    const w = this.w;
    if (!live || !w || live.session === 'practice' || w.stage !== live.session) return;
    if (live.shown < live.order.length) return;
    const t: Times = {};
    for (const id of live.order) t[id] = id === PLAYER_ID ? (live.player ?? null) : live.results.get(id)?.time ?? null;
    recordSession(w, live.session, t);
    if (!this.save()) return;
    // recordSession moved the stage on (TypeScript still sees the stage of the check above).
    if ((w.stage as string) === 'done' && this.series && w.series) {
      if (addRound(this.series, w, weekendResults(w))) saveSeries(this.series);
    }
    this.menuLines();
  }

  // ---------------------------------------------------------------- the player's runs

  private ridePractice() {
    const w = this.w!;
    this.go('practice', riderWeather(w, 'practice', 0), riderWear(w, 'practice', 0), riderRain(w, 'practice', 0), null, false);
  }

  private rideSession() {
    const w = this.w!;
    const live = this.live!;
    const i = playerIndex(w, live.session);
    const rv = live.rival?.run ?? null;
    this.go(live.session, riderWeather(w, live.session, i), riderWear(w, live.session, i), riderRain(w, live.session, i), rv ? { label: live.session === 'final' ? 'HOT SEAT' : 'LEADER', run: rv } : null, true);
  }

  private go(session: SessionId, cond: Condition, wear: number, rain: number, rival: WeekendRun['rival'], ranked: boolean) {
    const w = this.w!;
    // A ranked run is one run only: from the start on it counts as a run without a time (a reload is a DNF). The time
    // comes in at the finish (runFinished).
    if (ranked && beginRankedRun(w, session) && !this.save()) return;
    const run: WeekendRun = { seed: w.seed, seedText: w.seedText, cond, wear, rain, rival, ranked, title: `${SESSION_LABEL[session]} · ${w.venue}` };
    this.riding = run;
    this.ridingSession = session;
    this.h.ride(run);
  }

  /** The game: the local rider crossed the finish line of a weekend run. A ranked time is saved at once (a reload keeps it). */
  runFinished(time: number) {
    const w = this.w;
    const session = this.ridingSession;
    if (!w || !session || !this.riding?.ranked || w.stage !== session || this.live?.session !== session || this.live.player !== undefined) return;
    if (finishRankedRun(w, session, time)) this.save();
  }

  /** The game: the player's weekend run ended (time with penalties, or null: did not finish or quit). */
  runDone(time: number | null) {
    const w = this.w;
    const session = this.ridingSession;
    this.riding = null;
    this.ridingSession = null;
    if (!w || !session) return;
    if (session === 'practice') {
      recordPractice(w, time);
    } else if (w.stage === session && this.live?.session === session && this.live.player === undefined) {
      this.live.player = time;
      w.pending = { session, time };
      // The player's slot comes down on the board now.
      const me = playerIndex(w, session);
      if (this.live.shown === me) this.live.shown++;
      this.live.nextAt = performance.now() + 900;
      this.maybeComplete();
    }
    this.save();
    this.menuLines();
  }

  /** Back from the results screen to the weekend. */
  back() {
    if (!this.w && !this.series) return this.h.toMenu();
    this.h.show();
    this.render();
  }

  private nextSession() {
    const w = this.w!;
    if (w.stage === 'practice') endPractice(w);
    if (!this.save()) return;
    this.live = null;
    this.startSession();
    this.render();
  }

  private nextRound() {
    const s = this.series;
    if (!s) return;
    if (seriesDone(s)) {
      this.w = null;
      saveWeekend(null, 'series');
      this.view = 'standings';
      this.render();
      return;
    }
    const w = seriesWeekend(s)!;
    saveWeekend(w, 'series', true);
    this.enter(w);
  }

  // ---------------------------------------------------------------- render

  render() {
    if (!$('weekend').classList.contains('show')) return;
    const w = this.w;
    const s = this.series;
    $('wk-title').textContent = s ? `SERIES ${s.seedText} · ${seriesDone(s) && !w ? 'FINAL STANDINGS' : `ROUND ${(w?.series?.round ?? s.round) + 1} OF ${SERIES_ROUNDS}`}` : 'RACE WEEKEND';
    $('wk-venue').textContent = w ? w.venue : s ? s.venues.map((v) => v.name).join(' · ') : '';
    $('btn-wk-standings').classList.toggle('hidden', !s || (!w && seriesDone(s!)));
    $('btn-wk-standings').textContent = this.view === 'standings' ? 'Back to the weekend' : 'Series standings';
    this.renderForecast();
    this.renderTyreWarning();
    const actions = $('wk-actions');
    actions.textContent = '';
    const button = (text: string, primary: boolean, on: () => void, id?: string, disabled = false) => {
      const b = document.createElement('button');
      b.textContent = text;
      if (primary) b.className = 'primary';
      if (id) b.id = id;
      b.disabled = disabled;
      b.addEventListener('click', on);
      actions.appendChild(b);
      return b;
    };
    if ((this.view === 'standings' && s) || (!w && s)) {
      this.renderStandings(s!);
      $('wk-session').innerHTML = seriesDone(s!) ? `<b>Series result</b> after ${SERIES_ROUNDS} rounds.` : `<b>Standings</b> after ${s!.round} of ${SERIES_ROUNDS} rounds.`;
      $('wk-hot').classList.add('hidden');
      if (seriesDone(s!)) {
        button('Share result card', true, () => void this.shareCard('series'), 'btn-wk-card');
        button('New series', false, () => this.restart('series'));
      }
      return;
    }
    if (!w) return;
    const live = this.live;
    const st = w.stage;
    const hot = $('wk-hot');
    hot.classList.add('hidden');
    if (st === 'done') {
      this.renderResults(w);
      const mine = weekendResults(w).find((r) => r.id === PLAYER_ID);
      $('wk-session').innerHTML = `<b>Final results</b> · points for the ${w.series ? 'series' : 'weekend'}.${mine ? ` You: <b>${ordinal(mine.place)}</b>, <b>${mine.points}</b> points${mine.from === 'q2' ? ' (out in Q2)' : ''}.` : ''}`;
      if (s && w.series) button(seriesDone(s) ? 'Series result' : `Next round: ${s.venues[s.round].name}`, true, () => this.nextRound(), 'btn-wk-next');
      button('Share result card', !s, () => void this.shareCard('weekend'), 'btn-wk-card');
      if (!s) button('New weekend', false, () => this.restart('weekend'));
      return;
    }
    if (st === 'practice') {
      const fieldIn = Object.keys(w.practice.times).filter((id) => id !== PLAYER_ID).length + (live?.results.size ?? 0);
      $('wk-session').innerHTML = `<b>Practice</b> · free runs, learn the lines. Your best: <b>${w.practice.best !== null ? formatTime(w.practice.best) : '-'}</b> (${w.practice.runs} ${w.practice.runs === 1 ? 'run' : 'runs'}).${live && !live.done ? ` The field rides: ${Math.min(fieldIn, w.field.length - 1)}/${w.field.length - 1}.` : ''}`;
      this.renderBoard(w, 'practice');
      button(w.practice.runs ? 'Ride another practice run' : 'Ride a practice run', true, () => this.ridePractice(), 'btn-wk-ride');
      button(`Go to ${SESSION_LABEL.q1}`, false, () => this.nextSession(), 'btn-wk-next');
      return;
    }
    // Q1, Q2 or the final.
    if (!live || live.session !== st) {
      this.startSession();
      return;
    }
    const me = playerIndex(w, st);
    const n = live.order.length;
    const rules = st === 'q1' ? `The fastest ${Q1_TO_FINAL} go to the final, the others to Q2.` : st === 'q2' ? `The fastest ${Q2_TO_FINAL} go to the final.` : 'The slowest qualifier starts first. The fastest time takes the hot seat.';
    const you = me >= 0 ? `You start ${me + 1} of ${n}.` : st === 'q2' ? 'You are in the final already: watch Q2.' : 'You did not reach the final: watch it.';
    const onCourse = live.shown < n ? live.order[live.shown] : null;
    const onName = onCourse ? (onCourse === PLAYER_ID ? 'You' : nameOf(w, onCourse)) : '';
    const state = live.shown >= n ? 'Session complete.' : onCourse === PLAYER_ID && live.player === undefined ? '<b>You are in the start hut.</b>' : `On course: <b>${esc(onName)}</b> (${live.shown + 1} of ${n}).`;
    $('wk-session').innerHTML = `<b>${SESSION_LABEL[st]}</b> · ${rules} ${you}<br>${state}`;
    if (st === 'final') {
      const h = hotSeatAfter(w, this.timesShown(live), live.shown);
      hot.classList.remove('hidden');
      hot.innerHTML = h ? `HOT SEAT <b>${esc(h.id === PLAYER_ID ? 'You' : nameOf(w, h.id))}</b> ${formatTime(h.time)}` : 'HOT SEAT empty';
    }
    this.renderBoard(w, st);
    const myTurn = me >= 0 && live.player === undefined && live.shown === me;
    if (myTurn) {
      const waiting = live.rival?.waiting ?? false;
      button(waiting ? 'Getting the start hut ready…' : `Ride your ${st === 'final' ? 'final' : SESSION_LABEL[st]} run`, true, () => this.rideSession(), 'btn-wk-ride', waiting);
    } else if (live.shown < n) {
      const blocked = me >= 0 && live.player === undefined ? live.order.slice(live.shown, me).some((id) => !live.results.has(id)) : false;
      button(me >= 0 && live.player === undefined ? 'Skip to your run' : 'Skip to the end', false, () => this.skip(), 'btn-wk-skip', blocked && live.shown < me && !live.results.has(live.order[live.shown]));
    } else button(st === 'final' ? 'Show the results' : `Go to ${SESSION_LABEL[nextOf(st)]}`, true, () => this.nextSession(), 'btn-wk-next');
  }

  private timesShown(live: Live): Times {
    const t: Times = {};
    for (const id of live.order.slice(0, live.shown)) t[id] = id === PLAYER_ID ? (live.player ?? null) : live.results.get(id)?.time ?? null;
    return t;
  }

  /** One line when the tyres do not fit the weather of the player's start slot (wet with dry tyres, dry with mud tyres). */
  private renderTyreWarning() {
    const box = $('wk-tyrewarn');
    const w = this.w;
    let text = '';
    if (w && this.view === 'weekend' && w.stage !== 'done') {
      const me = w.stage === 'practice' ? 0 : playerIndex(w, w.stage);
      const ridden = w.stage !== 'practice' && this.live?.session === w.stage && this.live.player !== undefined;
      if (me >= 0 && !ridden) text = tyreWarning(riderWeather(w, w.stage, me), this.h.setup().tyre);
    }
    box.textContent = text;
    box.classList.toggle('hidden', !text);
  }

  private renderForecast() {
    const box = $('wk-forecast');
    const w = this.w;
    box.textContent = '';
    box.classList.toggle('hidden', !w || this.view === 'standings');
    if (!w) return;
    for (const s of SESSIONS) {
      const f = w.forecast[s];
      const cell = document.createElement('div');
      const cur = w.stage === s;
      cell.className = `wk-fc ${f.cond}${cur ? ' cur' : ''}${SESSIONS.indexOf(s) < SESSIONS.indexOf(w.stage === 'done' ? 'final' : w.stage) || w.stage === 'done' ? ' past' : ''}`;
      const name = document.createElement('b');
      name.textContent = SESSION_LABEL[s];
      const ic = document.createElement('span');
      ic.className = `wx ${f.cond}`;
      ic.setAttribute('aria-hidden', 'true');
      const txt = document.createElement('small');
      const rain = f.to === 'wet' && (f.strength ?? 1) < 0.7 ? 'a shower' : f.to ? conditionLabel(f.to).toLowerCase() : '';
      txt.textContent = f.to && f.turnAt !== undefined ? `${conditionLabel(f.cond)}, then ${rain} from rider ${f.turnAt + 1}` : conditionLabel(f.cond);
      cell.title = `${SESSION_LABEL[s]}: ${txt.textContent}`;
      cell.append(name, ic, txt);
      if (f.to) {
        const ic2 = document.createElement('span');
        ic2.className = `wx ${f.to} small`;
        ic2.setAttribute('aria-hidden', 'true');
        cell.appendChild(ic2);
      }
      box.appendChild(cell);
    }
  }

  /** The board of a session: the riders down so far, fastest first, with the gap and their weather. */
  private renderBoard(w: WeekendState, session: SessionId) {
    const rows: Shown[] = [];
    const live = this.live;
    if (session === 'practice') {
      for (const [id, t] of Object.entries(w.practice.times)) rows.push({ id, time: t, cond: riderWeather(w, 'practice', 0) });
      if (live) for (const [id, r] of live.results) if (!(id in w.practice.times)) rows.push({ id, time: r.time, cond: riderWeather(w, 'practice', 0) });
      if (w.practice.best !== null && !rows.some((r) => r.id === PLAYER_ID)) rows.push({ id: PLAYER_ID, time: w.practice.best, cond: riderWeather(w, 'practice', 0) });
    } else if (live) {
      live.order.slice(0, live.shown).forEach((id, i) => rows.push({ id, time: id === PLAYER_ID ? (live.player ?? null) : live.results.get(id)?.time ?? null, cond: riderWeather(w, session, i) }));
    }
    rows.sort((a, b) => (a.time === null ? 1 : b.time === null ? -1 : a.time - b.time));
    const best = rows.find((r) => r.time !== null)?.time ?? null;
    const cut = session === 'q1' ? Q1_TO_FINAL : session === 'q2' ? Q2_TO_FINAL : 0;
    let html = '<thead><tr><th>#</th><th>Rider</th><th>Time</th><th>Gap</th><th></th></tr></thead><tbody>';
    rows.forEach((r, i) => {
      const me = r.id === PLAYER_ID;
      const gap = r.time !== null && best !== null && i > 0 ? `+${(r.time - best).toFixed(2)}` : '';
      const cls = [me ? 'me' : '', cut && i === cut - 1 ? 'cut' : ''].join(' ').trim();
      html += `<tr${cls ? ` class="${cls}"` : ''}><td>${i + 1}</td><td>${esc(me ? `${nameOf(w, r.id)} (you)` : nameOf(w, r.id))}</td><td>${r.time !== null ? formatTime(r.time) : 'DNF'}</td><td>${gap}</td><td><span class="wx ${r.cond} small" title="${conditionLabel(r.cond)}"></span></td></tr>`;
    });
    if (!rows.length) html += '<tr><td colspan="5" class="waiting">No times yet.</td></tr>';
    html += '</tbody>';
    $('wk-board').innerHTML = html;
  }

  private renderResults(w: WeekendState) {
    const rows = weekendResults(w);
    let html = '<thead><tr><th>#</th><th>Rider</th><th>Time</th><th>Points</th></tr></thead><tbody>';
    for (const r of rows) {
      const me = r.id === PLAYER_ID;
      html += `<tr${me ? ' class="me"' : ''}><td>${r.place}</td><td>${esc(r.name)}${me ? ' (you)' : ''}${r.from === 'q2' ? ' <small>Q2</small>' : ''}</td><td>${r.time !== null ? formatTime(r.time) : 'DNF'}</td><td>${r.points}${r.quali ? ` <small>incl. ${r.quali} Q1</small>` : ''}</td></tr>`;
    }
    $('wk-board').innerHTML = html + '</tbody>';
  }

  private renderStandings(s: SeriesState) {
    const rows = standings(s);
    let html = `<thead><tr><th>#</th><th>Rider</th>${s.venues.map((v, i) => `<th title="${esc(v.name)}">R${i + 1}</th>`).join('')}<th>Points</th></tr></thead><tbody>`;
    for (const r of rows) {
      const me = r.id === PLAYER_ID;
      html += `<tr${me ? ' class="me"' : ''}><td>${r.place}</td><td>${esc(r.name)}${me ? ' (you)' : ''}</td>${r.perRound.map((p) => `<td>${p ?? '-'}</td>`).join('')}<td><b>${r.points}</b></td></tr>`;
    }
    $('wk-board').innerHTML = html + '</tbody>';
  }

  // ---------------------------------------------------------------- result card

  private cardData(kind: 'weekend' | 'series'): StandingsCardData | null {
    if (kind === 'series') {
      const s = this.series;
      if (!s) return null;
      const rows = standings(s);
      const me = rows.find((r) => r.id === PLAYER_ID)!;
      return {
        kind: `SERIES ${s.seedText}`,
        title: seriesDone(s) ? 'Final standings' : `After round ${s.round}`,
        sub: s.venues.map((v) => v.name).join(' · '),
        headline: `${ordinal(me.place)} · ${me.points} pts`,
        rows: rows.map((r) => ({ place: r.place, name: r.name, value: `${r.wins ? `${r.wins} win${r.wins > 1 ? 's' : ''}` : ''}`, points: r.points, me: r.id === PLAYER_ID })),
      };
    }
    const w = this.w;
    if (!w || w.stage !== 'done') return null;
    const rows = weekendResults(w);
    const me = rows.find((r) => r.id === PLAYER_ID)!;
    const f = w.forecast.final;
    return {
      kind: w.series ? `SERIES ${w.series.id} · ROUND ${w.series.round + 1}` : 'RACE WEEKEND',
      title: w.venue,
      sub: `Final: ${conditionLabel(f.cond).toLowerCase()}${f.to ? `, then ${conditionLabel(f.to).toLowerCase()}` : ''} · ${w.seedText}`,
      headline: `${ordinal(me.place)} · ${me.points} pts`,
      rows: rows.map((r) => ({ place: r.place, name: r.name, value: r.time !== null ? formatTime(r.time) : 'DNF', points: r.points, me: r.id === PLAYER_ID })),
    };
  }

  private async shareCard(kind: 'weekend' | 'series') {
    const d = this.cardData(kind);
    if (!d || this.busy) return;
    this.busy = true;
    try {
      const blob = await canvasBlob(renderStandingsCard(d));
      const how = await shareCard(blob, `downhill-${kind}-${d.title.replace(/\W+/g, '-').toLowerCase()}.png`, `${d.kind}: ${d.headline} on Downhill`);
      if (how === 'downloaded') $('wk-note').textContent = 'Result card saved to your downloads.';
    } catch {
      $('wk-note').textContent = 'The result card could not be made.';
    } finally {
      this.busy = false;
    }
  }

  /**
   * The line on the results screen after a weekend run: the provisional place among the riders down so far (or among
   * the field's practice times), and what it means for the session.
   */
  resultLine(time: number | null): string {
    const w = this.w;
    const session = this.ridingSession;
    if (!w || !session) return '';
    if (time === null) return session === 'practice' ? 'Practice run: no time.' : `${SESSION_LABEL[session]}: no time (DNF).`;
    const live = this.live;
    const others: number[] = [];
    if (session === 'practice') {
      for (const [id, t] of Object.entries(w.practice.times)) if (id !== PLAYER_ID && t !== null) others.push(t);
      if (live) for (const [id, r] of live.results) if (!(id in w.practice.times) && r.time !== null) others.push(r.time);
    } else if (live?.session === session) {
      for (const id of live.order.slice(0, live.shown)) {
        const t = id === PLAYER_ID ? null : live.results.get(id)?.time ?? null;
        if (t !== null) others.push(t);
      }
    }
    const place = others.filter((t) => t < time).length + 1;
    const of = others.length + 1;
    if (session === 'practice') return `Practice: ${ordinal(place)} of ${of} on the practice board.`;
    const cut = session === 'q1' ? Q1_TO_FINAL : session === 'q2' ? Q2_TO_FINAL : 1;
    const what = session === 'final' ? (place === 1 ? 'You take the hot seat.' : 'Not the hot seat.') : place <= cut ? `In the top ${cut} for now.` : `Outside the top ${cut} for now.`;
    return `${SESSION_LABEL[session]}: provisional ${ordinal(place)} of ${of} down. ${what}`;
  }

  /** Debug and checks: the player's run of the session that is on, without riding it (time in s, or null). */
  fakeRun(time: number | null) {
    const w = this.w;
    if (!w || w.stage === 'done') return false;
    this.ridingSession = w.stage;
    this.riding = { seed: w.seed, seedText: w.seedText, cond: 'dry', wear: 0, rival: null, ranked: w.stage !== 'practice', title: '' };
    this.runDone(time);
    this.render();
    return true;
  }

  /** Debug and checks. */
  debug() {
    const w = this.w;
    const live = this.live;
    return {
      stage: w?.stage ?? null,
      venue: w?.venue ?? null,
      seed: w?.seed ?? null,
      forecast: w?.forecast ?? null,
      practice: w?.practice ?? null,
      pending: w?.pending ?? null,
      rev: w?.rev ?? 0,
      tyreWarning: document.getElementById('wk-tyrewarn')?.textContent ?? '',
      session: live ? { session: live.session, order: live.order, shown: live.shown, results: live.results.size, done: live.done, player: live.player, rival: live.rival ? { id: live.rival.id, ready: !!live.rival.run } : null } : null,
      playerIndex: w && w.stage !== 'done' ? playerIndex(w, w.stage) : -1,
      finalists: w?.q2 ? finalists(w) : [],
      results: w?.stage === 'done' ? weekendResults(w) : null,
      series: this.series ? { seedText: this.series.seedText, round: this.series.round, venues: this.series.venues, standings: standings(this.series) } : null,
      riding: !!this.riding,
      points: FINAL_POINTS,
    };
  }
}

function nameOf(w: WeekendState, id: string): string {
  return w.field.find((r) => r.id === id)?.name ?? id;
}

function nextOf(s: SessionId): SessionId {
  return SESSIONS[Math.min(SESSIONS.length - 1, SESSIONS.indexOf(s) + 1)];
}

function ordinal(n: number): string {
  const v = n % 100;
  const suf = v >= 11 && v <= 13 ? 'th' : n % 10 === 1 ? 'st' : n % 10 === 2 ? 'nd' : n % 10 === 3 ? 'rd' : 'th';
  return `${n}${suf}`;
}

/** A venue name for a single weekend: from the seed text (an original place name). */
function venueName(text: string): string {
  const A = ['Val', 'Mont', 'Pic', 'Glen', 'Port', 'Cap', 'Riva', 'Coll', 'Roc'];
  const B = ['Ferrand', 'Corrie', 'Brune', 'Aldery', 'Tessore', 'Morvan', 'Halsey', 'Vorne', 'Caldera', 'Ostro', 'Liddel', 'Sarne'];
  const h = hashSeed(`VENUE-${text.trim().toUpperCase()}`);
  return `${A[h % A.length]} ${B[(h >>> 8) % B.length]}`;
}
