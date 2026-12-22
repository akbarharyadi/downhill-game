import { emptyInput, type RiderInput } from './types';
import { clamp } from '../util/math';
import { ACTIONS, loadBindings, type Action, type Bindings, type PadBinding } from './bindings';
import type { Gyro } from './gyro';

export type Device = 'keyboard' | 'gamepad' | 'touch';

/** Actions that fire once per press (edges), not while held. */
const PRESS_ACTIONS: Action[] = ['camera', 'ghost', 'pause', 'help', 'reset'];

const DEAD = 0.18;

/**
 * Merges keyboard, gamepad and touch into one RiderInput each frame, from the player's bindings.
 * Call `poll(dt)` once per frame (also while paused, for the pause and help buttons).
 */
export class InputManager {
  private down = new Set<string>();
  private pressedKeys = new Set<string>();
  private touch = new Set<string>();
  /** Touch virtual stick: x (steer) and y (down is positive). */
  private stick = { x: 0, y: 0, id: -1, ox: 0, oy: 0 };
  private touchPressed = new Set<Action>();
  private out = emptyInput();
  private padIndex: number | null = null;
  private padWas = new Map<string, boolean>();
  private brakeHeld = 0;
  private held = new Set<Action>();
  private edges = new Set<Action>();
  private lastHeld = new Set<Action>();
  bindings: Bindings = loadBindings();
  /** The input the player used last (for the controls table and the prompts). */
  lastDevice: Device = 'keyboard';
  /** False: the rider input is all zero (pause). Edges still work. */
  enabled = true;
  /** True during a race: Tab and the bound keys do not move the page focus or scroll it. */
  gameActive = false;
  /** While rebinding a key in Settings, the game does not see key presses. */
  capture: ((code: string) => void) | null = null;
  /** Called when the last device changes. */
  onDevice: ((d: Device) => void) | null = null;
  /** Tilt steering of a phone (set by the phone support); null elsewhere. */
  gyro: Gyro | null = null;
  /** Phone vibration on landings and crashes (set by the phone support). */
  vibrate = false;

  constructor() {
    window.addEventListener('keydown', (e) => {
      if (this.capture) {
        e.preventDefault();
        const cb = this.capture;
        this.capture = null;
        cb(e.code);
        return;
      }
      if (isTyping(e)) return;
      // Never take browser keys (Ctrl/Alt/Meta combinations, F-keys).
      if (e.ctrlKey || e.altKey || e.metaKey) return;
      const bound = this.isBound(e.code);
      // Space and the arrows never scroll the page; Tab moves no focus while racing.
      if (bound && (this.gameActive || e.code === 'Space' || e.code.startsWith('Arrow'))) e.preventDefault();
      if (e.code === 'Tab' && this.gameActive) e.preventDefault();
      if (!this.down.has(e.code)) this.pressedKeys.add(e.code);
      this.down.add(e.code);
      this.setDevice('keyboard');
    });
    window.addEventListener('keyup', (e) => this.down.delete(e.code));
    window.addEventListener('blur', () => this.down.clear());
    window.addEventListener('gamepadconnected', (e) => {
      this.padIndex = (e as GamepadEvent).gamepad.index;
    });
    window.addEventListener('gamepaddisconnected', () => {
      this.padIndex = null;
    });
  }

  private setDevice(d: Device) {
    if (this.lastDevice === d) return;
    this.lastDevice = d;
    this.onDevice?.(d);
  }

  private isBound(code: string): boolean {
    for (const a of ACTIONS) if (this.bindings.keys[a.id].includes(code)) return true;
    return false;
  }

  private key(a: Action): boolean {
    return this.bindings.keys[a].some((c) => this.down.has(c));
  }

  private keyPressed(a: Action): boolean {
    return this.bindings.keys[a].some((c) => this.pressedKeys.has(c));
  }

  /** 0..1 value of a gamepad binding. */
  private padValue(pad: Gamepad, p: PadBinding): number {
    if ('b' in p) {
      const btn = pad.buttons[p.b];
      return btn ? Math.max(btn.value, btn.pressed ? 1 : 0) : 0;
    }
    const v = (pad.axes[p.axis] ?? 0) * p.dir;
    return v > DEAD ? clamp((v - DEAD) / (1 - DEAD), 0, 1) : 0;
  }

  private padAction(pad: Gamepad | null, a: Action): number {
    if (!pad) return 0;
    let v = 0;
    for (const p of this.bindings.pad[a]) v = Math.max(v, this.padValue(pad, p));
    return v;
  }

  /** The input of the last poll. */
  get current(): RiderInput {
    return this.out;
  }

  /** True for this frame when the action was just pressed. */
  pressed(a: Action): boolean {
    return this.edges.has(a);
  }

  /** True while the action is held. */
  isHeld(a: Action): boolean {
    return this.held.has(a);
  }

  /** True for one poll when the camera button was pressed. */
  get cameraPressed() {
    return this.edges.has('camera');
  }

  /** Build the input for this frame. `dt` makes the keyboard brake harder the longer it is held. */
  poll(dt = 1 / 60): RiderInput {
    const o = this.out;
    const pad = this.pad();
    const held = this.held;
    held.clear();
    const edges = this.edges;
    edges.clear();

    // Analog values: keyboard, then the gamepad on top.
    const kv = (a: Action) => (this.key(a) ? 1 : 0);
    const pv = (a: Action) => this.padAction(pad, a);
    if (pad) {
      const used = pad.buttons.some((b) => b.pressed) || pad.axes.some((x) => Math.abs(x) > 0.5);
      if (used) this.setDevice('gamepad');
    }

    let steer = kv('steerRight') - kv('steerLeft');
    const padSteer = pv('steerRight') - pv('steerLeft');
    if (Math.abs(padSteer) > Math.abs(steer)) steer = padSteer;
    let weight = kv('weightForward') - kv('weightBack');
    const padWeight = pv('weightForward') - pv('weightBack');
    if (Math.abs(padWeight) > Math.abs(weight)) weight = padWeight;
    let pedal = Math.max(kv('pedal'), pv('pedal'));
    // Keyboard brake: a tap brakes lightly, holding it brakes harder (full after about 0.5 s).
    const kBrake = this.key('brake');
    this.brakeHeld = kBrake ? this.brakeHeld + dt : 0;
    let brake = Math.max(kBrake ? clamp(0.35 + this.brakeHeld * 1.3, 0, 1) : 0, pv('brake'));
    let jump = kv('pump') > 0 || pv('pump') > 0.5;

    // Touch.
    if (this.touch.size || this.stick.id >= 0) {
      this.setDevice('touch');
      if (Math.abs(this.stick.x) > Math.abs(steer)) steer = this.stick.x;
      if (Math.abs(this.stick.y) > 0.25 && Math.abs(-this.stick.y) > Math.abs(weight)) weight = -this.stick.y;
      if (this.touch.has('pedal')) pedal = 1;
      if (this.touch.has('brake')) brake = 1;
      jump ||= this.touch.has('pump');
    }

    // Tilt (phone): steering and weight from the tilt of the phone, on top of the stick.
    const gyro = this.gyro;
    if (gyro?.active) {
      gyro.update(dt);
      if (Math.abs(gyro.steer) > Math.abs(steer)) steer = gyro.steer;
      if (Math.abs(gyro.weight) > Math.abs(weight)) weight = gyro.weight;
    }

    // Digital actions.
    for (const a of ACTIONS) {
      const on = this.key(a.id) || pv(a.id) > 0.5 || this.touch.has(a.id);
      if (on) held.add(a.id);
      if (PRESS_ACTIONS.includes(a.id) || a.id === 'splits') {
        const was = this.lastHeld.has(a.id);
        if ((on && !was) || this.keyPressed(a.id) || this.touchPressed.has(a.id)) edges.add(a.id);
      }
    }
    this.lastHeld = new Set(held);
    this.pressedKeys.clear();
    this.touchPressed.clear();

    const sl = held.has('shoveLeft');
    const sr = held.has('shoveRight');
    o.steer = clamp(steer, -1, 1);
    o.pedal = clamp(pedal, 0, 1);
    o.brake = clamp(brake, 0, 1);
    o.weight = clamp(weight, -1, 1);
    // Flips: weight forward (or the brake) for a front flip.
    o.pitch = -o.weight;
    o.jump = jump;
    o.boost = held.has('boost');
    o.flip = held.has('flip');
    o.spin = held.has('spin');
    o.grab = held.has('grab');
    o.shove = sl || sr || this.touch.has('shove');
    o.shoveDir = sr && !sl ? 1 : sl && !sr ? -1 : 0;
    o.reset = edges.has('reset');
    if (!this.enabled) Object.assign(o, emptyInput());
    return o;
  }

  private pad(): Gamepad | null {
    if (!navigator.getGamepads) return null;
    const pads = navigator.getGamepads();
    if (this.padIndex !== null && pads[this.padIndex]) return pads[this.padIndex];
    for (const p of pads) if (p) return p;
    return null;
  }

  /** For gamepad rebinding: the first button or stick direction that is newly pressed, or null. */
  padCapture(): PadBinding | null {
    const pad = this.pad();
    if (!pad) return null;
    let found: PadBinding | null = null;
    pad.buttons.forEach((b, i) => {
      const k = `b${i}`;
      const was = this.padWas.get(k) ?? true;
      if (b.pressed && !was && !found) found = { b: i };
      this.padWas.set(k, b.pressed);
    });
    pad.axes.forEach((v, i) => {
      for (const dir of [1, -1] as const) {
        const k = `a${i}${dir}`;
        const on = v * dir > 0.6;
        const was = this.padWas.get(k) ?? true;
        if (on && !was && !found) found = { axis: i, dir };
        this.padWas.set(k, on);
      }
    });
    return found;
  }

  /** Start of a run: the tilt neutral position is the way the phone is held now. */
  runStart() {
    this.gyro?.calibrate();
  }

  /** Rumble the active gamepad where supported (and vibrate the phone). */
  rumble(strong: number, weak: number, ms: number) {
    if (this.vibrate && this.lastDevice !== 'gamepad' && typeof navigator.vibrate === 'function' && strong >= 0.35) {
      // Hard hits (a crash) get a double pulse; small ones one short pulse.
      navigator.vibrate(strong >= 0.9 && ms >= 300 ? [Math.round(ms * 0.45), 50, Math.round(ms * 0.45)] : clamp(Math.round(ms * (0.5 + strong * 0.5)), 20, 400));
    }
    const p = this.pad();
    const act = p?.vibrationActuator as GamepadHapticActuator | undefined;
    if (!act || typeof act.playEffect !== 'function') return;
    act.playEffect('dual-rumble', { duration: ms, strongMagnitude: clamp(strong, 0, 1), weakMagnitude: clamp(weak, 0, 1) }).catch(() => {});
  }

  /**
   * Hook up the touch controls: elements with data-touch="<action>" are buttons, the element with data-stick is
   * the left virtual stick, and a swipe down on data-swipe shows the splits.
   */
  bindTouch(root: HTMLElement) {
    root.querySelectorAll<HTMLElement>('[data-touch]').forEach((el) => {
      const key = el.dataset.touch!;
      const on = (e: Event) => {
        e.preventDefault();
        this.touch.add(key);
        this.touchPressed.add(key as Action);
        el.classList.add('active');
      };
      const off = (e: Event) => {
        e.preventDefault();
        this.touch.delete(key);
        el.classList.remove('active');
      };
      el.addEventListener('pointerdown', on);
      el.addEventListener('pointerup', off);
      el.addEventListener('pointercancel', off);
      el.addEventListener('pointerleave', off);
    });
    const stickEl = root.querySelector<HTMLElement>('[data-stick]');
    const knob = stickEl?.querySelector<HTMLElement>('.knob');
    if (stickEl) {
      const R = 56;
      const move = (e: PointerEvent) => {
        if (e.pointerId !== this.stick.id) return;
        const dx = clamp((e.clientX - this.stick.ox) / R, -1, 1);
        const dy = clamp((e.clientY - this.stick.oy) / R, -1, 1);
        this.stick.x = dx;
        this.stick.y = dy;
        if (knob) knob.style.transform = `translate(${dx * R}px, ${dy * R}px)`;
      };
      stickEl.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        const r = stickEl.getBoundingClientRect();
        this.stick.id = e.pointerId;
        this.stick.ox = r.left + r.width / 2;
        this.stick.oy = r.top + r.height / 2;
        stickEl.setPointerCapture?.(e.pointerId);
        move(e);
      });
      stickEl.addEventListener('pointermove', move);
      const end = (e: PointerEvent) => {
        if (e.pointerId !== this.stick.id) return;
        this.stick.id = -1;
        this.stick.x = this.stick.y = 0;
        if (knob) knob.style.transform = '';
      };
      stickEl.addEventListener('pointerup', end);
      stickEl.addEventListener('pointercancel', end);
    }
    const swipe = root.querySelector<HTMLElement>('[data-swipe]');
    if (swipe) {
      let y0 = -1;
      swipe.addEventListener('pointerdown', (e) => {
        y0 = e.clientY;
      });
      swipe.addEventListener('pointermove', (e) => {
        if (y0 >= 0 && e.clientY - y0 > 50) {
          this.touchPressed.add('splits');
          y0 = -1;
        }
      });
      swipe.addEventListener('pointerup', () => {
        y0 = -1;
      });
    }
  }
}

function isTyping(e: KeyboardEvent) {
  const t = e.target as HTMLElement | null;
  return !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT');
}

export function isTouchDevice() {
  return 'ontouchstart' in window || navigator.maxTouchPoints > 0 || matchMedia('(pointer: coarse)').matches;
}
