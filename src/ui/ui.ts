import { formatTime } from '../util/math';
import { formatSize } from '../util/device';
import { TEAM_CSS } from '../render/riderView';
import type { PlayerInfo, ResultRow } from '../net/protocol';

/** The small shield mark that shows an assisted rider in results and standings (static markup). */
export const ASSIST_MARK =
  '<span class="assist-mark" title="Assisted run" role="img" aria-label="assisted"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 1l6 2v4c0 4-3 7-6 8-3-1-6-4-6-8V3z" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M8 5v6M5 8h6" stroke="currentColor" stroke-width="1.5" fill="none"/></svg></span>';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

export type ScreenName = 'loading' | 'menu' | 'lobby' | 'results' | 'pause' | 'help' | 'weekend' | 'none';

/** One chip of the split bubble: a delta against the personal best or the leader. */
export interface SplitChip {
  text: string;
  sub: string;
  kind: 'green' | 'red' | 'neutral';
}

/** A row of a controls table: the action, a mode note, and cells (text, or a button when `onClick` is set). */
export interface ControlRow {
  label: string;
  mode?: string;
  cells: { text: string; onClick?: () => void; wait?: boolean }[];
}

export interface ProgressDot {
  id: string;
  slot: number;
  frac: number;
  me: boolean;
}

/** DOM menus and HUD. No game logic here. */
export class UI {
  readonly el = {
    name: $<HTMLInputElement>('in-name'),
    seed: $<HTMLInputElement>('in-seed'),
    code: $<HTMLInputElement>('in-code'),
    broker: $<HTMLInputElement>('in-broker'),
    quality: $<HTMLSelectElement>('in-quality'),
    camera: $<HTMLSelectElement>('in-camera'),
    music: $<HTMLInputElement>('in-music'),
    sound: $<HTMLInputElement>('in-sound'),
    fillAi: $<HTMLInputElement>('in-fillai'),
    lobbySeed: $<HTMLInputElement>('in-lobby-seed'),
    solo: $<HTMLButtonElement>('btn-solo'),
    host: $<HTMLButtonElement>('btn-host'),
    join: $<HTMLButtonElement>('btn-join'),
    dice: $<HTMLButtonElement>('btn-dice'),
    lobbyDice: $<HTMLButtonElement>('btn-lobby-dice'),
    start: $<HTMLButtonElement>('btn-start'),
    leave: $<HTMLButtonElement>('btn-leave'),
    copy: $<HTMLButtonElement>('btn-copy'),
    again: $<HTMLButtonElement>('btn-again'),
    menu: $<HTMLButtonElement>('btn-menu'),
    resume: $<HTMLButtonElement>('btn-resume'),
    course: $<HTMLButtonElement>('btn-course'),
    restart: $<HTMLButtonElement>('btn-restart'),
    quit: $<HTMLButtonElement>('btn-quit'),
    modeRace: $<HTMLInputElement>('in-mode-race'),
    modeH2h: $<HTMLInputElement>('in-mode-h2h'),
    tips: $<HTMLInputElement>('in-tips'),
    ghosts: $<HTMLInputElement>('in-ghosts'),
    lobbyMode: $<HTMLSelectElement>('in-lobby-mode'),
    cond: $<HTMLSelectElement>('in-cond'),
    lobbyCond: $<HTMLSelectElement>('in-lobby-cond'),
    realism: $<HTMLInputElement>('in-realism'),
    ctlReset: $<HTMLButtonElement>('btn-ctl-reset'),
    ctlTabs: $('ctl-tabs'),
    helpClose: $<HTMLButtonElement>('btn-help-close'),
  };
  private hud = $('hud');
  private touch = $('touch');
  private trickEl = $('hud-trick');
  private toastEl = $('hud-toast');
  private warnEl = $('hud-warn');
  private countEl = $('hud-count');
  private progressEl = $('hud-progress');
  private tagsEl = $('tags');
  private trickTimer = 0;
  private toastTimer = 0;
  private dots = new Map<string, HTMLElement>();
  private tags = new Map<string, HTMLElement>();
  private lastCount = '';
  private splitEl = $('hud-split');
  private trapEl = $('hud-trap');
  private commEl = $('hud-comm');
  private promptEl = $('hud-prompt');
  private splitTimer = 0;
  private trapTimer = 0;
  private commTimer = 0;
  private promptTimer = 0;
  private sectionEl = $('hud-section');
  private sectionTimer = 0;

  show(name: ScreenName) {
    for (const id of ['loading', 'menu', 'lobby', 'results', 'pause', 'help', 'weekend']) $(id).classList.toggle('show', id === name);
  }

  /** Game mode: hides the controls of the other mode and names the solo button. */
  setMode(mode: 'race' | 'h2h') {
    document.body.classList.toggle('mode-race', mode === 'race');
    document.body.classList.toggle('mode-h2h', mode === 'h2h');
    this.el.solo.textContent = mode === 'race' ? 'Start run' : 'Race solo vs 3 riders';
    this.el.host.textContent = mode === 'race' ? 'Host race' : 'Host head-to-head';
    $('res-col4').textContent = mode === 'race' ? 'Gap' : 'Tricks';
  }

  /** The assisted-run mark in the HUD. */
  setAssisted(on: boolean) {
    $('hud-assist').classList.toggle('hidden', !on);
  }

  /** A short red flash at the screen edges: the front is about to wash out. */
  washFlash() {
    const e = $('hud-wash');
    e.classList.add('on');
    window.setTimeout(() => e.classList.remove('on'), 320);
  }

  /** The download chip: the files that still download while the player rides. Null hides it. */
  downloadChip(text: string | null, fraction = 0) {
    const chip = $('dl-chip');
    chip.classList.toggle('hidden', text === null);
    if (text === null) return;
    const t = $('dl-text');
    if (t.textContent !== text) t.textContent = text;
    $('dl-fill').style.width = `${Math.round(Math.max(0, Math.min(1, fraction)) * 100)}%`;
  }

  /** One-line key reminder on the loading screen (HTML from our own strings only). */
  loadKeys(html: string) {
    $('load-keys').innerHTML = html;
  }

  /** One-line key reminder in the start hut; empty hides it. */
  hudKeys(html: string) {
    const e = $('hud-keys');
    if (e.innerHTML !== html) e.innerHTML = html;
  }

  /** Split delta bubble: green ahead, red behind. */
  splitBubble(label: string, chips: SplitChip[], time = 3.5) {
    const e = this.splitEl;
    e.innerHTML = '';
    const l = document.createElement('div');
    l.className = 'lbl';
    l.textContent = label;
    const row = document.createElement('div');
    row.className = 'row';
    for (const c of chips) {
      const d = document.createElement('div');
      d.className = `chip ${c.kind}`;
      const sm = document.createElement('small');
      sm.textContent = c.sub;
      d.append(sm, document.createTextNode(c.text));
      row.appendChild(d);
    }
    e.append(l, row);
    e.classList.add('show');
    this.splitTimer = time;
  }

  speedTrap(kmh: number) {
    this.trapEl.innerHTML = `SPEED TRAP <b>${Math.round(kmh)}</b> km/h`;
    this.trapEl.classList.add('show');
    this.trapTimer = 3;
  }

  /** A commentator line. */
  comment(text: string, time = 4) {
    if (!text) return;
    this.commEl.textContent = text;
    this.commEl.classList.add('show');
    this.commTimer = time;
  }

  /** A first-run riding tip. */
  tip(text: string, time = 3.2) {
    this.promptEl.textContent = text;
    this.promptEl.classList.add('show');
    this.promptTimer = time;
  }

  /** Hot seat line at the top of the HUD (HTML from our own strings, names escaped by the caller). */
  hotLine(html: string) {
    const e = $('hud-hot');
    if (e.innerHTML !== html) e.innerHTML = html;
  }

  /** The name of the section the rider enters, shown for a moment (with its kind or the fork, e.g. "A-LINE: DROP"). */
  sectionName(name: string, sub: string, time = 2.4) {
    (this.sectionEl.firstElementChild as HTMLElement).textContent = name;
    (this.sectionEl.lastElementChild as HTMLElement).textContent = sub;
    this.sectionEl.classList.add('show');
    this.sectionTimer = time;
  }

  /** The conditions chip in the HUD (Race). */
  condChip(text: string, cond: 'dry' | 'damp' | 'wet') {
    const e = $('hud-cond');
    if (e.textContent !== text) e.textContent = text;
    e.classList.toggle('damp', cond === 'damp');
    e.classList.toggle('wet', cond === 'wet');
  }

  /** Realism indicators: the flat tyre and the arm pump meter (0..1). Hidden when realism is off. */
  mechHud(on: boolean, flat: string, pump: number) {
    $('hud-mech').classList.toggle('hidden', !on);
    if (!on) return;
    const f = $('hud-flat');
    f.classList.toggle('hidden', !flat);
    if (flat && f.textContent !== flat) f.textContent = flat;
    const bar = $('hud-pump-bar');
    bar.style.width = `${Math.round(pump * 100)}%`;
    $('hud-pump').classList.toggle('bad', pump > 0.6);
  }

  /** The splits and standings panel (hold Tab); null hides it. */
  splitsPanel(html: string | null) {
    const e = $('hud-splits');
    if (html === null) {
      e.classList.remove('show');
      return;
    }
    if (e.innerHTML !== html) e.innerHTML = html;
    e.classList.add('show');
  }

  /** Fill a controls table. */
  controls(tableId: string, rows: ControlRow[]) {
    const t = $(tableId);
    t.innerHTML = '';
    for (const r of rows) {
      const tr = document.createElement('tr');
      const a = document.createElement('td');
      a.textContent = r.label;
      tr.appendChild(a);
      const m = document.createElement('td');
      m.className = 'mode';
      m.textContent = r.mode ?? '';
      tr.appendChild(m);
      for (const c of r.cells) {
        const td = document.createElement('td');
        if (c.onClick) {
          const b = document.createElement('button');
          b.className = 'bind' + (c.wait ? ' wait' : '');
          b.textContent = c.text;
          b.addEventListener('click', c.onClick);
          td.appendChild(b);
        } else {
          td.className = 'fixed';
          td.textContent = c.text;
        }
        tr.appendChild(td);
      }
      t.appendChild(tr);
    }
  }

  setText(id: string, text: string) {
    $(id).textContent = text;
  }

  setLoading(text: string) {
    $('loading-text').textContent = text;
  }

  /**
   * Load progress: bar, "3 / 12 files · 45%", current item. When files come over the network it shows
   * "12.4 / 38.0 MB downloaded" (the update size); when everything is stored it shows only the file count.
   */
  loadProgress(p: { done: number; total: number; fraction: number; current: string; bytes: number; downloadTotal?: number }) {
    $('load-fill').style.width = `${Math.round(p.fraction * 100)}%`;
    const net = p.downloadTotal ? ` · ${formatSize(Math.min(p.bytes, p.downloadTotal))} / ${formatSize(p.downloadTotal)} downloaded` : p.bytes > 0 ? ` · ${formatSize(p.bytes)}` : '';
    const cur = p.current ? ` · ${p.current}` : '';
    $('load-detail').textContent = `${p.done} / ${p.total} files · ${Math.round(p.fraction * 100)}%${net}${cur}`;
  }

  /** Show failed files with Retry and Continue. Resolves true for retry. */
  loadFailed(labels: string[]): Promise<boolean> {
    const box = $('load-failed');
    $('load-failed-list').textContent = `Could not load: ${labels.join(', ')}`;
    box.classList.remove('hidden');
    return new Promise((resolve) => {
      const retry = $('btn-load-retry');
      const skip = $('btn-load-skip');
      const done = (v: boolean) => {
        retry.onclick = skip.onclick = null;
        box.classList.add('hidden');
        resolve(v);
      };
      retry.onclick = () => done(true);
      skip.onclick = () => done(false);
    });
  }

  showHud(on: boolean, touch: boolean) {
    this.hud.classList.toggle('hidden', !on);
    this.touch.classList.toggle('hidden', !(on && touch));
  }

  get touchRoot() {
    return this.touch;
  }

  /** A notice under the controls note with buttons (a key conflict). An empty text hides it. */
  ctlNotice(text: string, buttons: { text: string; onClick: () => void }[] = []) {
    const e = $('ctl-notice');
    e.innerHTML = '';
    e.classList.toggle('hidden', !text);
    if (!text) return;
    const p = document.createElement('span');
    p.textContent = text + ' ';
    e.appendChild(p);
    for (const b of buttons) {
      const el = document.createElement('button');
      el.className = 'small';
      el.textContent = b.text;
      el.addEventListener('click', b.onClick);
      e.appendChild(el);
    }
  }

  error(msg: string) {
    const e = $('error');
    e.textContent = msg;
    e.classList.remove('hidden');
    clearTimeout((e as unknown as { _t?: number })._t);
    (e as unknown as { _t?: number })._t = window.setTimeout(() => e.classList.add('hidden'), 5000);
  }

  // ------------------------------------------------------------------ lobby

  lobby(code: string, players: PlayerInfo[], selfId: string, isHost: boolean, seedText: string, fillAi: boolean, broker = '') {
    const l = $('lobby');
    $('lobby-broker').textContent = broker ? `Broker: ${broker}` : '';
    l.classList.toggle('host', isHost);
    l.classList.toggle('client', !isHost);
    $('room-code').textContent = code;
    const ul = $('lobby-players');
    ul.innerHTML = '';
    for (const p of [...players].sort((a, b) => a.slot - b.slot)) {
      const li = document.createElement('li');
      const dot = document.createElement('span');
      dot.className = 'dot';
      dot.style.background = TEAM_CSS[p.slot % TEAM_CSS.length];
      const name = document.createElement('span');
      name.textContent = p.name;
      const who = document.createElement('span');
      who.className = 'who';
      who.textContent = [p.slot === 0 ? 'host' : '', p.id === selfId ? 'you' : ''].filter(Boolean).join(' · ');
      li.append(dot, name, who);
      ul.appendChild(li);
    }
    const free = 4 - players.length;
    $('lobby-wait').textContent = isHost ? '' : `Waiting for the host to start… (${players.length}/4)`;
    if (isHost && document.activeElement !== this.el.lobbySeed) this.el.lobbySeed.value = seedText;
    this.el.fillAi.checked = fillAi;
    this.el.start.textContent = free > 0 && fillAi ? `Start race (+${free} AI)` : 'Start race';
  }

  // ------------------------------------------------------------------ HUD

  hudUpdate(d: { pos: number; of: number; time: number; speed: number; boost: number; score: number; cp: number; cps: number; boosting: boolean; cpText?: string; scoreText?: string }) {
    $('hud-pos').textContent = String(d.pos);
    $('hud-of').textContent = `/${d.of}`;
    $('hud-time').textContent = formatTime(d.time);
    $('hud-speed').textContent = String(Math.round(d.speed * 3.6));
    $('hud-score').textContent = d.scoreText ?? `${d.score} pts`;
    $('hud-cp').textContent = d.cpText ?? `CP ${d.cp}/${d.cps}`;
    const b = $('hud-boost');
    b.style.width = `${Math.round(d.boost * 100)}%`;
    b.style.filter = d.boosting ? 'brightness(1.5)' : '';
  }

  /** Race HUD: the delta of the last split (empty text clears it). */
  hudDelta(text: string, sub = '', kind: 'green' | 'red' | 'neutral' = 'neutral') {
    const e = $('hud-delta');
    e.className = `delta race-only ${kind}`;
    e.textContent = '';
    if (!text) return;
    const s = document.createElement('small');
    s.textContent = sub;
    e.append(s, document.createTextNode(text));
  }

  progress(dots: ProgressDot[], checkpoints: number[]) {
    if (!this.progressEl.querySelector('.cpm')) {
      for (const c of checkpoints) {
        const m = document.createElement('div');
        m.className = 'cpm';
        m.style.left = `${c * 100}%`;
        this.progressEl.appendChild(m);
      }
    }
    const seen = new Set<string>();
    for (const d of dots) {
      seen.add(d.id);
      let el = this.dots.get(d.id);
      if (!el) {
        el = document.createElement('div');
        el.className = 'dot' + (d.me ? ' me' : '');
        el.style.background = TEAM_CSS[d.slot % TEAM_CSS.length];
        this.progressEl.appendChild(el);
        this.dots.set(d.id, el);
      }
      el.style.left = `${Math.max(0, Math.min(1, d.frac)) * 100}%`;
    }
    for (const [id, el] of this.dots) if (!seen.has(id)) {
      el.remove();
      this.dots.delete(id);
    }
  }

  resetHud() {
    this.hudDelta('');
    this.progressEl.innerHTML = '';
    this.dots.clear();
    for (const t of this.tags.values()) t.remove();
    this.tags.clear();
    this.trickEl.innerHTML = '';
    this.warnEl.textContent = '';
    this.countEl.textContent = '';
    $('hud-net').textContent = '';
    for (const e of [this.splitEl, this.trapEl, this.commEl, this.promptEl]) e.classList.remove('show');
    this.splitTimer = this.trapTimer = this.commTimer = this.promptTimer = 0;
    $('hud-keys').innerHTML = '';
    $('hud-hot').innerHTML = '';
    $('hud-splits').classList.remove('show');
  }

  trick(name: string, score: number | null, fail = false) {
    this.trickEl.classList.toggle('fail', fail);
    this.trickEl.innerHTML = '';
    const n = document.createElement('div');
    n.textContent = name;
    this.trickEl.appendChild(n);
    if (score !== null) {
      const p = document.createElement('span');
      p.className = 'pts';
      p.textContent = `+${score}`;
      this.trickEl.appendChild(p);
    }
    this.trickEl.style.opacity = '1';
    this.trickTimer = score !== null || fail ? 1.6 : 0.25;
  }

  toast(text: string, time = 1.6) {
    this.toastEl.textContent = text;
    this.toastEl.classList.add('show');
    this.toastTimer = time;
  }

  warn(text: string) {
    if (this.warnEl.textContent !== text) this.warnEl.textContent = text;
  }

  countdown(text: string) {
    if (text === this.lastCount) return;
    this.lastCount = text;
    this.countEl.textContent = text;
    this.countEl.classList.toggle('go', text === 'GO!');
    this.countEl.classList.remove('pop');
    void this.countEl.offsetWidth;
    if (text) this.countEl.classList.add('pop');
  }

  net(text: string) {
    $('hud-net').textContent = text;
  }

  tick(dt: number) {
    if (this.trickTimer > 0) {
      this.trickTimer -= dt;
      if (this.trickTimer <= 0) this.trickEl.style.opacity = '0';
    }
    if (this.toastTimer > 0) {
      this.toastTimer -= dt;
      if (this.toastTimer <= 0) this.toastEl.classList.remove('show');
    }
    const fade = (t: number, el: HTMLElement) => {
      if (t > 0 && t - dt <= 0) el.classList.remove('show');
      return t > 0 ? t - dt : 0;
    };
    this.splitTimer = fade(this.splitTimer, this.splitEl);
    this.trapTimer = fade(this.trapTimer, this.trapEl);
    this.commTimer = fade(this.commTimer, this.commEl);
    this.promptTimer = fade(this.promptTimer, this.promptEl);
    this.sectionTimer = fade(this.sectionTimer, this.sectionEl);
  }

  /** Name tags over other riders. Pass screen coords or null to hide. */
  tag(id: string, name: string, slot: number, x: number | null, y: number) {
    let el = this.tags.get(id);
    if (!el) {
      el = document.createElement('div');
      el.className = 'tagname';
      el.textContent = name;
      el.style.color = TEAM_CSS[slot % TEAM_CSS.length];
      this.tagsEl.appendChild(el);
      this.tags.set(id, el);
    }
    if (x === null) el.style.display = 'none';
    else {
      el.style.display = '';
      el.style.left = `${x}px`;
      el.style.top = `${y}px`;
    }
  }

  removeTag(id: string) {
    this.tags.get(id)?.remove();
    this.tags.delete(id);
    this.dots.get(id)?.remove();
    this.dots.delete(id);
  }

  // ------------------------------------------------------------------ results

  results(rows: ResultRow[], selfId: string, final: boolean, canRestart: boolean, race?: { hot: string; pb: string; challenge?: string; assisted?: boolean; daily?: string; canShare?: boolean }) {
    $('res-title').textContent = final ? 'RESULTS' : 'RESULTS (riders still on course)';
    const body = $('res-body');
    body.innerHTML = '';
    $('res-hot').innerHTML = race?.hot ?? '';
    $('res-pb').textContent = [race?.pb, race?.challenge].filter(Boolean).join(' ');
    const dl = $('res-daily');
    dl.innerHTML = race?.daily ?? '';
    dl.classList.toggle('hidden', !race?.daily);
    $('res-assist').classList.toggle('hidden', !race?.assisted);
    $('res-share').classList.toggle('hidden', !race?.canShare);
    const best = rows.find((r) => r.time !== null)?.time ?? null;
    rows.forEach((r, i) => {
      const tr = document.createElement('tr');
      if (r.id === selfId) tr.className = 'me';
      const gap = r.time === null || best === null ? '' : r.time === best ? '' : `+${(r.time - best).toFixed(2)}`;
      const cells = [
        r.time === null ? '–' : String(i + 1),
        r.name + (r.ai ? ' (AI)' : ''),
        r.time === null ? (final ? 'DNF' : 'riding…') : formatTime(r.time),
        race ? gap : String(r.score),
      ];
      cells.forEach((c, k) => {
        const td = document.createElement('td');
        td.textContent = c;
        if (k === 1) {
          td.style.color = TEAM_CSS[r.slot % TEAM_CSS.length];
          if (r.as) td.insertAdjacentHTML('beforeend', ASSIST_MARK);
        }
        tr.appendChild(td);
      });
      body.appendChild(tr);
    });
    // A share note (see DailyHub.note) stays for a few seconds.
    const wait = $('res-wait');
    if (Number(wait.dataset.until ?? 0) <= Date.now()) wait.textContent = canRestart ? '' : final ? 'Waiting for the host…' : '';
    this.el.again.style.display = canRestart ? '' : 'none';
  }
}
