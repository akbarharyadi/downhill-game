import { Euler, Vector3, type PerspectiveCamera } from 'three/webgpu';

/**
 * A free camera for replays and photo mode. Mouse: drag to look, wheel to move forward and back, right-drag (or Shift +
 * drag) to slide sideways and up. Keyboard: W A S D to fly, Q and E down and up, Shift faster. Touch: one finger looks,
 * two fingers slide and pinch to move forward and back. It never goes below the ground (`ground(x, z)`).
 */
export class FreeCamera {
  readonly pos = new Vector3();
  yaw = 0;
  pitch = -0.15;
  private keys = new Set<string>();
  private drag: { x: number; y: number; slide: boolean } | null = null;
  private touches = new Map<number, { x: number; y: number }>();
  private pinch = 0;
  private wheel = 0;
  private slide = { x: 0, y: 0 };
  private look = { x: 0, y: 0 };
  private off: (() => void)[] = [];
  enabled = false;

  constructor(
    el: HTMLElement,
    private ground: (x: number, z: number) => number,
  ) {
    const on = <K extends keyof HTMLElementEventMap>(t: HTMLElement | Window, type: K, fn: (e: HTMLElementEventMap[K]) => void, opts?: AddEventListenerOptions) => {
      t.addEventListener(type, fn as EventListener, opts);
      this.off.push(() => t.removeEventListener(type, fn as EventListener));
    };
    on(el, 'pointerdown', (e) => {
      if (!this.enabled || e.pointerType === 'touch') return;
      this.drag = { x: e.clientX, y: e.clientY, slide: e.button === 2 || e.shiftKey };
      el.setPointerCapture?.(e.pointerId);
    });
    on(el, 'pointermove', (e) => {
      if (!this.drag || e.pointerType === 'touch') return;
      const dx = e.clientX - this.drag.x;
      const dy = e.clientY - this.drag.y;
      this.drag.x = e.clientX;
      this.drag.y = e.clientY;
      if (this.drag.slide) {
        this.slide.x -= dx * 0.01;
        this.slide.y += dy * 0.01;
      } else {
        this.look.x += dx;
        this.look.y += dy;
      }
    });
    on(el, 'pointerup', () => (this.drag = null));
    on(el, 'contextmenu', (e) => {
      if (this.enabled) e.preventDefault();
    });
    on(el, 'wheel', (e) => {
      if (!this.enabled) return;
      this.wheel -= Math.sign(e.deltaY) * 0.8;
      e.preventDefault();
    }, { passive: false });
    on(el, 'touchstart', (e) => {
      if (!this.enabled) return;
      for (const t of Array.from(e.changedTouches)) this.touches.set(t.identifier, { x: t.clientX, y: t.clientY });
      this.pinch = this.spread();
    }, { passive: true });
    on(el, 'touchmove', (e) => {
      if (!this.enabled) return;
      const ts = Array.from(e.touches);
      if (ts.length === 1) {
        const t = ts[0];
        const p = this.touches.get(t.identifier);
        if (p) {
          this.look.x += (t.clientX - p.x) * 1.2;
          this.look.y += (t.clientY - p.y) * 1.2;
        }
      } else if (ts.length >= 2) {
        let mx = 0;
        let my = 0;
        for (const t of ts.slice(0, 2)) {
          const p = this.touches.get(t.identifier);
          if (p) {
            mx += (t.clientX - p.x) / 2;
            my += (t.clientY - p.y) / 2;
          }
        }
        this.slide.x -= mx * 0.012;
        this.slide.y += my * 0.012;
        for (const t of ts) this.touches.set(t.identifier, { x: t.clientX, y: t.clientY });
        const sp = this.spread();
        this.wheel += (sp - this.pinch) * 0.02;
        this.pinch = sp;
      }
      for (const t of ts) this.touches.set(t.identifier, { x: t.clientX, y: t.clientY });
      e.preventDefault();
    }, { passive: false });
    on(el, 'touchend', (e) => {
      for (const t of Array.from(e.changedTouches)) this.touches.delete(t.identifier);
      this.pinch = this.spread();
    }, { passive: true });
    on(window as unknown as HTMLElement, 'keydown', (e) => {
      if (this.enabled) this.keys.add(e.code);
    });
    on(window as unknown as HTMLElement, 'keyup', (e) => this.keys.delete(e.code));
  }

  private spread(): number {
    const t = [...this.touches.values()];
    return t.length >= 2 ? Math.hypot(t[0].x - t[1].x, t[0].y - t[1].y) : 0;
  }

  /** Start from a camera (its position and the direction it looks). */
  from(cam: PerspectiveCamera) {
    this.pos.copy(cam.position);
    const d = new Vector3(0, 0, -1).applyQuaternion(cam.quaternion);
    this.yaw = Math.atan2(-d.x, -d.z);
    this.pitch = Math.asin(Math.max(-1, Math.min(1, d.y)));
    this.keys.clear();
  }

  /** Move back along the view and up (metres). */
  back(d: number, up: number) {
    this.pos.x += Math.sin(this.yaw) * d;
    this.pos.z += Math.cos(this.yaw) * d;
    this.pos.y += up;
  }

  update(cam: PerspectiveCamera, dt: number) {
    const fast = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight') ? 4 : 1;
    const v = 5 * fast * dt;
    this.yaw -= this.look.x * 0.004;
    this.pitch = Math.max(-1.45, Math.min(1.45, this.pitch - this.look.y * 0.004));
    this.look.x = this.look.y = 0;
    const fwd = new Vector3(-Math.sin(this.yaw) * Math.cos(this.pitch), Math.sin(this.pitch), -Math.cos(this.yaw) * Math.cos(this.pitch));
    const right = new Vector3(Math.cos(this.yaw), 0, -Math.sin(this.yaw));
    const k = this.keys;
    const f = (k.has('KeyW') || k.has('ArrowUp') ? 1 : 0) - (k.has('KeyS') || k.has('ArrowDown') ? 1 : 0);
    const r = (k.has('KeyD') || k.has('ArrowRight') ? 1 : 0) - (k.has('KeyA') || k.has('ArrowLeft') ? 1 : 0);
    const u = (k.has('KeyE') ? 1 : 0) - (k.has('KeyQ') ? 1 : 0);
    this.pos.addScaledVector(fwd, f * v + this.wheel);
    this.pos.addScaledVector(right, r * v + this.slide.x);
    this.pos.y += u * v + this.slide.y;
    this.wheel = 0;
    this.slide.x = this.slide.y = 0;
    const g = this.ground(this.pos.x, this.pos.z);
    if (Number.isFinite(g) && this.pos.y < g + 0.25) this.pos.y = g + 0.25;
    cam.position.copy(this.pos);
    cam.quaternion.setFromEuler(new Euler(this.pitch, this.yaw, 0, 'YXZ'));
  }

  dispose() {
    for (const f of this.off) f();
    this.off = [];
  }
}
