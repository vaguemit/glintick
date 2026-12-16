import { test } from 'node:test';
import assert from 'node:assert/strict';
import { monthlyReturns, seasonality } from '../src/seasonality.ts';
import { hasActionWords } from '../src/confluence/narrative.ts';
import type { Candle } from '../src/api.ts';

// A close at 15:30 IST (10:00 UTC) on each given day.
const bar = (y: number, m: number, d: number, c: number): Candle => ({ t: Date.UTC(y, m, d, 10) / 1000, o: c, h: c, l: c, c, v: 0 });

test('monthly returns run from last close to last close and skip the unfinished month', () => {
  const cs = [bar(2024, 0, 31, 100), bar(2024, 1, 15, 105), bar(2024, 1, 29, 110), bar(2024, 2, 28, 99), bar(2024, 3, 2, 120)];
  const r = monthlyReturns(cs);
  assert.deepEqual(r.map((x) => [x.year, x.month]), [[2024, 1], [2024, 2]]);
  assert.ok(Math.abs(r[0].pct - 10) < 1e-9);
  assert.ok(Math.abs(r[1].pct - -10) < 1e-9);
});

test('a bar stamped at midnight IST counts in its Indian month', () => {
  // 1 Mar 2024 00:00 IST is 29 Feb 18:30 UTC.
  const cs = [bar(2024, 0, 31, 100), { ...bar(2024, 1, 29, 110) }, { t: Date.UTC(2024, 1, 29, 18, 30) / 1000, o: 1, h: 1, l: 1, c: 130, v: 0 }, bar(2024, 3, 5, 1)];
  const r = monthlyReturns(cs);
  assert.ok(Math.abs(r[0].pct - 10) < 1e-9); // February ends at 110, not 130
});

test('a gap in the data does not make a two-month return look like one', () => {
  const r = monthlyReturns([bar(2024, 0, 31, 100), bar(2024, 2, 28, 120), bar(2024, 3, 30, 130), bar(2024, 4, 2, 1)]);
  assert.deepEqual(r.map((x) => x.month), [3]);
});

test('every January up 2%, every other month flat: January stands out and the sentence is calm', () => {
  const cs: Candle[] = [];
  let p = 100;
  for (let y = 2014; y <= 2025; y++) for (let m = 0; m < 12; m++) {
    p *= m === 0 ? 1.02 + (y % 3) * 0.001 : 1 + ((y + m) % 2 ? 0.001 : -0.001);
    cs.push(bar(y, m, 27, p));
  }
  cs.push(bar(2026, 0, 2, p));
  const s = seasonality(cs, Date.UTC(2026, 0, 10) / 1000);
  assert.equal(s.months[0].years, 11);
  assert.ok(s.months[0].mean > 1.9 && s.months[0].upShare === 1);
  assert.ok(s.months[0].t > 2);
  assert.match(s.sentence, /^Jan has averaged \+2\.\d\d% over 11 years \(up in 100%/);
  assert.match(s.sentence, /12 months tested/);
  assert.ok(!hasActionWords(s.sentence));
  assert.equal(s.from, 'Feb 2014');
});

test('too little history says so', () => {
  assert.match(seasonality([bar(2024, 0, 31, 1)]).sentence, /Not enough/);
});
