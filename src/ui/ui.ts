import { formatTime } from '../util/math';
import { TEAM_CSS } from '../render/riderView';
import type { PlayerInfo, ResultRow } from '../net/protocol';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

export type ScreenName = 'loading' | 'menu' | 'lobby' | 'results' | 'pause' | 'none';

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
    restart: $<HTMLButtonElement>('btn-restart'),
    quit: $<HTMLButtonElement>('btn-quit'),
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

  show(name: ScreenName) {
    for (const id of ['loading', 'menu', 'lobby', 'results', 'pause']) $(id).classList.toggle('show', id === name);
  }

  setLoading(text: string) {
    $('loading-text').textContent = text;
  }

  /** Download progress: bar, "3 / 12 files · 45% · 12.4 MB", current item. */
  loadProgress(p: { done: number; total: number; fraction: number; current: string; bytes: number }) {
    $('load-fill').style.width = `${Math.round(p.fraction * 100)}%`;
    const mb = p.bytes > 0 ? ` · ${(p.bytes / 1048576).toFixed(1)} MB` : '';
    const cur = p.current ? ` · ${p.current}` : '';
    $('load-detail').textContent = `${p.done} / ${p.total} files · ${Math.round(p.fraction * 100)}%${mb}${cur}`;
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

  hudUpdate(d: { pos: number; of: number; time: number; speed: number; boost: number; score: number; cp: number; cps: number; boosting: boolean }) {
    $('hud-pos').textContent = String(d.pos);
    $('hud-of').textContent = `/${d.of}`;
    $('hud-time').textContent = formatTime(d.time);
    $('hud-speed').textContent = String(Math.round(d.speed * 3.6));
    $('hud-score').textContent = `${d.score} pts`;
    $('hud-cp').textContent = `CP ${d.cp}/${d.cps}`;
    const b = $('hud-boost');
    b.style.width = `${Math.round(d.boost * 100)}%`;
    b.style.filter = d.boosting ? 'brightness(1.5)' : '';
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
    this.progressEl.innerHTML = '';
    this.dots.clear();
    for (const t of this.tags.values()) t.remove();
    this.tags.clear();
    this.trickEl.innerHTML = '';
    this.warnEl.textContent = '';
    this.countEl.textContent = '';
    $('hud-net').textContent = '';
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

  results(rows: ResultRow[], selfId: string, final: boolean, canRestart: boolean) {
    $('res-title').textContent = final ? 'RESULTS' : 'RESULTS (riders still on course)';
    const body = $('res-body');
    body.innerHTML = '';
    rows.forEach((r, i) => {
      const tr = document.createElement('tr');
      if (r.id === selfId) tr.className = 'me';
      const cells = [
        r.time === null ? '–' : String(i + 1),
        r.name + (r.ai ? ' (AI)' : ''),
        r.time === null ? (final ? 'DNF' : 'riding…') : formatTime(r.time),
        String(r.score),
      ];
      cells.forEach((c, k) => {
        const td = document.createElement('td');
        td.textContent = c;
        if (k === 1) td.style.color = TEAM_CSS[r.slot % TEAM_CSS.length];
        tr.appendChild(td);
      });
      body.appendChild(tr);
    });
    $('res-wait').textContent = canRestart ? '' : final ? 'Waiting for the host…' : '';
    this.el.again.style.display = canRestart ? '' : 'none';
  }
}
