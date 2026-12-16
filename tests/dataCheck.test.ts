import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compareCloses } from '../src/dataCheck.ts';
import type { Candle } from '../src/api.ts';

const day = (i: number) => Date.UTC(2026, 11, 1 + i, 3, 45) / 1000;
const bars = (closes: number[]): Candle[] => closes.map((c, i) => ({ t: day(i), o: c, h: c, l: c, c, v: 0 }));

test('data check: identical closes match', () => {
  const a = bars([100, 101, 102, 103, 104]);
  const r = compareCloses(a, a);
  assert.equal(r.verdict, 'match');
  assert.equal(r.overlap, 5);
  assert.equal(r.sentence, 'The last 5 closes match EquityPandit within 0.25%.');
});

test('data check: one stale day is a mismatch, named with its date', () => {
  const ref = bars([100, 101, 102, 103, 104]);
  const yahoo = bars([100, 101, 101, 103, 104]);
  const r = compareCloses(yahoo, ref);
  assert.equal(r.verdict, 'mismatch');
  assert.deepEqual(r.differing.map((d) => d.date), ['2026-12-03']);
  assert.equal(r.sentence, '4 of the last 5 closes match EquityPandit; 1 differ by more than 0.25% (2026-12-03: -0.98%).');
});

test('data check: a steady gap reads as an adjustment, not an error', () => {
  const ref = bars([100, 101, 102, 103, 104]);
  const yahoo = bars([97, 97.97, 98.94, 99.91, 100.88]);
  const r = compareCloses(yahoo, ref);
  assert.equal(r.verdict, 'offset');
  assert.match(r.sentence, /steady 3\.00% on every one of the last 5 days/);
});

test('data check: no shared dates', () => {
  const r = compareCloses(bars([1, 2]), []);
  assert.equal(r.verdict, 'no-overlap');
});

test('data check: several bars on one date count once, using the last', () => {
  const ref = bars([100, 101]);
  const intraday: Candle[] = [...bars([100]), { t: day(1) - 3600, o: 99, h: 99, l: 99, c: 99, v: 0 }, { t: day(1) + 3600, o: 101, h: 101, l: 101, c: 101, v: 0 }];
  const r = compareCloses(intraday, ref);
  assert.equal(r.overlap, 2);
  assert.equal(r.verdict, 'match');
});
