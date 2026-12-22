import type { Renderer } from '../render/renderer';
import { DynamicResolution } from '../render/dynres';
import type { InputManager } from '../input/input';
import type { Gyro, GyroState } from '../input/gyro';
import { isMobileDevice, isPortrait } from '../util/device';
import { savedAssetSet, saveAssetSet, type AssetSet } from './loadGate';
import type { UI } from './ui';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

type FsDoc = Document & { webkitFullscreenElement?: Element | null; webkitFullscreenEnabled?: boolean; webkitExitFullscreen?: () => Promise<void> | void };
type FsEl = HTMLElement & { webkitRequestFullscreen?: () => Promise<void> | void };

/**
 * Phone support that does not belong to the game logic: tilt settings and permission, the touch layout switch,
 * fullscreen and landscape, the rotate hint, the page zoom guards, dynamic resolution and the debug overlay.
 */
export class MobileSupport {
  readonly mobile = isMobileDevice();
  private dyn: DynamicResolution | null = null;
  private quality: unknown = null;
  private lastT = 0;
  private fps = 60;
  private overlay: HTMLElement | null = null;
  private overlayAt = 0;
  private portraitDismissed = false;
  private gyroOn = false;
  private noDyn = new URLSearchParams(location.search).get('dynres') === '0';
  private meter = $('tilt-meter');
  private mark = this.meter.querySelector<HTMLElement>('.mark')!;

  constructor(
    private ui: UI,
    private input: InputManager,
    private renderer: Renderer,
    private gyro: Gyro,
  ) {
    document.body.classList.toggle('is-mobile', this.mobile);
    this.guardZoom();
    this.bindSettings();
    this.bindPermissionTap();
    this.bindFullscreen();
    this.bindRotateHint();
    this.gyro.subscribe(() => this.refresh());
    this.refresh();
    if (new URLSearchParams(location.search).get('debug') === '1') {
      this.overlay = document.createElement('div');
      this.overlay.id = 'dbg-overlay';
      document.body.appendChild(this.overlay);
      // For the browser checks (tools/mobile-check.mjs).
      (window as unknown as { __mobile: unknown }).__mobile = { gyro: this.gyro, input: this.input, renderer: this.renderer };
    }
    requestAnimationFrame(this.loop);
  }

  // ------------------------------------------------------------------ zoom and scroll guards

  /** No page zoom (pinch, double tap) and no pull-to-refresh, also in Safari, which ignores user-scalable=no. */
  private guardZoom() {
    for (const t of ['gesturestart', 'gesturechange', 'gestureend']) document.addEventListener(t, (e) => e.preventDefault());
    document.addEventListener('touchmove', (e) => { if (e.touches.length > 1) e.preventDefault(); }, { passive: false });
    let last = 0;
    document.addEventListener('touchend', (e) => {
      const now = performance.now();
      const t = e.target as HTMLElement | null;
      // A second tap within 350 ms would zoom. Controls keep their click.
      if (now - last < 350 && !t?.closest('button, input, select, summary, label, a, dialog')) e.preventDefault();
      last = now;
    }, { passive: false });
    document.addEventListener('contextmenu', (e) => { if (this.mobile) e.preventDefault(); });
  }

  // ------------------------------------------------------------------ settings

  private bindSettings() {
    const g = this.gyro;
    const s = g.settings;
    const mode = $<HTMLSelectElement>('in-steer-mode');
    const sens = $<HTMLInputElement>('in-sens');
    const dead = $<HTMLInputElement>('in-dead');
    const inv = $<HTMLInputElement>('in-invert');
    const tw = $<HTMLInputElement>('in-tilt-weight');
    const iw = $<HTMLInputElement>('in-invert-weight');
    const vib = $<HTMLInputElement>('in-vibrate');
    const assets = $<HTMLSelectElement>('in-assets');
    const fill = () => {
      mode.value = s.mode;
      sens.value = String(Math.round(s.sensitivity * 100));
      dead.value = String(s.deadzone);
      inv.checked = s.invert;
      tw.checked = s.weight;
      iw.checked = s.invertWeight;
      vib.checked = s.vibrate;
      assets.value = savedAssetSet() ?? 'full';
      $('out-sens').textContent = `${Math.round(s.sensitivity * 100)}%`;
      $('out-dead').textContent = `${s.deadzone}°`;
    };
    fill();
    mode.addEventListener('change', () => {
      s.mode = mode.value === 'stick' ? 'stick' : 'tilt';
      g.save();
      if (s.mode === 'tilt') this.askPermission();
    });
    sens.addEventListener('input', () => { s.sensitivity = Number(sens.value) / 100; fill(); g.save(); });
    dead.addEventListener('input', () => { s.deadzone = Number(dead.value); fill(); g.save(); });
    inv.addEventListener('change', () => { s.invert = inv.checked; g.save(); });
    tw.addEventListener('change', () => { s.weight = tw.checked; g.save(); });
    iw.addEventListener('change', () => { s.invertWeight = iw.checked; g.save(); });
    vib.addEventListener('change', () => { s.vibrate = vib.checked; g.save(); if (s.vibrate) navigator.vibrate?.(40); });
    assets.addEventListener('change', () => saveAssetSet(assets.value as AssetSet));
    const recenter = () => {
      g.calibrate();
      this.ui.toast('Centered', 0.9);
    };
    $('btn-recenter-menu').addEventListener('click', recenter);
    $('btn-recenter').addEventListener('click', recenter);
    $('btn-enable-tilt').addEventListener('click', () => this.askPermission());
  }

  /** Update the settings section and the touch layout from the sensor state. */
  private refresh() {
    const g = this.gyro;
    const box = $('phone-settings');
    const status = $('gyro-status');
    const vibrate = typeof navigator.vibrate === 'function';
    // Desktop without a sensor: no phone section at all.
    const show = g.state === 'ready' || this.mobile;
    box.classList.toggle('hidden', !show);
    box.classList.toggle('no-gyro', !g.available);
    $('row-vibrate').classList.toggle('hidden', !vibrate);
    $('btn-enable-tilt').classList.toggle('hidden', !(g.state === 'needs-permission' || g.state === 'denied'));
    const text: Record<GyroState, string> = {
      unknown: 'Looking for the tilt sensor…',
      ready: 'Tilt sensor ready',
      'needs-permission': 'Tilt needs your permission',
      denied: 'Motion access refused: using the touch stick',
      unsupported: window.isSecureContext ? 'No tilt sensor found: using the touch stick' : 'Tilt needs HTTPS (or localhost): using the touch stick',
    };
    status.textContent = text[g.state];
    this.input.vibrate = this.mobile && vibrate && g.settings.vibrate;
  }

  // ------------------------------------------------------------------ permission (iOS Safari)

  /** The first tap on a start button asks for the motion permission, where the browser needs it. */
  private bindPermissionTap() {
    const ids = new Set(['btn-solo', 'btn-host', 'btn-join', 'btn-start']);
    // In the capture phase, so the request runs inside the tap, before the game starts its own work.
    document.addEventListener('click', (e) => {
      const b = (e.target as HTMLElement | null)?.closest('button');
      if (b && ids.has(b.id) && this.gyro.settings.mode === 'tilt' && this.gyro.state === 'needs-permission') this.askPermission();
    }, true);
  }

  askPermission() {
    const g = this.gyro;
    if (g.state !== 'needs-permission' && g.state !== 'denied') return;
    void g.requestPermission().then((ok) => {
      if (ok) {
        g.calibrate();
        this.ui.toast('Tilt steering is on', 1.5);
      } else {
        this.ui.error('Tilt steering was not allowed, so the touch stick is on. To use tilt, allow motion access for this site in the browser settings and reload the page.');
      }
    });
  }

  // ------------------------------------------------------------------ fullscreen and landscape

  private isFullscreen(): boolean {
    const d = document as FsDoc;
    return !!(d.fullscreenElement ?? d.webkitFullscreenElement);
  }

  private bindFullscreen() {
    const btn = $('btn-fullscreen');
    const d = document as FsDoc;
    const root = document.documentElement as FsEl;
    const can = !!(d.fullscreenEnabled || d.webkitFullscreenEnabled) && (typeof root.requestFullscreen === 'function' || typeof root.webkitRequestFullscreen === 'function');
    const standalone = matchMedia('(display-mode: standalone)').matches || matchMedia('(display-mode: fullscreen)').matches;
    btn.classList.toggle('hidden', !(this.mobile && can && !standalone));
    const label = () => (btn.textContent = this.isFullscreen() ? 'Exit fullscreen' : 'Play fullscreen');
    btn.addEventListener('click', async () => {
      try {
        if (this.isFullscreen()) {
          await (d.exitFullscreen?.() ?? d.webkitExitFullscreen?.());
          (screen.orientation as ScreenOrientation & { unlock?: () => void }).unlock?.();
        } else {
          await (root.requestFullscreen?.({ navigationUI: 'hide' }) ?? root.webkitRequestFullscreen?.());
          await this.lockLandscape();
        }
      } catch (err) {
        console.warn('[downhill] fullscreen failed', err);
      }
      label();
    });
    const change = () => {
      label();
      if (this.isFullscreen()) void this.lockLandscape();
    };
    document.addEventListener('fullscreenchange', change);
    document.addEventListener('webkitfullscreenchange', change);
    label();
  }

  /** Lock the screen to landscape where the browser allows it (Android Chrome, in fullscreen). */
  private async lockLandscape() {
    const o = screen.orientation as ScreenOrientation & { lock?: (t: string) => Promise<void> };
    try {
      await o?.lock?.('landscape');
    } catch {
      /* iOS and desktop browsers refuse */
    }
  }

  // ------------------------------------------------------------------ rotate hint

  private bindRotateHint() {
    const hint = $('rotate-hint');
    const update = () => hint.classList.toggle('hidden', !(this.mobile && isPortrait() && !this.portraitDismissed));
    $('btn-rotate-skip').addEventListener('click', () => {
      this.portraitDismissed = true;
      update();
    });
    matchMedia('(orientation: portrait)').addEventListener('change', () => {
      if (!isPortrait()) this.portraitDismissed = false;
      update();
    });
    update();
  }

  // ------------------------------------------------------------------ per frame: dynamic resolution, meter, overlay

  private loop = (t: number) => {
    requestAnimationFrame(this.loop);
    const dt = this.lastT ? (t - this.lastT) / 1000 : 0;
    this.lastT = t;
    if (dt > 0 && dt < 0.5) this.fps += (1 / dt - this.fps) * Math.min(1, dt * 2);
    const r = this.renderer;
    if (r.quality !== this.quality) {
      this.quality = r.quality;
      this.dyn = r.quality.dynamicRes && !this.noDyn ? new DynamicResolution(r.quality.dynamicRes) : null;
    }
    if (this.dyn && document.visibilityState === 'visible') {
      const s = this.dyn.frame(dt);
      if (s !== null) r.setResolutionScale(s);
    }
    const on = this.gyro.active;
    if (on !== this.gyroOn) {
      this.gyroOn = on;
      document.body.classList.toggle('gyro-on', on);
    }
    if (on) {
      // The marker moves over half the meter width: full steering is the end.
      this.mark.style.transform = `translateX(${(this.gyro.steer * 67).toFixed(1)}px)`;
    }
    if (this.overlay && t - this.overlayAt > 250) {
      this.overlayAt = t;
      const g = this.gyro;
      const raw = g.debug;
      this.overlay.textContent =
        `${Math.round(this.fps)} fps · ${r.backend} · ${r.quality.level} · res x${r.renderScale.toFixed(2)} (${r.pixelRatio.toFixed(2)}) · ${window.innerWidth}x${window.innerHeight}\n` +
        `tilt ${g.state}${g.active ? ` roll ${raw.roll.toFixed(1)} pitch ${raw.pitch.toFixed(1)} screen ${raw.angle} steer ${g.steer.toFixed(2)} weight ${g.weight.toFixed(2)}` : ''}`;
    }
  };
}
