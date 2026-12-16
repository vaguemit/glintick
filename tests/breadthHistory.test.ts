import { test } from 'node:test';
import assert from 'node:assert/strict';
import { breadthHistory } from '../src/breadthHistory.ts';
import type { Candle } from '../src/api.ts';

const series = (n: number, f: (i: number) => number): Candle[] => Array.from({ length: n }, (_, i) => ({ t: 1_700_000_000 + i * 86_400, o: f(i), h: f(i), l: f(i), c: f(i), v: 0 }));

test('breadth history: shares above averages and the advance/decline line', () => {
  const index = series(300, () => 100);
  // 12 rising members and 8 falling ones.
  const members = [...Array.from({ length: 12 }, () => series(300, (i) => 100 + i)), ...Array.from({ length: 8 }, () => series(300, (i) => 400 - i))];
  const h = breadthHistory(members, index, { sessions: 60 });
  assert.equal(h.points.length, 60);
  assert.equal(h.members, 20);
  const last = h.points.at(-1)!;
  assert.equal(last.above50, 60);
  assert.equal(last.above200, 60);
  assert.equal(last.advancing, 12);
  assert.equal(last.declining, 8);
  assert.equal(last.adLine, 60 * 4);
  assert.match(h.sentence, /^60% of members are above their 50-day average and 60% above their 200-day; a month ago it was 60% \(up 0 points\)\. The advance\/decline line is up 240/);
});

test('breadth history: averages need enough bars; too few members reads nothing', () => {
  const index = series(120, () => 100);
  const members = Array.from({ length: 12 }, () => series(120, (i) => 100 + i));
  const last = breadthHistory(members, index).points.at(-1)!;
  assert.equal(last.above50, 100);
  assert.equal(last.above200, null, 'no 200-day average from 120 bars');
  assert.equal(breadthHistory([series(100, () => 1)], index).sentence, 'Not enough member history to read breadth.');
});
