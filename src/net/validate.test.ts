// Run: npx tsx src/net/validate.test.ts
import { RateLimiter, STATE_LEN, parseClientMsg, parseHostMsg, sanitisePlayers, sanitiseResults, sanitiseState } from './validate';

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
check('welcome ok', parseHostMsg({ t: 'welcome', you: 'a', players: [p], seed: 5, fillAi: true })?.t === 'welcome');
check('welcome bad', parseHostMsg({ t: 'welcome', you: 'a', players: 'x', seed: 5, fillAi: true }) === null);
check('start bad seed', parseHostMsg({ t: 'start', seed: 'x', players: [p], countdown: 3 }) === null);
check('states ok', parseHostMsg({ t: 'states', list: [['a', good]] })?.t === 'states');
check('states bad', parseHostMsg({ t: 'states', list: [['a', [1]]] }) === null);

const rl = new RateLimiter(30, 45, 0);
let pass = 0;
for (let i = 0; i < 1000; i++) if (rl.allow(i * 0.1)) pass++; // 1000 msgs in 100 ms
check(`flood limited (${pass} of 1000 passed)`, pass <= 50);
let ok20 = 0;
const rl2 = new RateLimiter(30, 45, 0);
for (let i = 0; i < 200; i++) if (rl2.allow(i * 50)) ok20++; // 20 msg/s for 10 s
check('20 Hz passes', ok20 === 200);

console.log(fails ? `${fails} FAILED` : 'all passed');
process.exit(fails ? 1 : 0);
