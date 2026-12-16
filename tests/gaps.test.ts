import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gapStats } from '../src/gaps.ts';
import { hasActionWords } from '../src/confluence/narrative.ts';
import type { Candle } from '../src/api.ts';

const day = (i: number, o: number, h: number, l: number, c: number): Candle => ({ t: Date.UTC(2024, 0, 1 + i, 10) / 1000, o, h, l, c, v: 0 });
const flat = (n: number, start = 0): Candle[] => Array.from({ length: n }, (_, i) => day(start + i, 100, 100.5, 99.5, 100));

test('gaps up and down are counted, with fills and follow-through', () => {
  const cs = [
    ...flat(20),
    day(20, 103, 104, 99.8, 103.5), // up 3%, filled (low reached 100), closed above open
    day(21, 101, 102, 100.5, 100.8), // down 2.4% from 103.5; high 102 never reached 103.5, so not filled; closed below open
    day(22, 100.9, 101, 100.6, 100.8), // tiny gap: ignored
  ];
  const g = gapStats(cs)!;
  assert.equal(g.up.count, 1);
  assert.equal(g.down.count, 1);
  assert.equal(g.up.filledShare, 1);
  assert.equal(g.down.filledShare, 0);
  assert.equal(g.up.closedBeyondOpenShare, 1);
  assert.equal(g.down.closedBeyondOpenShare, 1);
  assert.equal(g.last, undefined);
  assert.equal(g.days, 22);
});

test('the latest session gap is reported', () => {
  const cs = [...flat(25), day(25, 95, 99, 94, 96)];
  const g = gapStats(cs)!;
  assert.ok(g.last && Math.abs(g.last.pct - -5) < 1e-9 && !g.last.filled);
});

test('few gaps get a short sentence; wording stays neutral', () => {
  const g = gapStats(flat(30))!;
  assert.match(g.sentence, /rarely opened 1% or more/);
  assert.ok(!hasActionWords(g.sentence));
  assert.equal(gapStats(flat(10)), undefined);
});

test('many gaps get the full sentence', () => {
  const cs: Candle[] = [day(0, 100, 100, 100, 100)];
  for (let i = 1; i < 40; i++) {
    const prev = cs[i - 1].c;
    const o = i % 2 ? prev * 1.02 : prev * 0.98;
    cs.push(day(i, o, Math.max(o, prev) + 0.1, Math.min(o, prev) - 0.1, o));
  }
  const g = gapStats(cs)!;
  assert.match(g.sentence, /opened 1% or more higher 20 times and lower 19 times\. Gaps up were filled the same day 100% of the time, gaps down 100%\./);
});
