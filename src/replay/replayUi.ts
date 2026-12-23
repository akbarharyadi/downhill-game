import './replay.css';
import type { ReplayCamera, ReplayMode } from './replay';

const CAMS: [ReplayCamera, string, string][] = [
  ['tv', 'TV', '1'],
  ['chase', 'Chase', '2'],
  ['helmet', 'Helmet', '3'],
  ['chest', 'Chest', '4'],
  ['free', 'Free', '5'],
];
const SPEEDS = [0.25, 0.5, 1, 2];

function fmt(t: number) {
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `${m}:${s.toFixed(1).padStart(4, '0')}`;
}

/**
 * The replay bar (play, time, scrub, speed, cameras, photo, exit) and the photo panel (field of view, focus, aperture,
 * exposure, hide the interface, save). Keys: Space play/pause, Left/Right 5 s back/ahead, 1 to 5 cameras, P photo mode,
 * H hide the interface (photo mode), Esc back (photo mode, then the replay).
 */
export class ReplayUi {
  fov = 50;
  autoFocus = true;
  private root: HTMLDivElement;
  private q = <T extends HTMLElement>(sel: string) => this.root.querySelector(sel) as T;
  private scrubbing = false;
  private off: (() => void)[] = [];

  constructor(
    private rm: ReplayMode,
    rider: string,
    seed: string,
  ) {
    const root = document.createElement('div');
    root.id = 'replay-ui';
    const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
    root.innerHTML = `
      <div class="rp-top"><span class="rp-tag">REPLAY</span><span class="rp-name">${esc(rider)}</span><span class="rp-seed">${esc(seed)}</span></div>
      <div class="rp-bar">
        <button class="rp-play" title="Play or pause (Space)">❚❚</button>
        <span class="rp-time">0:00.0</span>
        <input class="rp-scrub" type="range" min="0" max="1000" value="0" aria-label="Replay position">
        <span class="rp-dur">${fmt(rm.duration)}</span>
        <div class="rp-group rp-speeds">${SPEEDS.map((k) => `<button data-speed="${k}">${k === 0.25 ? '¼' : k === 0.5 ? '½' : k}×</button>`).join('')}</div>
        <div class="rp-group rp-cams">${CAMS.map(([c, l, k]) => `<button data-cam="${c}" title="${l} camera (${k})">${l}</button>`).join('')}</div>
        <button class="rp-photo" title="Photo mode (P)">Photo</button>
        <button class="rp-exit" title="Back to the results (Esc)">Exit</button>
      </div>
      <div class="rp-panel hidden">
        <div class="rp-ph">PHOTO MODE</div>
        <label>Field of view <input data-k="fov" type="range" min="10" max="100" value="50"><span data-v="fov"></span></label>
        <label><input data-k="dof" type="checkbox"> Depth of field</label>
        <label><input data-k="af" type="checkbox" checked> Focus on the rider</label>
        <label>Focus distance <input data-k="focus" type="range" min="5" max="600" value="80"><span data-v="focus"></span></label>
        <label>Aperture <input data-k="ap" type="range" min="0" max="60" value="15"><span data-v="ap"></span></label>
        <label>Exposure <input data-k="ev" type="range" min="-20" max="20" value="0"><span data-v="ev"></span></label>
        <div class="rp-row"><button class="rp-hide" title="Hide the interface (H)">Hide UI</button><button class="rp-save primary">Save PNG</button></div>
        <div class="rp-note">Drag to look, wheel or pinch to move, W A S D Q E to fly (Shift: faster).</div>
        <button class="rp-back">Back to the replay</button>
      </div>
      <div class="rp-hint hidden">Press H or tap to show the interface</div>`;
    document.getElementById('app')?.appendChild(root) ?? document.body.appendChild(root);
    this.root = root;
    document.body.classList.add('replay-on');
    const on = <K extends keyof HTMLElementEventMap>(el: Element | Window, type: K, fn: (e: HTMLElementEventMap[K]) => void) => {
      el.addEventListener(type, fn as EventListener);
      this.off.push(() => el.removeEventListener(type, fn as EventListener));
    };
    on(this.q('.rp-play'), 'click', () => {
      if (rm.t >= rm.duration - 0.05) rm.seek(0);
      rm.togglePause();
    });
    const scrub = this.q<HTMLInputElement>('.rp-scrub');
    on(scrub, 'input', () => {
      this.scrubbing = true;
      rm.seek((Number(scrub.value) / 1000) * rm.duration);
    });
    on(scrub, 'change', () => (this.scrubbing = false));
    for (const b of Array.from(root.querySelectorAll<HTMLButtonElement>('[data-speed]'))) on(b, 'click', () => rm.setSpeed(Number(b.dataset.speed)));
    for (const b of Array.from(root.querySelectorAll<HTMLButtonElement>('[data-cam]'))) on(b, 'click', () => rm.setCamera(b.dataset.cam as ReplayCamera));
    on(this.q('.rp-photo'), 'click', () => rm.setPhoto(true));
    on(this.q('.rp-back'), 'click', () => rm.setPhoto(false));
    on(this.q('.rp-exit'), 'click', () => rm.exit());
    on(this.q('.rp-hide'), 'click', () => this.setHidden(true));
    on(this.q('.rp-hint'), 'click', () => this.setHidden(false));
    on(this.q('.rp-save'), 'click', async () => {
      const b = this.q<HTMLButtonElement>('.rp-save');
      // The interface is not in the picture: the canvas alone is saved.
      b.disabled = true;
      const ok = await rm.savePhoto();
      b.textContent = ok ? 'Saved' : 'Could not save';
      setTimeout(() => {
        b.textContent = 'Save PNG';
        b.disabled = false;
      }, 1400);
    });
    const r = rm.host.renderer;
    const input = (k: string) => root.querySelector<HTMLInputElement>(`[data-k="${k}"]`)!;
    const show = (k: string, text: string) => (root.querySelector(`[data-v="${k}"]`)!.textContent = text);
    const apply = () => {
      this.fov = Number(input('fov').value);
      show('fov', `${this.fov}°`);
      r.setPhotoDof(input('dof').checked);
      this.autoFocus = input('af').checked;
      if (!this.autoFocus) r.dofFocus.value = Number(input('focus').value) / 10;
      show('focus', this.autoFocus ? 'rider' : `${(Number(input('focus').value) / 10).toFixed(1)} m`);
      const ap = Number(input('ap').value) / 10;
      r.dofBokeh.value = ap;
      r.dofRange.value = Math.max(0.6, 8 / Math.max(0.3, ap));
      show('ap', ap.toFixed(1));
      const ev = Number(input('ev').value) / 10;
      r.photoExposure.value = Math.pow(2, ev);
      show('ev', `${ev > 0 ? '+' : ''}${ev.toFixed(1)} EV`);
    };
    for (const k of ['fov', 'dof', 'af', 'focus', 'ap', 'ev']) on(input(k), 'input', apply);
    this.applyPhoto = apply;
    on(window, 'keydown', (e) => {
      const k = e.code;
      if (k === 'Space') rm.togglePause();
      else if (k === 'ArrowLeft' && rm.camera !== 'free') rm.seek(rm.t - 5);
      else if (k === 'ArrowRight' && rm.camera !== 'free') rm.seek(rm.t + 5);
      else if (/^Digit[1-5]$/.test(k) && !rm.photo) rm.setCamera(CAMS[Number(k.slice(5)) - 1][0]);
      else if (k === 'KeyP') rm.setPhoto(!rm.photo);
      else if (k === 'KeyH' && rm.photo) this.setHidden(!this.hidden);
      else if (k === 'Escape') {
        if (this.hidden) this.setHidden(false);
        else if (rm.photo) rm.setPhoto(false);
        else rm.exit();
      } else return;
      e.preventDefault();
      e.stopPropagation();
    });
    this.sync();
  }

  private applyPhoto: () => void = () => {};
  private hidden = false;

  /** Hide every interface element (the picture alone); a tap or H shows it again. */
  setHidden(on: boolean) {
    this.hidden = on;
    document.body.classList.toggle('replay-clean', on);
    this.q('.rp-hint').classList.toggle('hidden', !on);
  }

  sync() {
    const rm = this.rm;
    this.q('.rp-play').textContent = rm.paused ? '▶' : '❚❚';
    for (const b of Array.from(this.root.querySelectorAll<HTMLButtonElement>('[data-speed]'))) b.classList.toggle('on', Number(b.dataset.speed) === rm.speed);
    for (const b of Array.from(this.root.querySelectorAll<HTMLButtonElement>('[data-cam]'))) b.classList.toggle('on', b.dataset.cam === rm.camera);
    this.q('.rp-panel').classList.toggle('hidden', !rm.photo);
    this.root.classList.toggle('photo', rm.photo);
    if (rm.photo) this.applyPhoto();
    else if (this.hidden) this.setHidden(false);
  }

  tick() {
    const rm = this.rm;
    this.q('.rp-time').textContent = fmt(rm.t);
    if (!this.scrubbing) this.q<HTMLInputElement>('.rp-scrub').value = String(Math.round((rm.t / rm.duration) * 1000));
  }

  dispose() {
    for (const f of this.off) f();
    this.off = [];
    this.root.remove();
    document.body.classList.remove('replay-on', 'replay-clean');
  }
}
