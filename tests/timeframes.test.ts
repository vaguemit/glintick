import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readTimeframe, resample, timeframeAlignment } from '../src/confluence/timeframes.ts';
import { candleDate } from '../src/ruleTest.ts';
import type { Candle } from '../src/api.ts';

const T0 = Date.UTC(2024, 0, 1, 3, 45) / 1000; // a Monday
/** Weekday bars following f(i). */
function weekdays(n: number, f: (i: number) => number): Candle[] {
  const out: Candle[] = [];
  let t = T0;
  while (out.length < n) {
    const dow = new Date(t * 1000).getUTCDay();
    if (dow !== 0 && dow !== 6) {
      const c = f(out.length);
      out.push({ t, o: c, h: c, l: c, c, v: 10 });
    }
    t += 86_400;
  }
  return out;
}

test('resample: weeks end on their last trading day, months likewise', () => {
  const d = weekdays(30, (i) => 100 + i);
  const w = resample(d, 'weekly');
  assert.equal(w.length, 6);
  assert.equal(w[0].c, 104, 'first week closes on Friday, bar 4');
  assert.equal(w[0].v, 50);
  assert.equal(candleDate(w[0].t), '2024-01-05');
  const m = resample(weekdays(60, (i) => i + 1), 'monthly');
  assert.equal(m.length, 3);
  assert.equal(candleDate(m[0].t), '2024-01-31');
});

test('timeframes: a steady two-year rise is up on all three', () => {
  const a = timeframeAlignment(weekdays(520, (i) => 100 * 1.001 ** i));
  assert.deepEqual(a.readings.map((r) => r.direction), ['up', 'up', 'up']);
  assert.equal(a.direction, 'up');
  assert.equal(a.agree, 3);
  assert.equal(a.sentence, 'The daily, weekly and monthly trends all point up.');
  assert.match(a.readings[1].detail, /above its 10-week average; 10-week above 40-week; \+\d+\.\d% over 13 weeks/);
});

test('timeframes: a long rise that just turned down is down on daily and weekly, still up on monthly', () => {
  // Two years up 0.1% a day, then four weeks down 0.5% a day.
  const a = timeframeAlignment(weekdays(520, (i) => (i < 500 ? 100 * 1.001 ** i : 100 * 1.001 ** 500 * 0.995 ** (i - 500))));
  assert.deepEqual(a.readings.map((r) => r.direction), ['down', 'down', 'up']);
  assert.equal(a.direction, 'down');
  assert.equal(a.agree, 2);
  assert.equal(a.sentence, '2 of 3 timeframes point down (daily and weekly); monthly is up.');
});

test('timeframes: too little history leaves timeframes out', () => {
  assert.equal(readTimeframe('daily', weekdays(30, () => 1)), null);
  const a = timeframeAlignment(weekdays(60, (i) => 100 + i));
  assert.deepEqual(a.readings.map((r) => r.timeframe), ['daily']);
  assert.equal(timeframeAlignment([]).sentence, 'Not enough price history to read the timeframes.');
});
