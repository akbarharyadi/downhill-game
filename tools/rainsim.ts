// Simulate whole weekends with rain in the final (AI riders only, the player rides as an AI of skill 1): who wins, and
// how much the rain costs. Run: npx tsx tools/rainsim.ts [count] [shard] [shards] [--old]
//   Prints one line per weekend: seed, turn start, strength, fresh, the winner's start place, the best time before the
//   rain, the best time of a wet rider and the gap.
import { simulateField, type FieldJob } from '../src/race/field';
import { FIELD_AI, PLAYER_ID, makeForecast, newWeekend, recordSession, riderRain, riderWear, riderWeather, sessionProfile, startOrder, type SessionId, type Times, type WeekendState } from '../src/race/weekend';

const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const count = Number(args[0] ?? 14);
const shard = Number(args[1] ?? 0);
const shards = Number(args[2] ?? 1);

function sim(w: WeekendState, session: 'q1' | 'q2' | 'final'): Times {
  const order = startOrder(w, session);
  const jobs: FieldJob[] = order.map((id, i) => {
    const r = w.field.find((x) => x.id === id)!;
    return { id, name: r.name, profile: sessionProfile(r, session, w.seed), cond: riderWeather(w, session, i), wear: riderWear(w, session, i), rain: riderRain(w, session, i) };
  });
  const t: Times = {};
  for (const j of jobs) t[j.id] = simulateField(w.seed, [j])[0].time;
  return t;
}

const found: number[] = [];
for (let seed = 1; found.length < count && seed < 5000; seed++) {
  const f = makeForecast(seed);
  if (f.final.to === 'wet' && f.final.turnAt !== undefined) found.push(seed);
}
let idx = 0;
for (const seed of found) {
  if (idx++ % shards !== shard) continue;
  const w = newWeekend({ seed, seedText: `S${seed}`, venue: 'Sim', playerName: 'Me', now: 1 });
  w.stage = 'q1';
  recordSession(w, 'q1', sim(w, 'q1'));
  recordSession(w, 'q2', sim(w, 'q2'));
  if (process.argv.includes('--norain')) w.forecast.final = { cond: w.forecast.final.cond };
  const t = sim(w, 'final');
  const order = startOrder(w, 'final');
  const sw = w.forecast.final;
  const turn = sw.turnAt!;
  const ranked = order.map((id, i) => ({ id, i, t: t[id] })).filter((x) => x.t !== null).sort((a, b) => a.t! - b.t!);
  const pre = ranked.filter((x) => x.i < turn);
  const wet = ranked.filter((x) => x.i >= turn + (sw.fresh ?? 0));
  const bestPre = pre[0]?.t ?? NaN;
  const bestWet = wet[0]?.t ?? NaN;
  if (process.argv.includes('--times')) console.log(order.map((id, i) => i + ':' + (t[id] ?? -1).toFixed(1)).join(' '));
  console.log(JSON.stringify({ seed, base: sw.cond, turn, strength: sw.strength, fresh: sw.fresh, size: order.length, winnerStart: ranked[0].i, winnerId: ranked[0].id === PLAYER_ID ? 'me' : ranked[0].id, bestPre, bestWet, gap: bestWet - bestPre, dnf: order.length - ranked.length }));
}
void FIELD_AI;
void (null as unknown as SessionId);
