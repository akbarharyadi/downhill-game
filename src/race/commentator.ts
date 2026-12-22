/** Text commentator lines for race events. A small rotation per event, so lines do not repeat back to back. */

const LINES: Record<string, string[]> = {
  start: ['{name} is out of the start hut!', 'And {name} is away!', '{name} drops in!'],
  green: ['{name} is in the green by {d} at split {i}!', 'Green light for {name}: {d} up at split {i}!', '{name} is up by {d} at split {i}. On a flyer!'],
  red: ['{name} is {d} down at split {i}.', 'Red at split {i} for {name}: {d} back.', '{name} is losing time: {d} down at split {i}.'],
  first: ['{name} sets the first time at split {i}: {t}.'],
  trap: ['{v} km/h through the speed trap!', 'Speed trap: {v} km/h. Flat out!'],
  dab: ['Big moment!', 'Foot out! Big moment for {name}!', 'Saved it, just!'],
  crash: ['Down! That will cost time.', 'Oh, {name} is down!', 'A big crash for {name}. Back on the bike!'],
  cased: ['Cased it! That hurts the speed.', 'Short on the landing!'],
  style: ['Lovely {s} from {name}!', 'The crowd loves that {s}!', 'What a {s}!'],
  reset: ['Back to the course: {p} s penalty.'],
  hotseat: ['{name} takes the hot seat with {t}!', 'New leader! {name} in the hot seat: {t}.'],
  miss: ['{name} is {d} off the hot seat.', 'Not enough: {name} is {d} back.'],
  pb: ['A personal best for {name}!'],
  peerSplit: ['{name} is {d} up on you at split {i}.', '{name} is {d} down on you at split {i}.'],
};

export class Commentator {
  private turn = new Map<string, number>();

  line(kind: keyof typeof LINES | string, v: Record<string, string | number> = {}): string {
    const list = LINES[kind];
    if (!list) return '';
    const n = this.turn.get(kind) ?? 0;
    this.turn.set(kind, n + 1);
    let text = list[n % list.length];
    if (kind === 'peerSplit') text = list[v.ahead ? 0 : 1];
    for (const [k, val] of Object.entries(v)) text = text.split(`{${k}}`).join(String(val));
    return text;
  }
}

let signGlyphs = false;

/** Colour-blind option: write the sign of a split delta with a real minus sign (it is easier to see next to a plus). */
export function setSignGlyphs(on: boolean) {
  signGlyphs = on;
}

/** A split delta as text: "-0.82" or "+1.20". */
export function deltaText(d: number): string {
  return `${d < 0 ? (signGlyphs ? '\u2212' : '-') : '+'}${Math.abs(d).toFixed(2)}`;
}
