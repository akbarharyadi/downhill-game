import { emptyInput, type RiderInput } from './types';
import { clamp } from '../util/math';

const KEYS = {
  left: ['ArrowLeft', 'KeyA'],
  right: ['ArrowRight', 'KeyD'],
  up: ['ArrowUp', 'KeyW'],
  down: ['ArrowDown', 'KeyS'],
  jump: ['Space'],
  boost: ['ShiftLeft', 'ShiftRight'],
  flip: ['KeyJ'],
  spin: ['KeyK'],
  grab: ['KeyL'],
  reset: ['KeyR'],
  shoveLeft: ['KeyQ'],
  shoveRight: ['KeyE'],
  camera: ['KeyC'],
};

type TouchKey = 'left' | 'right' | 'pedal' | 'brake' | 'jump' | 'boost' | 'flip' | 'spin' | 'grab' | 'shove';

/** Merges keyboard, gamepad and touch into one RiderInput each frame. */
export class InputManager {
  private down = new Set<string>();
  private touch = new Set<TouchKey>();
  private out = emptyInput();
  private resetLatch = false;
  private padIndex: number | null = null;
  /** True for one poll when the camera button (C, or R3 on a gamepad) was pressed. */
  cameraPressed = false;
  private cameraLatch = false;
  lastDevice: 'keyboard' | 'gamepad' | 'touch' = 'keyboard';
  enabled = true;

  constructor() {
    window.addEventListener('keydown', (e) => {
      if (isTyping(e)) return;
      if (Object.values(KEYS).some((k) => k.includes(e.code))) e.preventDefault();
      this.down.add(e.code);
      this.lastDevice = 'keyboard';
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

  private any(codes: string[]) {
    return codes.some((c) => this.down.has(c));
  }

  /** Build the input for this frame. `reset` is edge-triggered. */
  poll(): RiderInput {
    const o = this.out;
    const k = (n: keyof typeof KEYS) => this.any(KEYS[n]);
    let steer = (k('right') ? 1 : 0) - (k('left') ? 1 : 0);
    let pedal = k('up') ? 1 : 0;
    let brake = k('down') ? 1 : 0;
    let pitch = (k('up') ? 1 : 0) - (k('down') ? 1 : 0);
    let jump = k('jump');
    let boost = k('boost');
    let flip = k('flip');
    let spin = k('spin');
    let grab = k('grab');
    let reset = k('reset');
    let cam = k('camera');
    const sl = k('shoveLeft');
    const sr = k('shoveRight');
    let shove = sl || sr;
    let shoveDir = sr && !sl ? 1 : sl && !sr ? -1 : 0;

    const pad = this.pad();
    if (pad) {
      const ax = pad.axes[0] ?? 0;
      const ay = pad.axes[1] ?? 0;
      const dz = (v: number) => (Math.abs(v) < 0.15 ? 0 : v);
      const b = (i: number) => !!pad.buttons[i]?.pressed;
      const bv = (i: number) => pad.buttons[i]?.value ?? 0;
      const used = Math.abs(dz(ax)) > 0 || pad.buttons.some((x) => x.pressed);
      if (used) this.lastDevice = 'gamepad';
      steer += dz(ax) + (b(15) ? 1 : 0) - (b(14) ? 1 : 0);
      pitch += -dz(ay);
      pedal = Math.max(pedal, bv(7), b(12) ? 1 : 0, dz(-ay) > 0.5 ? 1 : 0);
      brake = Math.max(brake, bv(6), b(13) ? 1 : 0);
      jump ||= b(0);
      flip ||= b(2);
      spin ||= b(1);
      grab ||= b(3);
      boost ||= b(5);
      // LB shoves: to the side of the stick, else toward the nearest rider.
      if (b(4)) {
        if (!shove) shoveDir = Math.abs(ax) > 0.5 ? Math.sign(ax) : 0;
        shove = true;
      }
      reset ||= b(8);
      cam ||= b(11);
    }

    if (this.touch.size) {
      this.lastDevice = 'touch';
      if (this.touch.has('left')) steer -= 1;
      if (this.touch.has('right')) steer += 1;
      if (this.touch.has('pedal')) pedal = 1;
      if (this.touch.has('brake')) brake = 1;
      jump ||= this.touch.has('jump');
      boost ||= this.touch.has('boost');
      flip ||= this.touch.has('flip');
      spin ||= this.touch.has('spin');
      grab ||= this.touch.has('grab');
      if (this.touch.has('shove')) {
        if (!shove) shoveDir = 0;
        shove = true;
      }
    }

    o.steer = clamp(steer, -1, 1);
    o.pedal = clamp(pedal, 0, 1);
    o.brake = clamp(brake, 0, 1);
    o.pitch = clamp(pitch, -1, 1);
    o.jump = jump;
    o.boost = boost;
    o.flip = flip;
    o.spin = spin;
    o.grab = grab;
    o.shove = shove;
    o.shoveDir = shoveDir;
    o.reset = reset && !this.resetLatch;
    this.resetLatch = reset;
    this.cameraPressed = cam && !this.cameraLatch;
    this.cameraLatch = cam;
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

  /** Rumble the active gamepad where supported. */
  rumble(strong: number, weak: number, ms: number) {
    const p = this.pad();
    const act = p?.vibrationActuator as GamepadHapticActuator | undefined;
    if (!act || typeof act.playEffect !== 'function') return;
    act.playEffect('dual-rumble', { duration: ms, strongMagnitude: clamp(strong, 0, 1), weakMagnitude: clamp(weak, 0, 1) }).catch(() => {});
  }

  /** Hook up on-screen buttons (elements with data-touch="left|right|..."). */
  bindTouch(root: HTMLElement) {
    const els = root.querySelectorAll<HTMLElement>('[data-touch]');
    els.forEach((el) => {
      const key = el.dataset.touch as TouchKey;
      const on = (e: Event) => {
        e.preventDefault();
        this.touch.add(key);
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
  }
}

function isTyping(e: KeyboardEvent) {
  const t = e.target as HTMLElement | null;
  return !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA');
}

export function isTouchDevice() {
  return 'ontouchstart' in window || navigator.maxTouchPoints > 0 || matchMedia('(pointer: coarse)').matches;
}
