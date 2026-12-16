import { test } from 'node:test';
import assert from 'node:assert/strict';
import { drawdowns } from '../src/drawdown.ts';
import { hasActionWords } from '../src/confluence/narrative.ts';
import type { Candle } from '../src/api.ts';

const series = (closes: number[]): Candle[] => closes.map((c, i) => ({ t: Date.UTC(2024, 0, 1 + i, 10) / 1000, o: c, h: c, l: c, c, v: 0 }));

test('one fall and full recovery', () => {
  const d = drawdowns(series([100, 110, 99, 88, 95, 112, 115]))!;
  assert.equal(d.worst.length, 1);
  const e = d.worst[0];
  assert.equal(e.peakDate, '2024-01-02');
  assert.equal(e.troughDate, '2024-01-04');
  assert.equal(e.recoveryDate, '2024-01-06');
  assert.ok(Math.abs(e.depthPct - -20) < 1e-9);
  assert.equal(e.fallDays, 2);
  assert.equal(e.recoverDays, 2);
  assert.equal(d.current.pct, 0);
  assert.match(d.sentence, /^It is at or near its high\. The worst fall in this history was -20\.0% from 2024-01-02, which took 2 trading days to fall and 2 to win back\.$/);
});

test('an open drawdown is reported as current and not recovered', () => {
  const d = drawdowns(series([100, 120, 90, 96]))!;
  assert.equal(d.worst[0].recoveryDate, undefined);
  assert.ok(Math.abs(d.current.pct - -20) < 1e-9);
  assert.equal(d.current.days, 2);
  assert.match(d.sentence, /20\.0% below its 2024-01-02 high, 2 trading days on/);
  assert.match(d.sentence, /has not been won back/);
  assert.ok(!hasActionWords(d.sentence));
});

test('underwater is zero at highs and negative below; small dips are not listed', () => {
  const d = drawdowns(series([100, 98, 101, 102]))!;
  assert.deepEqual(d.underwater.map((u) => Math.round(u.pct * 10) / 10), [0, -2, 0, 0]);
  assert.equal(d.worst.length, 0);
  assert.match(d.sentence, /No fall of 5% or more/);
});

test('worst falls are sorted deepest first and capped', () => {
  const closes = [100, 90, 101, 70, 102, 95, 103, 60, 104, 80, 105, 50, 106];
  const d = drawdowns(series(closes), 3)!;
  assert.deepEqual(d.worst.map((e) => Math.round(e.depthPct)), [-52, -42, -31]);
  assert.equal(drawdowns(series([5])), undefined);
});
