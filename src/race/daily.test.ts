// Run: npx tsx src/race/daily.test.ts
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

const D = await import('./daily');
const { TRACK_GEN } = await import('../track/version');
const { parseSeedText } = await import('./seedtext');

let fails = 0;
function check(name: string, ok: boolean) {
  if (!ok) fails++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`);
}

// The day key and the seed follow the UTC date only.
const t = Date.UTC(2026, 11, 23, 23, 59, 59);
check('dayKey is the UTC date', D.dayKey(t) === '2026-12-23' && D.dayKey(t + 1000) === '2026-12-24');
check('dayKey pads', D.dayKey(Date.UTC(2027, 0, 5, 3)) === '2027-01-05');
check('seed is stable (pinned value)', D.dailySeed('2026-12-23') === 3814535543);
check('seed differs per day', D.dailySeed('2026-12-23') !== D.dailySeed('2026-12-24'));
check('seed is the same all day', D.dailySeed(D.dayKey(Date.UTC(2026, 11, 23, 0, 0, 0))) === D.dailySeed(D.dayKey(Date.UTC(2026, 11, 23, 23, 59, 59))));
check('the seed text parses to the daily seed', parseSeedText(D.dailySeedText('2026-12-23')) === D.dailySeed('2026-12-23'));
check('dailyKeyOfText', D.dailyKeyOfText('daily-2026-12-23') === '2026-12-23' && D.dailyKeyOfText('DAILY-2026-13-40') === null && D.dailyKeyOfText('PINE42') === null);
check('seed label of an old daily is whole', D.seedLabel('DAILY-2026-12-22') === 'DAILY 2026-12-22' && D.seedLabel('pine42') === 'SEED PINE42' && D.seedLabel('a-very-long-seed-text-here') === 'SEED A-VERY-LONG-S…');
check('validDayKey rejects Feb 30', !D.validDayKey('2026-02-30') && D.validDayKey('2028-02-29'));
check('countdown to the next UTC midnight', D.msToNextDaily(t) === 1000 && D.msToNextDaily(Date.UTC(2026, 11, 23)) === 86400000);
check('formatCountdown', D.formatCountdown(5 * 3600000 + 7 * 60000 + 3000) === '5h 07m 03s');

// Records: the first finished run is ranked, later runs are practice.
const k = '2026-12-23';
const a = D.recordDailyRun(k, 200.5, false, 1)!;
check('first run is ranked', a.ranked && a.best && a.day.ranked!.time === 200.5);
const b = D.recordDailyRun(k, 190.25, false, 2)!;
check('second run is practice, the best improves', !b.ranked && b.best && D.loadDays()[k].ranked!.time === 200.5 && D.loadDays()[k].best === 190.25);
const c = D.recordDailyRun(k, 250, false, 3)!;
check('a slower practice run changes nothing', !c.ranked && !c.best && D.loadDays()[k].best === 190.25 && D.loadDays()[k].runs === 3);
// Assisted runs: their own ladder.
const e = D.recordDailyRun(k, 150, true, 4)!;
check('assisted run is ranked on its own ladder', e.ranked && D.loadDays()[k].rankedAssisted!.time === 150);
check('assisted run does not touch the unassisted records', D.loadDays()[k].ranked!.time === 200.5 && D.loadDays()[k].best === 190.25);
check('bad time or day is refused', D.recordDailyRun(k, 5, false) === null && D.recordDailyRun('nope', 100, false) === null && D.recordDailyRun(k, NaN, false) === null);

// Streak.
store.clear();
for (const d of ['2026-12-20', '2026-12-21', '2026-12-22']) D.recordDailyRun(d, 200, false);
check('streak counts back from yesterday when today is open', D.streak(D.loadDays(), '2026-12-23') === 3);
D.recordDailyRun('2026-12-23', 200, false);
check('streak includes today', D.streak(D.loadDays(), '2026-12-23') === 4);
check('a gap ends the streak', D.streak(D.loadDays(), '2026-12-25') === 0);
store.clear();
D.recordDailyRun('2026-12-20', 200, false);
D.recordDailyRun('2026-12-22', 200, true);
check('a missed day breaks it; an assisted ranked run counts', D.streak(D.loadDays(), '2026-12-22') === 1);

// A streak longer than the 90 kept days.
store.clear();
let day0 = Date.UTC(2026, 8, 1);
for (let i = 0; i < 120; i++) D.recordDailyRun(D.dayKey(day0 + i * 86400000), 200, false);
const lastKey = D.dayKey(day0 + 119 * 86400000);
check('only 90 days are kept', Object.keys(D.loadDays()).length === 90);
check('a streak of 120 days is not cut at 90', D.streak(D.loadDays(), lastKey, D.loadStreak()) === 120);
check('the stored streak still counts the next morning', D.streak(D.loadDays(), D.dayKey(day0 + 120 * 86400000), D.loadStreak()) === 120);
check('a gap of two days ends the long streak', D.streak(D.loadDays(), D.dayKey(day0 + 122 * 86400000), D.loadStreak()) === 0);
D.recordDailyRun(D.dayKey(day0 + 120 * 86400000), 200, true);
check('the next day adds one', D.streak(D.loadDays(), D.dayKey(day0 + 120 * 86400000), D.loadStreak()) === 121);
D.recordDailyRun(D.dayKey(day0 + 120 * 86400000), 190, false);
check('a second ranked ladder on the same day adds nothing', D.loadStreak()!.count === 121);

// Damaged storage is ignored.
store.set('downhill.daily', '{"days":{"2026-12-23":{"g":'+TRACK_GEN+',"ranked":{"time":"x","at":1},"best":-4,"runs":1e99},"bad":{}}}');
const d = D.loadDays();
check('damaged values are dropped', d['2026-12-23'] && !d['2026-12-23'].ranked && d['2026-12-23'].best === undefined && d['2026-12-23'].runs === 0 && !('bad' in d));
store.set('downhill.daily', '{not json');
check('unreadable storage gives no days', Object.keys(D.loadDays()).length === 0);

// Generator version: a day stored by another version is not used, and the stored streak counts the day once.
store.clear();
store.set('downhill.daily', JSON.stringify({ v: 1, days: { '2026-12-22': { ranked: { time: 200, at: 1 }, best: 200, runs: 1 }, '2026-12-23': { ranked: { time: 210, at: 2 }, best: 210, runs: 1 } }, streak: { count: 5, last: '2026-12-23' } }));
check('an old-version day is ignored', Object.keys(D.loadDays()).length === 0 && D.dailyStatus(Date.UTC(2026, 11, 23, 12)).day === null);
const nw = D.recordDailyRun('2026-12-23', 220, false, 3)!;
check('today is ranked again after a generator change', nw.ranked && D.loadDays()['2026-12-23'].ranked!.time === 220 && D.loadDays()['2026-12-23'].g === TRACK_GEN);
check('the stored streak is not counted twice', D.loadStreak()!.count === 5);

if (fails) {
  console.log(`\n${fails} FAILED`);
  process.exit(1);
}
console.log('\nall ok');
