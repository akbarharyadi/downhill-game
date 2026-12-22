/**
 * Tilt (gyro) steering for phones.
 *
 * The phone is held like a steering wheel. Turning it clockwise steers right, and tilting the top away from you
 * shifts the weight forward. The maths work from the direction of gravity in the device frame, which is stable
 * in every screen orientation (an Euler-angle read-out is not: it locks up when a phone stands upright in landscape).
 *
 * The pure functions at the top have no browser dependency and are covered by gyro.test.ts.
 */

const DEG = Math.PI / 180;

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export type SteerMode = 'tilt' | 'stick';

export interface GyroSettings {
  /** Tilt steering or the virtual stick. */
  mode: SteerMode;
  /** 0.5 .. 2. A higher value needs less tilt for full steering. */
  sensitivity: number;
  /** Degrees of tilt around the neutral position that do nothing (0 .. 12). */
  deadzone: number;
  /** Swap left and right. */
  invert: boolean;
  /** Tilting forward and back shifts the weight. */
  weight: boolean;
  /** Swap forward and back. */
  invertWeight: boolean;
  /** Vibrate on landings and crashes (Android). */
  vibrate: boolean;
}

export const DEFAULT_GYRO: GyroSettings = {
  mode: 'tilt',
  sensitivity: 1,
  deadzone: 3,
  invert: false,
  weight: true,
  invertWeight: false,
  vibrate: true,
};

/** Tilt for full steering at sensitivity 1, in degrees. */
export const FULL_STEER_DEG = 30;
/** Tilt for full weight shift at sensitivity 1, in degrees. */
export const FULL_WEIGHT_DEG = 22;
/** Below this length of the screen-plane gravity part the phone lies flat and the roll is not defined. */
export const FLAT_LIMIT = 0.25;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Keep stored or typed settings inside their limits. */
export function sanitizeSettings(raw: unknown, defaults: GyroSettings = DEFAULT_GYRO): GyroSettings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const num = (v: unknown, d: number, lo: number, hi: number) => (typeof v === 'number' && Number.isFinite(v) ? clamp(v, lo, hi) : d);
  const bool = (v: unknown, d: boolean) => (typeof v === 'boolean' ? v : d);
  return {
    mode: r.mode === 'stick' || r.mode === 'tilt' ? r.mode : defaults.mode,
    sensitivity: num(r.sensitivity, defaults.sensitivity, 0.5, 2),
    deadzone: num(r.deadzone, defaults.deadzone, 0, 12),
    invert: bool(r.invert, defaults.invert),
    weight: bool(r.weight, defaults.weight),
    invertWeight: bool(r.invertWeight, defaults.invertWeight),
    vibrate: bool(r.vibrate, defaults.vibrate),
  };
}

/** Screen orientation angle (0, 90, 180, 270) from any angle in degrees, also negative (-90 = 270). */
export function normalizeAngle(a: number): number {
  if (!Number.isFinite(a)) return 0;
  const n = ((Math.round(a / 90) * 90) % 360 + 360) % 360;
  return n;
}

/**
 * Direction of "up" (against gravity) in the device frame, from the W3C beta and gamma angles in degrees.
 * Device frame: x to the right of the screen in its natural orientation, y to the top, z out of the screen.
 */
export function upFromEuler(betaDeg: number, gammaDeg: number): Vec3 {
  const b = betaDeg * DEG;
  const g = gammaDeg * DEG;
  return { x: -Math.cos(b) * Math.sin(g), y: Math.sin(b), z: Math.cos(b) * Math.cos(g) };
}

/**
 * Up in the frame of the screen as the player sees it: x to the right on the screen, y to the top of the screen,
 * z out of the screen. `angle` is `screen.orientation.angle` (the device is turned counter-clockwise by it).
 */
export function upInScreen(u: Vec3, angleDeg: number): Vec3 {
  const a = normalizeAngle(angleDeg) * DEG;
  const c = Math.round(Math.cos(a));
  const s = Math.round(Math.sin(a));
  // Screen right in device coordinates is (cos a, -sin a), screen up is (sin a, cos a).
  return { x: u.x * c - u.y * s, y: u.x * s + u.y * c, z: u.z };
}

export interface Tilt {
  /** Degrees, positive when the phone is turned clockwise (like a wheel to the right). */
  roll: number;
  /** Degrees, positive when the top of the phone leans away from the player. */
  pitch: number;
  /** False when the phone lies nearly flat: the roll is then not defined. */
  valid: boolean;
}

/** Roll and pitch of the phone as a steering wheel, from up in the screen frame. */
export function tiltFromUp(us: Vec3): Tilt {
  const plane = Math.hypot(us.x, us.y);
  return {
    roll: Math.atan2(-us.x, us.y) / DEG,
    pitch: Math.atan2(us.z, plane) / DEG,
    valid: plane >= FLAT_LIMIT,
  };
}

/** Roll and pitch from the raw event angles and the screen angle. */
export function tiltFromEuler(betaDeg: number, gammaDeg: number, screenAngleDeg: number): Tilt {
  return tiltFromUp(upInScreen(upFromEuler(betaDeg, gammaDeg), screenAngleDeg));
}

/** Smallest signed difference a - b in degrees, in -180 .. 180. */
export function angleDiff(a: number, b: number): number {
  let d = (a - b) % 360;
  if (d > 180) d -= 360;
  else if (d < -180) d += 360;
  return d;
}

/**
 * Tilt in degrees from the neutral position to an axis value in -1 .. 1: a dead zone, then a linear rise to full
 * at `fullDeg / sensitivity`, with a slightly soft start so small corrections stay small.
 */
export function shapeAxis(deltaDeg: number, deadDeg: number, fullDeg: number, sensitivity: number): number {
  const full = fullDeg / clamp(sensitivity, 0.25, 4);
  const dead = Math.min(deadDeg, full * 0.6);
  const m = Math.abs(deltaDeg);
  if (m <= dead) return 0;
  const x = clamp((m - dead) / (full - dead), 0, 1);
  return Math.sign(deltaDeg) * Math.pow(x, 1.25);
}

/** Steering and weight from a tilt and the neutral position. */
export function steerFromTilt(t: Tilt, neutral: { roll: number; pitch: number }, s: GyroSettings): { steer: number; weight: number } {
  const dr = angleDiff(t.roll, neutral.roll);
  const dp = t.pitch - neutral.pitch;
  let steer = shapeAxis(dr, s.deadzone, FULL_STEER_DEG, s.sensitivity);
  let weight = s.weight ? shapeAxis(dp, s.deadzone + 2, FULL_WEIGHT_DEG, s.sensitivity) : 0;
  if (s.invert) steer = -steer;
  if (s.invertWeight) weight = -weight;
  // Avoid a negative zero.
  return { steer: steer + 0, weight: weight + 0 };
}

/** Time constant in seconds of the smoothing of the sensor value (it removes hand tremor and sensor noise). */
export const SMOOTH_TAU = 0.05;

/** One step of a low-pass filter, independent of the frame rate. */
export function smoothStep(prev: number, next: number, dt: number, tau = SMOOTH_TAU): number {
  if (dt <= 0) return prev;
  const k = 1 - Math.exp(-dt / tau);
  return prev + (next - prev) * k;
}

// ---------------------------------------------------------------------------------------------------------------
// Browser part

export type GyroState = 'unknown' | 'needs-permission' | 'ready' | 'denied' | 'unsupported';

interface IosOrientationEvent {
  requestPermission?: () => Promise<'granted' | 'denied'>;
}

const STORE = 'downhill.gyro';

/** Screen angle now (screen.orientation, with window.orientation as the older fallback). */
export function currentScreenAngle(): number {
  if (typeof screen !== 'undefined' && screen.orientation && typeof screen.orientation.angle === 'number') return normalizeAngle(screen.orientation.angle);
  const w = (window as unknown as { orientation?: number }).orientation;
  return normalizeAngle(typeof w === 'number' ? w : 0);
}

/** Reads the phone's orientation sensor and turns it into steer and weight values. */
export class Gyro {
  settings: GyroSettings;
  state: GyroState = 'unknown';
  /** Steering -1 .. 1 (after the dead zone, sensitivity and invert). */
  steer = 0;
  /** Weight -1 (back) .. 1 (forward). */
  weight = 0;
  /** Tilt relative to the neutral position, in degrees (for the debug overlay). */
  readonly debug = { roll: 0, pitch: 0, angle: 0 };
  private listeners: (() => void)[] = [];
  private u: Vec3 = { x: 0, y: 1, z: 0 };
  private raw: Vec3 | null = null;
  private haveSample = false;
  private neutral = { roll: 0, pitch: 0 };
  private lastRoll = 0;
  private angle = 0;
  private listening = false;
  private wantCalibrate = true;

  constructor(defaultMode: SteerMode = 'tilt') {
    let saved: unknown = null;
    try {
      saved = JSON.parse(localStorage.getItem(STORE) || 'null');
    } catch {
      /* ignore */
    }
    this.settings = sanitizeSettings(saved, { ...DEFAULT_GYRO, mode: defaultMode });
  }

  save() {
    try {
      localStorage.setItem(STORE, JSON.stringify(this.settings));
    } catch {
      /* private mode */
    }
    this.changed();
  }

  /** Call `fn` when the state or the settings change. */
  subscribe(fn: () => void) {
    this.listeners.push(fn);
  }

  private changed() {
    for (const fn of this.listeners) fn();
  }

  /** The tilt steers: the player chose it, the sensor works, and a first sample has arrived. */
  get active(): boolean {
    return this.settings.mode === 'tilt' && this.state === 'ready' && this.haveSample;
  }

  /** The device has (or may have) an orientation sensor, so the option is shown. */
  get available(): boolean {
    return this.state === 'ready' || this.state === 'needs-permission' || this.state === 'denied';
  }

  private setState(s: GyroState) {
    if (this.state === s) return;
    this.state = s;
    this.changed();
  }

  private listen() {
    if (this.listening) return;
    this.listening = true;
    window.addEventListener('deviceorientation', (e) => this.onEvent(e));
  }

  private onEvent(e: DeviceOrientationEvent) {
    if (e.beta === null || e.gamma === null || !Number.isFinite(e.beta) || !Number.isFinite(e.gamma)) return;
    this.raw = upFromEuler(e.beta, e.gamma);
    if (!this.haveSample) {
      this.haveSample = true;
      this.u = { ...this.raw };
      this.wantCalibrate = true;
      this.setState('ready');
    }
  }

  /**
   * Find out if the device has the sensor. A real sensor sends an event with values soon (a desktop browser sends
   * none, or one with null values). A browser that asks for permission (iOS Safari, newer Chrome) sends nothing
   * until the player has allowed it, so with no event the state is "needs-permission" until the player taps.
   */
  async probe(timeoutMs = 1500): Promise<GyroState> {
    if (typeof window === 'undefined' || !('DeviceOrientationEvent' in window)) {
      this.setState('unsupported');
      return this.state;
    }
    const doe = window.DeviceOrientationEvent as unknown as IosOrientationEvent;
    const asks = typeof doe.requestPermission === 'function';
    if (asks) timeoutMs = Math.min(timeoutMs, 700);
    this.listen();
    await new Promise<void>((resolve) => {
      const t0 = performance.now();
      const tick = () => {
        if (this.haveSample || performance.now() - t0 > timeoutMs) resolve();
        else setTimeout(tick, 50);
      };
      tick();
    });
    this.setState(this.haveSample ? 'ready' : asks ? 'needs-permission' : 'unsupported');
    return this.state;
  }

  /**
   * Ask for the permission where the browser needs it (iOS Safari). Call it from a tap handler. Resolves true when
   * the sensor can be used; on a denial the state is "denied" and the game keeps the touch stick.
   */
  async requestPermission(): Promise<boolean> {
    if (this.state === 'ready') return true;
    if (this.state !== 'needs-permission' && this.state !== 'denied') return false;
    const doe = window.DeviceOrientationEvent as unknown as IosOrientationEvent;
    if (typeof doe.requestPermission !== 'function') return false;
    try {
      const r = await doe.requestPermission();
      if (r !== 'granted') {
        this.setState('denied');
        return false;
      }
    } catch {
      this.setState('denied');
      return false;
    }
    this.listen();
    // The state becomes "ready" with the first event; wait a moment for it.
    const t0 = performance.now();
    while (!this.haveSample && performance.now() - t0 < 1500) await new Promise((r) => setTimeout(r, 50));
    if (!this.haveSample) {
      this.setState('unsupported');
      return false;
    }
    this.setState('ready');
    return true;
  }

  /** The current position becomes the neutral position (start of a run, "Recenter"). */
  calibrate() {
    this.wantCalibrate = true;
  }

  /** Smooth the sensor value and compute `steer` and `weight`. Call once per frame. */
  update(dt: number) {
    if (!this.raw || !this.haveSample) return;
    const k = dt > 0 ? 1 - Math.exp(-dt / SMOOTH_TAU) : 1;
    const u = this.u;
    u.x += (this.raw.x - u.x) * k;
    u.y += (this.raw.y - u.y) * k;
    u.z += (this.raw.z - u.z) * k;
    const angle = currentScreenAngle();
    if (angle !== this.angle) {
      // The screen turned: the old neutral position is for another frame.
      this.angle = angle;
      this.wantCalibrate = true;
      this.u = { ...this.raw };
    }
    const t = tiltFromUp(upInScreen(this.u, angle));
    if (!t.valid) t.roll = this.lastRoll;
    else this.lastRoll = t.roll;
    if (this.wantCalibrate && t.valid) {
      this.neutral = { roll: t.roll, pitch: t.pitch };
      this.wantCalibrate = false;
    }
    const out = steerFromTilt(t, this.neutral, this.settings);
    this.steer = out.steer;
    this.weight = out.weight;
    this.debug.roll = angleDiff(t.roll, this.neutral.roll);
    this.debug.pitch = t.pitch - this.neutral.pitch;
    this.debug.angle = angle;
  }
}

/** Text for the touch controls table when tilt steering is on; null when the stick is in use. */
export function tiltLabel(g: Gyro | null, action: string): string | null {
  if (!g || g.settings.mode !== 'tilt' || !g.available) return null;
  switch (action) {
    case 'steerLeft':
    case 'steerRight':
      return 'Tilt the phone left/right like a wheel (or the left stick)';
    case 'weightBack':
      return g.settings.weight ? 'Tilt the top toward you' : null;
    case 'weightForward':
      return g.settings.weight ? 'Tilt the top away from you' : null;
    case 'pump':
      return 'PUMP button (tilt + hold to scrub)';
    case 'reset':
      return 'Pause menu';
    default:
      return null;
  }
}

/** One-line key reminder for touch with tilt steering; null when the stick is in use. */
export function tiltKeysLine(g: Gyro | null): string | null {
  if (!g || g.settings.mode !== 'tilt' || !g.available) return null;
  return 'Tilt the phone to steer · <b>PEDAL</b> · <b>BRAKE</b> · <b>PUMP</b> hold to pump, release to hop · <b>?</b> help';
}
