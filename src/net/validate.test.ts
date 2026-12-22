// Run: npx tsx src/net/validate.test.ts
import { HIT_CHECK, MAX_HIT_REL, RateLimiter, STATE_LEN, checkHit, checkSplit, parseClientMsg, parseHostMsg, sanitisePlayers, sanitiseResults, sanitiseState, type HitView, type SplitView } from './validate';
import { MAX_SPLITS } from '../race/course';
import { PROTOCOL_VERSION } from './protocol';

let fails = 0;
function check(name: string, ok: boolean) {
  if (!ok) fails++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`);
}

const good = new Array(STATE_LEN).fill(0);
check('state ok', sanitiseState(good)?.length === STATE_LEN);
check('state 5 strings', sanitiseState(['a', 'b', 'c', 'd', 'e']) === null);
check('state 200k array', sanitiseState(new Array(200000).fill(1)) === null);
check('state NaN', sanitiseState(good.map((v, i) => (i === 0 ? NaN : v))) === null);
check('state Infinity', sanitiseState(good.map((v, i) => (i === 3 ? Infinity : v))) === null);
check('state string value', sanitiseState(good.map((v, i) => (i === 3 ? '1' : v))) === null);
check('state clamp', sanitiseState(good.map((v, i) => (i === 13 ? 1e9 : v)))?.[13] === 120);
check('null', parseClientMsg(null) === null);
check('number', parseClientMsg(5) === null);
check('array', parseClientMsg([]) === null);
check('unknown t', parseClientMsg({ t: 'results', rows: [] }) === null);
check('no t', parseClientMsg({ time: 1 }) === null);
check('hello ok', parseClientMsg({ t: 'hello', name: 'a<b>', v: 1 })?.t === 'hello');
check('hello bad name', parseClientMsg({ t: 'hello', name: {}, v: 1 }) === null);
check('finish ok', parseClientMsg({ t: 'finish', time: 40, score: 3 })?.t === 'finish');
check('finish NaN', parseClientMsg({ t: 'finish', time: NaN }) === null);
check('finish negative', parseClientMsg({ t: 'finish', time: -1 }) === null);
check('finish string', parseClientMsg({ t: 'finish', time: '4' }) === null);
const p = { id: 'a', name: 'A', slot: 0 };
check('players ok', sanitisePlayers([p])?.length === 1);
check('players 5', sanitisePlayers([0, 1, 2, 3, 4].map((i) => ({ id: `p${i}`, name: 'x', slot: i % 4 }))) === null);
check('players dup slot', sanitisePlayers([p, { ...p, id: 'b' }]) === null);
check('players bad slot', sanitisePlayers([{ ...p, slot: 9 }]) === null);
check('players bad ai', sanitisePlayers([{ ...p, ai: 'yes' }]) === null);
check('results ok', sanitiseResults([{ ...p, time: null, score: 1 }])?.length === 1);
check('results bad time', sanitiseResults([{ ...p, time: 'x', score: 1 }]) === null);
check('welcome ok', parseHostMsg({ t: 'welcome', you: 'a', players: [p], seed: 5, fillAi: true, mode: 'race' })?.t === 'welcome');
check('welcome without a mode', parseHostMsg({ t: 'welcome', you: 'a', players: [p], seed: 5, fillAi: true }) === null);
check('welcome bad', parseHostMsg({ t: 'welcome', you: 'a', players: 'x', seed: 5, fillAi: true, mode: 'race' }) === null);
check('start bad seed', parseHostMsg({ t: 'start', seed: 'x', players: [p], countdown: 3, mode: 'race' }) === null);
check('start ok with a mode', (parseHostMsg({ t: 'start', seed: 5, players: [p], countdown: 3, mode: 'h2h' }) as { mode?: string } | null)?.mode === 'h2h');
check('start with a bad mode', parseHostMsg({ t: 'start', seed: 5, players: [p], countdown: 3, mode: 'jam' }) === null);
check('lobby without a mode', parseHostMsg({ t: 'lobby', players: [p], seed: 5, fillAi: true }) === null);
check('states ok', parseHostMsg({ t: 'states', list: [['a', good]] })?.t === 'states');
check('states bad', parseHostMsg({ t: 'states', list: [['a', [1]]] }) === null);

// ------------------------------------------------------------------ hit messages
check('protocol version bumped for hit', PROTOCOL_VERSION >= 2);
const hit = { t: 'hit', to: 'b', x: 10, z: -20, rel: 6, time: 12 };
const ch = parseClientMsg(hit);
check('client hit ok', ch?.t === 'hit' && ch.to === 'b' && ch.rel === 6);
check('client hit from ignored', (parseClientMsg({ ...hit, from: 'ai-1' }) as { from?: string } | null)?.from === '');
check('client hit no to', parseClientMsg({ ...hit, to: '' }) === null);
check('client hit long to', parseClientMsg({ ...hit, to: 'x'.repeat(65) }) === null);
check('client hit NaN x', parseClientMsg({ ...hit, x: NaN }) === null);
check('client hit string z', parseClientMsg({ ...hit, z: '1' }) === null);
check('client hit far x', parseClientMsg({ ...hit, x: 1e9 }) === null);
check('client hit negative rel', parseClientMsg({ ...hit, rel: -1 }) === null);
check('client hit Infinity rel', parseClientMsg({ ...hit, rel: Infinity }) === null);
check('client hit rel clamped', (parseClientMsg({ ...hit, rel: 500 }) as { rel?: number } | null)?.rel === MAX_HIT_REL);
check('client hit bad time', parseClientMsg({ ...hit, time: -3 }) === null && parseClientMsg({ ...hit, time: 1e9 }) === null);
check('host hit ok', parseHostMsg({ ...hit, from: 'a' })?.t === 'hit');
check('host hit no from', parseHostMsg(hit) === null);
check('host hit from self', parseHostMsg({ ...hit, from: 'b' }) === null);
check('host hit bad x', parseHostMsg({ ...hit, from: 'a', x: null }) === null);

// Victim side: the victim at (0, 0) riding north (-z) at 15 m/s; the attacker beside it at x = -1.
const view = (o: Partial<HitView> = {}): HitView => ({
  trail: [{ t: 900, x: 0, z: 3 }, { t: 950, x: 0, z: 1.5 }, { t: 1000, x: 0, z: 0 }],
  victim: { x: 0, z: 0, vx: 0, vz: -15, canCrash: true },
  attacker: { x: -1, z: 0, vx: 3, vz: -15 },
  raceTime: 20,
  now: 1000,
  ...o,
});
const goodHit = { x: -0.8, z: -0.5, rel: 6, time: 20.1 };
const v1 = checkHit(goodHit, view());
check('hit beside accepted', v1.ok && v1.nx > 0.7 && v1.rel === 6);
const far = checkHit({ ...goodHit, x: -40, z: 30 }, view({ attacker: { x: -40, z: 30, vx: 0, vz: -15 } }));
check('hit from 50 m ignored', !far.ok && far.reason === 'out of reach');
const lie = checkHit(goodHit, view({ attacker: { x: -60, z: 80, vx: 0, vz: -15 } }));
check('hit claims a place the attacker is not', !lie.ok && lie.reason === 'attacker not there');
check('hit unknown attacker', !checkHit(goodHit, view({ attacker: null })).ok);
check('hit on a ghost or crashed rider', !checkHit(goodHit, view({ victim: { x: 0, z: 0, vx: 0, vz: -15, canCrash: false } })).ok);
check('hit too soon after the last one', !checkHit(goodHit, view({ lastAcceptedAt: 1000 - HIT_CHECK.rateMs + 50 })).ok);
check('hit after the rate time', checkHit(goodHit, view({ lastAcceptedAt: 1000 - HIT_CHECK.rateMs - 1 })).ok);
check('hit with an old race time', !checkHit({ ...goodHit, time: 10 }, view()).ok);
// Lag: the attacker's real position is 0.3 s ahead of our view of it (4.5 m at 15 m/s), and we were there 0.1 s ago.
const lag = checkHit({ x: -0.8, z: -4.5 + 1.5, rel: 5, time: 20.2 }, view());
check('hit with 0.3 s of lag accepted', lag.ok);
const huge = checkHit({ ...goodHit, rel: 25 }, view());
check('claimed closing speed cut to what we see', huge.ok && huge.rel <= 3 + HIT_CHECK.relSlack + 0.001);
const old = checkHit({ x: -0.8, z: 20, rel: 6, time: 20 }, view({ trail: [{ t: -300, x: 0, z: 20 }], attacker: { x: -1, z: 20, vx: 0, vz: 0 } }));
check('hit at where we were 1.3 s ago ignored', !old.ok);

const rl = new RateLimiter(30, 45, 0);
let pass = 0;
for (let i = 0; i < 1000; i++) if (rl.allow(i * 0.1)) pass++; // 1000 msgs in 100 ms
check(`flood limited (${pass} of 1000 passed)`, pass <= 50);
let ok20 = 0;
const rl2 = new RateLimiter(30, 45, 0);
for (let i = 0; i < 200; i++) if (rl2.allow(i * 50)) ok20++; // 20 msg/s for 10 s
check('20 Hz passes', ok20 === 200);

// ------------------------------------------------------------------ Race: splits, finish penalty, hot seat
check('protocol version bumped for Race', PROTOCOL_VERSION >= 3);
check('state has the foot value', STATE_LEN === 20 && sanitiseState(good.map((v, i) => (i === 19 ? 5 : v)))?.[19] === 1);
const fin = parseClientMsg({ t: 'finish', time: 200, score: 0, pen: 10 }) as { pen?: number } | null;
check('finish with a penalty', fin?.pen === 10);
check('finish with a bad penalty counts 0', (parseClientMsg({ t: 'finish', time: 200, score: 0, pen: -5 }) as { pen?: number } | null)?.pen === 0);
const sp = parseClientMsg({ t: 'split', i: 2, time: 61.5, pen: 5, id: 'ai-1' }) as { t?: string; id?: string; i?: number; pen?: number } | null;
check('client split ok, its id ignored', sp?.t === 'split' && sp.id === '' && sp.i === 2 && sp.pen === 5);
check('client split index out of range', parseClientMsg({ t: 'split', i: MAX_SPLITS, time: 60 }) === null && parseClientMsg({ t: 'split', i: -1, time: 60 }) === null);
check('client split index not whole', parseClientMsg({ t: 'split', i: 1.5, time: 60 }) === null);
check('client split NaN or string time', parseClientMsg({ t: 'split', i: 1, time: NaN }) === null && parseClientMsg({ t: 'split', i: 1, time: '60' }) === null);
check('client split negative time', parseClientMsg({ t: 'split', i: 1, time: -1 }) === null);
check('host split ok', parseHostMsg({ t: 'split', id: 'a', i: 0, time: 40 })?.t === 'split');
check('host split without id', parseHostMsg({ t: 'split', i: 0, time: 40 }) === null);
check('host hot seat ok', (parseHostMsg({ t: 'hotseat', hot: { name: 'A<b>', time: 200 } }) as { hot?: { name: string } } | null)?.hot?.name === 'Ab');
check('host hot seat null', parseHostMsg({ t: 'hotseat', hot: null })?.t === 'hotseat');
check('host hot seat bad time', parseHostMsg({ t: 'hotseat', hot: { name: 'A', time: -1 } }) === null && parseHostMsg({ t: 'hotseat', hot: { name: 'A', time: 'x' } }) === null);

// The host checks a split: course with splits at 500, 1000, 1500, 2000 m from a start at 14 m.
const sv = (o: Partial<SplitView> = {}): SplitView => ({ splitS: [500, 1000, 1500, 2000], startS: 14, credS: 1005, wall: 80, last: 0, lastTime: 40, lastPen: 0, ...o });
const s1 = checkSplit(1, 79, 0, sv());
check('split accepted', s1.ok && s1.time === 79);
const s2 = checkSplit(1, 79, 5, sv());
check('split time has the penalty in it', s2.ok && s2.time === 84);
check('split from the future ignored', !checkSplit(1, 90, 0, sv()).ok);
check('split where the host did not see the rider ignored', !checkSplit(2, 79, 0, sv()).ok);
check('split out of order ignored', !checkSplit(0, 79, 0, sv()).ok && !checkSplit(1, 79, 0, sv({ last: 1 })).ok);
check('split with a time that went back ignored', !checkSplit(1, 30, 0, sv()).ok);
check('split with a penalty that went down ignored', !checkSplit(1, 79, 0, sv({ lastPen: 5 })).ok);
check('split with an odd penalty ignored', !checkSplit(1, 79, 3, sv()).ok);
check('split index out of range ignored', !checkSplit(4, 79, 0, sv({ credS: 3000 })).ok);
const low = checkSplit(1, 41, 0, sv());
check('split time too low is raised to what the host can believe', low.ok && low.time >= 80 * 0.7 && low.time >= (1000 - 14) / 30);

console.log(fails ? `${fails} FAILED` : 'all passed');
process.exit(fails ? 1 : 0);
