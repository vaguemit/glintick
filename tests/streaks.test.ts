import { test } from 'node:test';
import assert from 'node:assert/strict';
import { streaks } from '../src/streaks.ts';
import { hasActionWords } from '../src/confluence/narrative.ts';
import type { Candle } from '../src/api.ts';

const series = (closes: number[]): Candle[] => closes.map((c, i) => ({ t: Date.UTC(2024, 0, 1 + i, 10) / 1000, o: c, h: c, l: c, c, v: 0 }));

test('current run, longest runs and what followed', () => {
  // Pattern repeated: three up days then one down day; ends on two up days.
  const closes: number[] = [100];
  for (let k = 0; k < 10; k++) for (const d of [1, 1, 1, -1]) closes.push(closes[closes.length - 1] + d);
  closes.push(closes[closes.length - 1] + 1, closes[closes.length - 1] + 2);
  const s = streaks(series(closes))!;
  assert.deepEqual(s.current, { dir: 'up', length: 2 });
  assert.equal(s.longestUp.length, 3);
  assert.equal(s.longestDown.length, 1);
  // Every past run reached 2 ups and was always followed by a third up.
  assert.equal(s.after!.cases, 10);
  assert.equal(s.after!.nextUpShare, 1);
  assert.match(s.sentence, /^It has closed higher 2 sessions in a row\. In this history that happened 10 times before; the next session was up 100% of the time \(average \+\d\.\d\d%\), too few cases to lean on\./);
  assert.ok(!hasActionWords(s.sentence));
});

test('a single day is not a run', () => {
  const closes = Array.from({ length: 40 }, (_, i) => 100 + (i % 2));
  const s = streaks(series(closes))!;
  assert.equal(s.current.length, 1);
  assert.equal(s.after, undefined);
  assert.match(s.sentence, /^No run going/);
});

test('needs a month of history', () => {
  assert.equal(streaks(series([1, 2, 3])), undefined);
});
