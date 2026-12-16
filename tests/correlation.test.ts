import { test } from 'node:test';
import assert from 'node:assert/strict';
import { correlationMatrix } from '../src/correlation.ts';
import type { Candle } from '../src/api.ts';

const fromMoves = (moves: number[]): Candle[] => {
  let c = 100;
  return [0, ...moves].map((m, i) => ({ t: 1_700_000_000 + i * 86_400, o: (c *= Math.exp(m)), h: c, l: c, c, v: 0 }));
};

test('correlation: twins, opposites and a stranger', () => {
  const base = Array.from({ length: 150 }, (_, i) => Math.sin(i * 1.7) * 0.01);
  const other = Array.from({ length: 150 }, (_, i) => Math.cos(i * 0.31) * 0.01);
  const m = correlationMatrix({ A: fromMoves(base), B: fromMoves(base.map((x) => x * 2)), C: fromMoves(base.map((x) => -x)), D: fromMoves(other) }, { sessions: 120 });
  assert.equal(m.sessions, 120);
  const at = (a: string, b: string) => m.matrix[m.symbols.indexOf(a)][m.symbols.indexOf(b)];
  assert.equal(at('A', 'A'), 1);
  assert.equal(at('A', 'B'), 1);
  assert.equal(at('A', 'C'), -1);
  assert.ok(Math.abs(at('A', 'D')) < 0.3);
  assert.equal(at('B', 'A'), at('A', 'B'), 'symmetric');
  assert.deepEqual(m.most, { a: 'A', b: 'B', r: 1 });
  assert.ok(m.least && m.least.r === -1);
  assert.match(m.sentence, /^Over the last 120 sessions these stocks/);
});

test('correlation: only shared dates count; one stock is not enough', () => {
  const a = fromMoves(Array.from({ length: 60 }, (_, i) => Math.sin(i) * 0.01));
  assert.equal(correlationMatrix({ A: a }).sentence, 'Need at least two stocks with enough shared history.');
  const b = a.slice(30);
  const m = correlationMatrix({ A: a, B: b });
  assert.equal(m.sessions, b.length - 1);
});
