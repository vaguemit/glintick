import { test } from 'node:test';
import assert from 'node:assert/strict';
import { offHigh, offHighs } from '../src/offHighs.ts';
import { hasActionWords } from '../src/confluence/narrative.ts';
import type { Candle } from '../src/api.ts';

const series = (closes: number[]): Candle[] => closes.map((c, i) => ({ t: Date.UTC(2025, 0, 1 + i, 10) / 1000, o: c, h: c, l: c, c, v: 0 }));
const ramp = (from: number, to: number, n = 30) => Array.from({ length: n }, (_, i) => from + ((to - from) * i) / (n - 1));

test('distance from the high and the low, and days since the high', () => {
  const r = offHigh('A', series([...ramp(100, 200), ...ramp(190, 150, 10)]))!;
  assert.ok(Math.abs(r.fromHighPct - -25) < 1e-9);
  assert.ok(Math.abs(r.fromLowPct - 50) < 1e-9);
  assert.equal(r.daysSinceHigh, 10);
  assert.equal(r.highDate, '2025-01-30');
  assert.equal(offHigh('B', series([1, 2])), undefined);
});

test('the set is sorted furthest-below first, with counts in the sentence', () => {
  const o = offHighs({
    'A.NS': series([...ramp(100, 200), ...ramp(190, 120, 10)]),
    'B.NS': series(ramp(100, 200)),
    'C.NS': series([...ramp(100, 200), 190]),
  }, (s) => s.replace('.NS', ''))!;
  assert.deepEqual(o.rows.map((r) => r.symbol), ['A.NS', 'C.NS', 'B.NS']);
  assert.equal(o.nearHigh, 1);
  assert.equal(o.deep, 1);
  assert.match(o.sentence, /1 of 3 are within 2% of theirs and 1 are 20% or more below; A is furthest, 40\.0% below/);
  assert.ok(!hasActionWords(o.sentence));
  assert.equal(offHighs({}), undefined);
});
