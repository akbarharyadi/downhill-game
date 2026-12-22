/** Player actions, their default keyboard and gamepad bindings, and the saved rebinding. */

export type Action =
  | 'steerLeft'
  | 'steerRight'
  | 'pedal'
  | 'brake'
  | 'weightBack'
  | 'weightForward'
  | 'pump'
  | 'flip'
  | 'spin'
  | 'grab'
  | 'shoveLeft'
  | 'shoveRight'
  | 'boost'
  | 'reset'
  | 'camera'
  | 'splits'
  | 'ghost'
  | 'pause'
  | 'help';

/** A gamepad binding: a button (standard mapping), or one direction of an axis. */
export type PadBinding = { b: number } | { axis: number; dir: 1 | -1 };

export interface ActionInfo {
  id: Action;
  label: string;
  /** Only in this mode (the table shows a note). */
  only?: 'h2h' | 'race';
  /** Fixed: shown in the table, not rebindable. */
  fixed?: boolean;
}

/** In the order of the controls table in docs/SPEC-race.md. */
export const ACTIONS: ActionInfo[] = [
  { id: 'steerLeft', label: 'Steer left (ground) / lean and whip (air)' },
  { id: 'steerRight', label: 'Steer right (ground) / lean and whip (air)' },
  { id: 'pedal', label: 'Pedal (hold)' },
  { id: 'brake', label: 'Brake (hold; longer = harder)' },
  { id: 'weightBack', label: 'Weight back (hold; steep chutes, drops)' },
  { id: 'weightForward', label: 'Weight forward (hold; front grip in flat turns)' },
  { id: 'pump', label: 'Pump / preload (hold), hop or pop (release); steer + hold at the lip to scrub' },
  { id: 'flip', label: 'Trick: flip', only: 'h2h' },
  { id: 'spin', label: 'Trick: spin', only: 'h2h' },
  { id: 'grab', label: 'Trick: grab', only: 'h2h' },
  { id: 'shoveLeft', label: 'Shove left', only: 'h2h' },
  { id: 'shoveRight', label: 'Shove right', only: 'h2h' },
  { id: 'boost', label: 'Boost', only: 'h2h' },
  { id: 'reset', label: 'Back to the course (5 s penalty in Race)' },
  { id: 'camera', label: 'Camera (next view)' },
  { id: 'splits', label: 'Splits and standings (hold)' },
  { id: 'ghost', label: 'Ghost on/off' },
  { id: 'pause', label: 'Pause' },
  { id: 'help', label: 'Controls help' },
];

export const DEFAULT_KEYS: Record<Action, string[]> = {
  steerLeft: ['KeyA', 'ArrowLeft'],
  steerRight: ['KeyD', 'ArrowRight'],
  pedal: ['KeyW', 'ArrowUp'],
  brake: ['KeyS', 'ArrowDown'],
  weightBack: ['ShiftLeft', 'ShiftRight'],
  weightForward: ['KeyF'],
  pump: ['Space'],
  flip: ['KeyJ'],
  spin: ['KeyK'],
  grab: ['KeyL'],
  shoveLeft: ['KeyQ'],
  shoveRight: ['KeyE'],
  boost: ['KeyB'],
  reset: ['KeyR'],
  camera: ['KeyC'],
  splits: ['Tab'],
  ghost: ['KeyG'],
  pause: ['Escape', 'KeyP'],
  help: ['KeyH'],
};

/** Standard gamepad layout: 0 A, 1 B, 2 X, 3 Y, 4 LB, 5 RB, 6 LT, 7 RT, 8 View, 9 Menu, 10 L3, 11 R3, 12-15 D-pad. */
export const DEFAULT_PAD: Record<Action, PadBinding[]> = {
  steerLeft: [{ axis: 0, dir: -1 }],
  steerRight: [{ axis: 0, dir: 1 }],
  pedal: [{ b: 7 }],
  brake: [{ b: 6 }],
  weightBack: [{ axis: 1, dir: 1 }],
  weightForward: [{ axis: 1, dir: -1 }],
  pump: [{ b: 0 }],
  flip: [{ b: 2 }, { axis: 3, dir: -1 }],
  spin: [{ b: 1 }, { axis: 2, dir: 1 }, { axis: 2, dir: -1 }],
  grab: [{ axis: 3, dir: 1 }],
  shoveLeft: [{ b: 4 }],
  shoveRight: [{ b: 5 }],
  boost: [{ b: 11 }],
  reset: [{ b: 8 }],
  camera: [{ b: 3 }],
  splits: [{ b: 12 }],
  ghost: [{ b: 15 }],
  pause: [{ b: 9 }],
  help: [{ b: 13 }],
};

/** Touch controls (fixed layout). */
export const TOUCH_LABELS: Partial<Record<Action, string>> = {
  steerLeft: 'Left virtual stick',
  steerRight: 'Left virtual stick',
  pedal: 'PEDAL button',
  brake: 'BRAKE button',
  weightBack: 'Left stick down',
  weightForward: 'Left stick up',
  pump: 'PUMP button (stick side + hold to scrub)',
  shoveLeft: 'SHOVE button',
  shoveRight: 'SHOVE button',
  boost: 'BOOST button',
  flip: 'FLIP button (in the air)',
  spin: 'SPIN button (in the air)',
  grab: 'GRAB button (in the air)',
  reset: 'Pause menu',
  camera: 'Camera icon',
  splits: 'Swipe down',
  ghost: 'Settings',
  pause: 'Pause icon',
  help: 'Help icon',
};

/** Keys the browser takes, or that modify other keys: never bound. */
const BLOCKED = /^(Alt|Control|Meta|OS|F\d+|ContextMenu|BrowserBack|BrowserForward|Escape$)/;

export function keyAllowed(code: string): boolean {
  return !!code && !BLOCKED.test(code);
}

export interface Bindings {
  keys: Record<Action, string[]>;
  pad: Record<Action, PadBinding[]>;
}

const STORE = 'downhill.bindings';

function cloneDefaults(): Bindings {
  return { keys: JSON.parse(JSON.stringify(DEFAULT_KEYS)), pad: JSON.parse(JSON.stringify(DEFAULT_PAD)) };
}

const isPad = (v: unknown): v is PadBinding => {
  if (typeof v !== 'object' || v === null) return false;
  const o = v as Record<string, unknown>;
  if (typeof o.b === 'number') return Number.isInteger(o.b) && o.b >= 0 && o.b < 32;
  return typeof o.axis === 'number' && Number.isInteger(o.axis) && o.axis >= 0 && o.axis < 8 && (o.dir === 1 || o.dir === -1);
};

/** Saved bindings over the defaults. Bad entries fall back to the default for that action. */
export function loadBindings(): Bindings {
  const out = cloneDefaults();
  try {
    const raw = JSON.parse(localStorage.getItem(STORE) || 'null') as Partial<Bindings> | null;
    if (!raw) return out;
    for (const a of ACTIONS) {
      const k = raw.keys?.[a.id];
      if (Array.isArray(k) && k.every((c) => typeof c === 'string' && c.length < 32 && (keyAllowed(c) || (a.id === 'pause' && c === 'Escape')))) out.keys[a.id] = k.slice(0, 2);
      const p = raw.pad?.[a.id];
      if (Array.isArray(p) && p.every(isPad)) out.pad[a.id] = p.slice(0, 3);
    }
  } catch {
    /* defaults */
  }
  // Esc always pauses.
  if (!out.keys.pause.includes('Escape')) out.keys.pause.unshift('Escape');
  return out;
}

export function saveBindings(b: Bindings) {
  try {
    localStorage.setItem(STORE, JSON.stringify(b));
  } catch {
    /* private mode */
  }
}

export function resetBindings(): Bindings {
  try {
    localStorage.removeItem(STORE);
  } catch {
    /* ignore */
  }
  return cloneDefaults();
}

/** Which other action uses this key now, and in which slot. Null when no other action does. */
export function keyConflict(b: Bindings, action: Action, code: string): { action: Action; slot: number } | null {
  for (const a of ACTIONS) {
    if (a.id === action) continue;
    const slot = b.keys[a.id].indexOf(code);
    if (slot >= 0) return { action: a.id, slot };
  }
  return null;
}

/** Bind `code` as slot `slot` of `action` and give the action that had it the key that `slot` held (a swap). */
export function swapKey(b: Bindings, action: Action, slot: number, code: string) {
  const other = keyConflict(b, action, code);
  const prev = b.keys[action][slot];
  bindKey(b, action, slot, code);
  if (other && prev && prev !== code && other.action !== 'pause') {
    const list = b.keys[other.action].slice();
    list.splice(Math.min(other.slot, list.length), 0, prev);
    b.keys[other.action] = [...new Set(list)].slice(0, 2);
  }
}

/** Bind `code` as slot `slot` of `action`; the key leaves any other action that had it. */
export function bindKey(b: Bindings, action: Action, slot: number, code: string) {
  for (const a of ACTIONS) {
    if (a.id === action) continue;
    b.keys[a.id] = b.keys[a.id].filter((c) => c !== code);
  }
  const list = b.keys[action].slice();
  list[Math.min(slot, list.length)] = code;
  b.keys[action] = [...new Set(list.filter(Boolean))].slice(0, 2);
  if (action !== 'pause' && !b.keys.pause.includes('Escape')) b.keys.pause.unshift('Escape');
}

const samePad = (a: PadBinding, b: PadBinding) => ('b' in a && 'b' in b && a.b === b.b) || ('axis' in a && 'axis' in b && a.axis === b.axis && a.dir === b.dir);

/** Bind a gamepad control as the main binding of `action`; it leaves any other action that had it. */
export function bindPad(b: Bindings, action: Action, pb: PadBinding) {
  for (const a of ACTIONS) b.pad[a.id] = b.pad[a.id].filter((x) => !samePad(x, pb));
  b.pad[action] = [pb, ...b.pad[action]].slice(0, 3);
}

const KEY_NAMES: Record<string, string> = {
  ArrowLeft: '←',
  ArrowRight: '→',
  ArrowUp: '↑',
  ArrowDown: '↓',
  ShiftLeft: 'Shift',
  ShiftRight: 'Right Shift',
  Space: 'Space',
  Escape: 'Esc',
  Tab: 'Tab',
  Enter: 'Enter',
  Backspace: 'Backspace',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
  Backslash: '\\',
  BracketLeft: '[',
  BracketRight: ']',
  Minus: '-',
  Equal: '=',
  Backquote: '`',
  CapsLock: 'Caps Lock',
};

export function keyName(code: string): string {
  if (KEY_NAMES[code]) return KEY_NAMES[code];
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  if (code.startsWith('Numpad')) return `Num ${code.slice(6)}`;
  return code;
}

const BUTTON_NAMES = ['A', 'B', 'X', 'Y', 'LB', 'RB', 'LT', 'RT', 'View', 'Menu', 'L3', 'R3', 'D-pad up', 'D-pad down', 'D-pad left', 'D-pad right', 'Home'];

export function padName(p: PadBinding): string {
  if ('b' in p) return BUTTON_NAMES[p.b] ?? `Button ${p.b}`;
  const stick = p.axis < 2 ? 'Left stick' : p.axis < 4 ? 'Right stick' : `Axis ${p.axis}`;
  const horizontal = p.axis % 2 === 0;
  const dir = horizontal ? (p.dir < 0 ? 'left' : 'right') : p.dir < 0 ? 'up' : 'down';
  return `${stick} ${dir}`;
}

/** Text of the binding of an action for a device (for the controls table and the prompts). */
export function bindingText(b: Bindings, action: Action, device: 'keyboard' | 'gamepad' | 'touch'): string {
  if (device === 'touch') return TOUCH_LABELS[action] ?? '-';
  if (device === 'gamepad') return b.pad[action].map(padName).join(' / ') || '-';
  return b.keys[action].map(keyName).join(' / ') || '-';
}
