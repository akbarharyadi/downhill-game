// Run: npx tsx src/race/weekend.test.ts
// Race weekend and series: the session order, qualifying, the final start order, points, the forecast, track wear,
// storage, the series standings and the AI field simulation (deterministic, also in the wet).
export {};
const store = new Map<string, string>();
(globalThis as unknown as { localStorage: Storage }).localStorage = {
  getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
  setItem: (k: string, v: string) => void store.set(k, String(v)),
  removeItem: (k: string) => void store.delete(k),
  clear: () => store.clear(),
  key: () => null,
  length: 0,
} as Storage;

const W = await import('./weekend');
const S = await import('./series');
const { simulateField } = await import('./field');
const { Track } = await import('../track/track');

let fails = 0;
function check(name: string, ok: boolean, info = '') {
  if (!ok) fails++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`);
}

// ---------------------------------------------------------------- a whole weekend with made-up times

const w = W.newWeekend({ seed: 4242, seedText: 'PINE42', venue: 'Val Ferrand', playerName: 'Tester<b>', now: 1 });
check('the field has the player and 15 AI riders', w.field.length === 16 && w.field.filter((r) => !r.ai).length === 1 && w.field[0].id === W.PLAYER_ID);
check('the player name is cleaned', w.field[0].name === 'Testerb');
check('AI names are unique', new Set(w.field.map((r) => r.name)).size === 16);
check('AI skills spread from about 0.86 to 1.01', Math.min(...w.field.filter((r) => r.ai).map((r) => r.skill)) > 0.84 && Math.max(...w.field.map((r) => (r.ai ? r.skill : 0))) < 1.03);
check('the same seed gives the same weekend', JSON.stringify(W.newWeekend({ seed: 4242, seedText: 'PINE42', venue: 'Val Ferrand', playerName: 'Tester<b>', now: 1 })) === JSON.stringify(w));
check('the stage starts at practice', w.stage === 'practice');

// Practice: free runs, the best one counts.
W.recordPractice(w, 210.5);
W.recordPractice(w, null);
W.recordPractice(w, 205.25);
W.recordPractice(w, 207);
check('practice keeps the best run and counts the runs', w.practice.best === 205.25 && w.practice.runs === 4);
W.endPractice(w);
check('after practice comes Q1', w.stage === 'q1');
W.recordPractice(w, 100);
check('a practice run after practice is ignored', w.practice.best === 205.25 && w.practice.runs === 4);

// Q1: times by a rule, the player 8th fastest (misses the final) so the player rides Q2.
const q1Order = W.startOrder(w, 'q1');
check('Q1 start order has every rider once', q1Order.length === 16 && new Set(q1Order).size === 16);
check('Q1 start order is the same twice', JSON.stringify(W.startOrder(w, 'q1')) === JSON.stringify(q1Order));
const q1: Record<string, number | null> = {};
w.field.forEach((r, i) => (q1[r.id] = 200 + i));
q1[W.PLAYER_ID] = 207.5; // between f6 (207) and f7 (208): 8th place
q1['f14'] = null; // a DNF
W.recordSession(w, 'q1', q1);
const r1 = W.q1Ranking(w);
check('Q1 ranking: fastest first, the DNF last', r1[0] === 'f0' && r1[r1.length - 1] === 'f14');
check('the player misses the final in Q1 (8th) and rides Q2', !r1.slice(0, W.Q1_TO_FINAL).includes(W.PLAYER_ID) && W.playerRides(w, 'q2') && w.stage === 'q2');
const q2Order = W.startOrder(w, 'q2');
check('Q2: the 10 riders who missed the final, slowest of Q1 first', q2Order.length === 10 && q2Order[0] === 'f14' && q2Order[q2Order.length - 1] === r1[W.Q1_TO_FINAL]);
check('the player is not in the final yet', !W.playerRides(w, 'final'));

// Q2: the player is fastest.
const q2: Record<string, number | null> = {};
q2Order.forEach((id, i) => (q2[id] = 230 - i));
q2[W.PLAYER_ID] = 201;
q2['f14'] = null;
W.recordSession(w, 'q2', q2);
check('the player goes through Q2 to the final', W.finalists(w).includes(W.PLAYER_ID) && W.playerRides(w, 'final') && w.stage === 'final');
check('there are 10 finalists', W.finalists(w).length === W.Q1_TO_FINAL + W.Q2_TO_FINAL);
const fo = W.startOrder(w, 'final');
check('final: the slowest qualifier starts first, the fastest of Q1 last', fo[fo.length - 1] === 'f0' && fo[0] === W.q2Ranking(w)[W.Q2_TO_FINAL - 1]);
check('final: the Q2 qualifiers start before the Q1 qualifiers', W.q2Ranking(w).slice(0, W.Q2_TO_FINAL).every((id) => fo.indexOf(id) < W.Q2_TO_FINAL));
check('the player starts as the fastest Q2 qualifier (4th)', W.playerIndex(w, 'final') === W.Q2_TO_FINAL - 1);

// Final: the player wins.
const fin: Record<string, number | null> = {};
fo.forEach((id, i) => (fin[id] = 199 + i * 0.5));
fin[W.PLAYER_ID] = 198.4;
const hot3 = W.hotSeatAfter(w, fin, 3);
check('hot seat after the first 3 starters is the fastest of them', !!hot3 && hot3.time === Math.min(...fo.slice(0, 3).map((id) => fin[id]!)));
W.recordSession(w, 'final', fin);
check('after the final the weekend is done', w.stage === 'done');
const rows = W.weekendResults(w);
check('the classification has every rider once', rows.length === 16 && new Set(rows.map((r) => r.id)).size === 16);
check('the winner gets 100 points (no qualifying points: 8th in Q1)', rows[0].id === W.PLAYER_ID && rows[0].points === 100 && rows[0].quali === 0);
check('the fastest of Q1 gets 12 qualifying points', rows.find((r) => r.id === 'f0')!.quali === 12);
check('final places 1..10, then the non-finalists by their Q2 time', rows.slice(0, 10).every((r) => r.from === 'final') && rows.slice(10).every((r) => r.from === 'q2'));
check('the points go down with the place (finals)', rows.slice(0, 10).every((r, i, a) => i === 0 || r.points - r.quali <= a[i - 1].points - a[i - 1].quali));
check('a non-finalist gets Q2 points', rows[10].points - rows[10].quali === W.Q2_POINTS[0]);
check('a rider with no finish in Q2 gets no Q2 points', rows.find((r) => r.id === 'f14')!.points === 0);

// A recorded session cannot be recorded twice.
W.recordSession(w, 'q1', {});
check('a session is recorded once', w.q1![W.PLAYER_ID] === 207.5);

// ---------------------------------------------------------------- the player qualifies in Q1

{
  const w2 = W.newWeekend({ seed: 9, seedText: '9', venue: 'X', playerName: 'P' });
  W.endPractice(w2);
  const t: Record<string, number | null> = {};
  w2.field.forEach((r, i) => (t[r.id] = 210 + i));
  t[W.PLAYER_ID] = 199;
  W.recordSession(w2, 'q1', t);
  check('a Q1 qualifier does not ride Q2', !W.playerRides(w2, 'q2') && W.startOrder(w2, 'q2').length === 10 && !W.startOrder(w2, 'q2').includes(W.PLAYER_ID));
  const q2b: Record<string, number | null> = {};
  for (const id of W.startOrder(w2, 'q2')) q2b[id] = 220;
  W.recordSession(w2, 'q2', q2b);
  check('the fastest qualifier starts the final last', W.startOrder(w2, 'final').at(-1) === W.PLAYER_ID && W.playerRides(w2, 'final'));
}

// ---------------------------------------------------------------- forecast, weather, wear

let changes = 0;
let wetSessions = 0;
const forecasts = Array.from({ length: 300 }, (_, i) => W.makeForecast(i * 7919 + 13));
for (const f of forecasts) {
  for (const s of W.SESSIONS) {
    if (f[s].turnAt !== undefined) changes++;
    if (f[s].cond === 'wet' || f[s].to === 'wet') wetSessions++;
  }
}
check('the forecast is the same for a seed', JSON.stringify(W.makeForecast(123)) === JSON.stringify(W.makeForecast(123)));
check('some weekends bring rain in a session, some are wet', changes > 40 && wetSessions > 150, `${changes} changes, ${wetSessions} wet sessions in 300 weekends`);
check('every forecast condition is valid', forecasts.every((f) => W.SESSIONS.every((s) => ['dry', 'damp', 'wet'].includes(f[s].cond))));
{
  // Rain in the final: the later starters ride in the wet, with more wear the later they start.
  const seed = [...Array(400).keys()].map((i) => i * 31 + 5).find((s) => W.makeForecast(s).final.turnAt !== undefined)!;
  const w3 = W.newWeekend({ seed, seedText: String(seed), venue: 'X', playerName: 'P' });
  W.endPractice(w3);
  const t: Record<string, number | null> = {};
  w3.field.forEach((r, i) => (t[r.id] = 200 + i));
  W.recordSession(w3, 'q1', t);
  const t2: Record<string, number | null> = {};
  for (const id of W.startOrder(w3, 'q2')) t2[id] = 220;
  W.recordSession(w3, 'q2', t2);
  const at = w3.forecast.final.turnAt!;
  check('rain in the final: riders before the change ride the own condition, after it the wet', W.riderWeather(w3, 'final', at - 1) === w3.forecast.final.cond && W.riderWeather(w3, 'final', at + (w3.forecast.final.fresh ?? 0)) === 'wet');
  const wears = Array.from({ length: 10 }, (_, i) => W.riderWear(w3, 'final', i));
  check('the wear grows with each wet run in the final', wears.every((x, i) => i === 0 || x >= wears[i - 1]) && wears[9] > wears[at], wears.map((x) => x.toFixed(2)).join(' '));
}
{
  const seed = [...Array(400).keys()].map((i) => i * 31 + 7).find((s) => W.makeForecast(s).practice.cond === 'wet' && W.makeForecast(s).q1.cond === 'wet')!;
  const w4 = W.newWeekend({ seed, seedText: String(seed), venue: 'X', playerName: 'P' });
  check('a wet weekend: no wear at the start', W.riderWear(w4, 'practice', 0) === 0);
  W.recordPractice(w4, 220);
  W.recordPractice(w4, 221);
  check('practice runs in the wet wear the track', W.riderWear(w4, 'practice', 0) > 0);
  W.endPractice(w4);
  check('Q1 in the wet starts with the wear of practice and grows', W.riderWear(w4, 'q1', 0) > 0 && W.riderWear(w4, 'q1', 15) > W.riderWear(w4, 'q1', 0));
}

// ---------------------------------------------------------------- storage

W.saveWeekend(w);
const back = W.loadWeekend();
check('a weekend saves and loads', !!back && JSON.stringify(back) === JSON.stringify(w));
const bad = (mut: (o: Record<string, unknown>) => void) => {
  const o = JSON.parse(JSON.stringify(w));
  mut(o);
  return W.parseWeekend(o) === null;
};
check('a weekend of another generator version is not loaded', bad((o) => (o.g = 999)));
check('a damaged stage is not loaded', bad((o) => (o.stage = 'podium')));
check('a damaged time is not loaded', bad((o) => ((o.q1 as Record<string, unknown>).me = -5)));
check('an unknown rider in the times is not loaded', bad((o) => ((o.final as Record<string, unknown>).zz = 200)));
check('a field without the player is not loaded', bad((o) => (o.field = (o.field as { id: string }[]).filter((r) => r.id !== 'me'))));
check('a bad forecast is not loaded', bad((o) => ((o.forecast as Record<string, { cond: string }>).q1.cond = 'snow')));
check('a stage without its results is not loaded', bad((o) => (o.q2 = null)));
store.set('downhill.weekend', '{not json');
check('a broken stored weekend gives null', W.loadWeekend() === null);
{
  const sw = W.newWeekend({ seed: 5, seedText: '5', venue: 'S', playerName: 'P', series: { id: 'ALPS', round: 1 } });
  W.saveWeekend(w);
  W.saveWeekend(sw);
  check('a single weekend and a series weekend are kept apart', W.loadWeekend('single')?.seed === w.seed && W.loadWeekend('series')?.seed === 5);
}

// ---------------------------------------------------------------- series

const se = S.newSeries('Alps', 'Tester');
check('a series has 4 venues with different names and seeds', se.venues.length === 4 && new Set(se.venues.map((v) => v.name)).size === 4 && new Set(se.venues.map((v) => v.seed)).size === 4);
check('the venues come from the series seed', JSON.stringify(S.seriesVenues('ALPS')) === JSON.stringify(se.venues) && JSON.stringify(S.seriesVenues('Other')) !== JSON.stringify(se.venues));
for (let round = 0; round < 4; round++) {
  const wk = S.seriesWeekend(se)!;
  check(`round ${round + 1}: the weekend is at the venue of the round with the series field`, wk.seed === se.venues[round].seed && wk.series?.round === round && JSON.stringify(wk.field) === JSON.stringify(se.field));
  // The player wins rounds 1 and 3, f0 the others.
  const winner = round % 2 === 0 ? W.PLAYER_ID : 'f0';
  const rowsR = se.field.map((r, i) => ({ id: r.id, name: r.name, place: 0, time: 200 + i, from: 'final' as const, points: 0, quali: 0 }));
  rowsR.sort((a, b) => (a.id === winner ? -1 : b.id === winner ? 1 : a.time - b.time));
  rowsR.forEach((r, i) => {
    r.place = i + 1;
    r.points = i < 10 ? W.FINAL_POINTS[i] : 5;
  });
  check(`round ${round + 1} is added`, S.addRound(se, wk, rowsR));
  check(`round ${round + 1} cannot be added twice`, !S.addRound(se, wk, rowsR));
}
const st = S.standings(se);
check('the series is done after 4 rounds', S.seriesDone(se) && S.seriesWeekend(se) === null);
check('standings: points add up (2 wins and 2 seconds = 360)', st[0].points === 360 && st[1].points === 360);
check('standings: a tie goes to the better place in the last round (f0 won round 4)', st[0].id === 'f0' && st[1].id === W.PLAYER_ID && st[0].wins === 2);
S.saveSeries(se);
check('a series saves and loads', JSON.stringify(S.loadSeries()) === JSON.stringify(se));
const se2 = JSON.parse(JSON.stringify(se));
se2.venues[0].name = 'Hacked';
check('a series with changed venues is not loaded', S.parseSeries(se2) === null);
const se3 = JSON.parse(JSON.stringify(se));
se3.rounds[1].me = 1e9;
check('a series with impossible points is not loaded', S.parseSeries(se3) === null);

// ---------------------------------------------------------------- the AI field simulation

{
  const seed = 777;
  const tr = new Track(seed);
  const p = W.sessionProfile(w.field[3], 'q1', seed);
  const jobs = [
    { id: 'a', name: 'A', profile: p, cond: 'dry' as const, wear: 0 },
    { id: 'b', name: 'B', profile: p, cond: 'wet' as const, wear: 0 },
    { id: 'c', name: 'C', profile: p, cond: 'wet' as const, wear: 1, ghost: true },
  ];
  const t0 = performance.now();
  const r1s = simulateField(seed, jobs, tr);
  const ms = performance.now() - t0;
  const r2s = simulateField(seed, jobs);
  check('the field simulation gives the same times twice (also in the wet)', JSON.stringify(r1s.map((r) => [r.time, r.splits])) === JSON.stringify(r2s.map((r) => [r.time, r.splits])), `${(ms / 3).toFixed(0)} ms a run`);
  check('every AI rider finishes, dry and wet', r1s.every((r) => r.time !== null));
  check('the wet is slower than the dry', r1s[1].time! > r1s[0].time! + 3, `${r1s[0].time!.toFixed(2)} dry, ${r1s[1].time!.toFixed(2)} wet, ${r1s[2].time!.toFixed(2)} wet and rutted`);
  check('deep ruts in the wet are slower still', r1s[2].time! > r1s[1].time!);
  check('the AI picks mud tyres in the wet', r1s[1].su[0] === 'M' && r1s[0].su[0] === 'D', `${r1s[0].su} dry, ${r1s[1].su} wet`);
  check('a ghost is recorded when asked', !!r1s[2].ghost && !r1s[0].ghost && r1s[2].ghost!.su === r1s[2].su);
  check('splits increase and come before the finish', r1s.every((r) => r.splits.every((x, i) => x > 0 && x < r.time! && (i === 0 || x > r.splits[i - 1]))));
  check('the track is left as it was', tr.condition === tr.seededCondition && tr.wear === 0);
}
{
  // Wear changes the track only in the wet, and wear 0 leaves the track as the seed builds it.
  const a = new Track(12345, 'wet');
  const h0 = a.heightSD(300, a.lineAt(300));
  a.wear = 1;
  const h1 = a.heightSD(300, a.lineAt(300));
  a.condition = 'dry';
  const h2 = a.heightSD(300, a.lineAt(300));
  check('wet wear deepens the rut, dry ignores the wear', h1 < h0 - 0.02 && Math.abs(h2 - h0) < 1e-9, `${((h0 - h1) * 100).toFixed(1)} cm`);
}

// ---------------------------------------------------------------- a ranked run counts from the start (reload = DNF)

{
  store.clear();
  const wb = W.newWeekend({ seed: 11, seedText: '11', venue: 'B', playerName: 'P', now: 5 });
  check('practice is not a ranked run', !W.beginRankedRun(wb, 'practice'));
  W.endPractice(wb);
  check('a session that is not on cannot be started', !W.beginRankedRun(wb, 'q2') && !W.beginRankedRun(wb, 'final'));
  check('a ranked run can be started once', W.pendingTime(wb, 'q1') === undefined && W.beginRankedRun(wb, 'q1') && !W.beginRankedRun(wb, 'q1'));
  W.saveWeekend(wb);
  const reloaded = W.loadWeekend('single')!;
  check('after a reload the started run is a DNF and cannot be ridden again', W.pendingTime(reloaded, 'q1') === null && !W.beginRankedRun(reloaded, 'q1'));
  check('a time is kept only after the run was started', W.finishRankedRun(reloaded, 'q1', 201.5) && !W.finishRankedRun(reloaded, 'q1', 150) && !W.finishRankedRun(wb, 'q2', 200));
  W.saveWeekend(reloaded);
  const again = W.loadWeekend('single')!;
  check('after the finish and a reload the time stands and no run is left', W.pendingTime(again, 'q1') === 201.5 && !W.beginRankedRun(again, 'q1'));
  check('a bad finish time is refused', !W.finishRankedRun(W.newWeekend({ seed: 11, seedText: '11', venue: 'B', playerName: 'P' }), 'q1', 5));
}

// ---------------------------------------------------------------- forecast odds, rain strength, fresh rain

{
  const N = 4000;
  let finalRain = 0;
  let qualiRain = 0;
  const strengths: number[] = [];
  let freshOk = true;
  for (let i = 0; i < N; i++) {
    const f = W.makeForecast(i * 104729 + 3);
    if (f.final.to === 'wet') finalRain++;
    if (f.q1.to === 'wet') qualiRain++;
    for (const s of ['q1', 'final'] as const) {
      const sw = f[s];
      if (sw.to === 'wet') {
        strengths.push(sw.strength!);
        if (sw.fresh !== 2 && sw.fresh !== 3) freshOk = false;
      }
    }
  }
  const share = finalRain / N;
  check('rain in the middle of the final is rare (about 10 %)', share > 0.08 && share < 0.12, `${(share * 100).toFixed(1)} %`);
  check('rain in qualifying is not rare', qualiRain / N > 0.12);
  check('the rain strength is 0.4 to 1 and differs from weekend to weekend', strengths.length > 100 && strengths.every((s) => s >= W.MIN_RAIN && s <= 1) && Math.max(...strengths) - Math.min(...strengths) > 0.4, `${Math.min(...strengths)} to ${Math.max(...strengths)}`);
  check('fresh rain lasts 2 or 3 riders', freshOk);
  const seed = [...Array(2000).keys()].map((i) => i * 17 + 1).find((s) => W.makeForecast(s).final.to === 'wet')!;
  const wr = W.newWeekend({ seed, seedText: 'r', venue: 'R', playerName: 'P' });
  const sw = wr.forecast.final;
  const at = sw.turnAt!;
  check('before the turn: the own condition and full strength', W.riderWeather(wr, 'final', at - 1) === sw.cond && W.riderRain(wr, 'final', at - 1) === 1);
  check('fresh rain rides as damp for the first riders after the turn', Array.from({ length: sw.fresh! }, (_, k) => W.riderWeather(wr, 'final', at + k)).every((c) => c === 'damp') && W.riderWeather(wr, 'final', at + sw.fresh!) === 'wet');
  check('then it is wet with the strength of the forecast', W.riderRain(wr, 'final', at + sw.fresh!) === sw.strength);
  check('a dry session has no rain strength to speak of (1)', W.riderRain(wr, 'practice', 0) === 1);
}

// ---------------------------------------------------------------- rain strength on the ground and in the field simulation

{
  const tr = new Track(555, 'wet');
  const loam = (r: number) => ((tr.rain = r), [tr.gripFor('loam'), tr.rollingFor('loam')]);
  const full = loam(1);
  const mid = loam(0.7);
  const low = loam(0.4);
  tr.condition = 'damp';
  const damp = [tr.gripFor('loam'), tr.rollingFor('loam')];
  check('a weaker rain has more grip and less rolling than a downpour, but not more than damp ground', low[0] > mid[0] && mid[0] > full[0] && low[0] < damp[0] && low[1] < mid[1] && mid[1] < full[1], `grip ${full[0].toFixed(3)} ${mid[0].toFixed(3)} ${low[0].toFixed(3)} damp ${damp[0].toFixed(3)}`);
  check('rain 1 is the wet of conditions.ts', full[0] === 0.86 && full[1] === 0.32);
  const p = W.sessionProfile(w.field[3], 'q1', 777);
  const keep = new Track(777);
  const rs = simulateField(777, [
    { id: 'a', name: 'A', profile: p, cond: 'dry' as const, wear: 0 },
    { id: 'b', name: 'B', profile: p, cond: 'wet' as const, wear: 0, rain: 0.4 },
    { id: 'c', name: 'C', profile: p, cond: 'wet' as const, wear: 0 },
  ], keep);
  const shower = rs[1].time! - rs[0].time!;
  check('a shower costs about 2 to 9 s, a downpour about twice that', shower > 2 && shower < 9 && rs[2].time! - rs[0].time! > shower + 4, `dry ${rs[0].time!.toFixed(1)}, shower ${rs[1].time!.toFixed(1)}, downpour ${rs[2].time!.toFixed(1)}`);
  check('the track is left as it was (rain too)', keep.rain === 1 && keep.condition === keep.seededCondition);
}

// ---------------------------------------------------------------- wear from practice is capped

{
  const seed = [...Array(400).keys()].map((i) => i * 31 + 7).find((s) => W.makeForecast(s).practice.cond === 'wet')!;
  const wp = W.newWeekend({ seed, seedText: 'p', venue: 'P', playerName: 'P' });
  for (let i = 0; i < 10; i++) W.recordPractice(wp, 220);
  const ten = W.riderWear(wp, 'q1', 0);
  for (let i = 0; i < 90; i++) W.recordPractice(wp, 220);
  check('many practice runs add no more wear than ten', W.riderWear(wp, 'q1', 0) === ten && ten > 0);
  const w10 = W.newWeekend({ seed, seedText: 'p', venue: 'P', playerName: 'P' });
  for (let i = 0; i < 10; i++) W.recordPractice(w10, 220);
  check('practice wear: 100 runs and 10 runs give the same wear in practice', W.riderWear(w10, 'practice', 0) === W.riderWear(wp, 'practice', 0));
}

// ---------------------------------------------------------------- save validation (field numbers, practice, created) and tabs

{
  const wv = W.newWeekend({ seed: 4242, seedText: 'PINE42', venue: 'V', playerName: 'P', now: 1 });
  const badv = (mut: (o: Record<string, unknown>) => void) => {
    const o = JSON.parse(JSON.stringify(wv));
    mut(o);
    return W.parseWeekend(o) === null;
  };
  const rider = (o: Record<string, unknown>) => (o.field as Record<string, unknown>[])[3];
  check('a good weekend passes', W.parseWeekend(JSON.parse(JSON.stringify(wv))) !== null);
  check('a rider line out of range is not loaded', badv((o) => (rider(o).line = 7)));
  check('a rider style out of range is not loaded', badv((o) => (rider(o).style = -0.5)) && badv((o) => (rider(o).style = 1.5)));
  check('a rider risk out of range is not loaded', badv((o) => (rider(o).risk = 2)));
  check('a rider seed that is not a 32-bit integer is not loaded', badv((o) => (rider(o).seed = 1.5)) && badv((o) => (rider(o).seed = -1)) && badv((o) => (rider(o).seed = 2 ** 33)));
  check('a rider number that is not a number is not loaded', badv((o) => (rider(o).skill = 'fast')) && badv((o) => (rider(o).line = null)));
  check('impossible practice runs are not loaded', badv((o) => ((o.practice as Record<string, unknown>).runs = 1e9)) && badv((o) => ((o.practice as Record<string, unknown>).runs = -1)) && badv((o) => ((o.practice as Record<string, unknown>).runs = 2.5)));
  check('a bad created time is not loaded', badv((o) => (o.created = -5)) && badv((o) => (o.created = 'now')) && badv((o) => (o.created = 1e300)));
  check('a bad save counter is not loaded', badv((o) => (o.rev = -1)) && badv((o) => (o.rev = 1.5)));
  check('a bad rain strength or fresh count is not loaded', badv((o) => {
    const f = o.forecast as Record<string, Record<string, unknown>>;
    f.final = { cond: 'dry', turnAt: 4, to: 'wet', strength: 5 };
  }) && badv((o) => {
    const f = o.forecast as Record<string, Record<string, unknown>>;
    f.final = { cond: 'dry', turnAt: 4, to: 'wet', strength: 0.5, fresh: 99 };
  }));
  check('a weekend from before the rain strength still loads', W.parseWeekend(JSON.parse(JSON.stringify({ ...wv, forecast: { ...wv.forecast, final: { cond: 'dry', turnAt: 4, to: 'wet' } } }))) !== null);
}
{
  // Two tabs on one weekend: the tab with the older state does not overwrite the newer save.
  store.clear();
  const a = W.newWeekend({ seed: 21, seedText: '21', venue: 'T', playerName: 'P', now: 9 });
  check('the first save works', W.saveWeekend(a) && a.rev === 1);
  const b = W.loadWeekend('single')!;
  W.endPractice(b);
  check('tab B saves a newer state', W.saveWeekend(b) && b.rev === 2);
  W.recordPractice(a, 200);
  const before = store.get('downhill.weekend');
  check('tab A (older state) is refused and writes nothing', !W.saveWeekend(a) && store.get('downhill.weekend') === before);
  check('the newer state loads', W.loadWeekend('single')!.stage === 'q1');
  check('a new weekend over a stored one needs force', W.saveWeekend(W.newWeekend({ seed: 22, seedText: '22', venue: 'T2', playerName: 'P', now: 10 })) === false);
  check('force writes a new weekend', W.saveWeekend(W.newWeekend({ seed: 22, seedText: '22', venue: 'T2', playerName: 'P', now: 10 }), 'single', true) && W.loadWeekend('single')!.seed === 22);
  W.saveWeekend(null, 'single');
  check('removing a weekend works and the next save is free', W.loadWeekend('single') === null && W.saveWeekend(a));
}

// ---------------------------------------------------------------- the tyre warning

check('dry tyres on a wet slot give a warning; mud tyres on a dry slot too', /mud tyres/i.test(W.tyreWarning('wet', 'dry')) && /dry tyres/i.test(W.tyreWarning('dry', 'mud')));
check('fitting tyres give no warning', W.tyreWarning('wet', 'mud') === '' && W.tyreWarning('dry', 'dry') === '' && W.tyreWarning('damp', 'dry') === '' && W.tyreWarning('damp', 'mud') === '');

if (fails) {
  console.log(`\n${fails} FAILED`);
  process.exit(1);
}
console.log('\nweekend: all ok');
