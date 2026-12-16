import { test } from 'node:test';
import assert from 'node:assert/strict';
import { volCone } from '../src/volCone.ts';
import type { Candle } from '../src/api.ts';

/** Alternating ±m daily log moves: realised daily volatility is m (sample sd ≈ m). */
function alternating(moves: number[]): Candle[] {
  let c = 100;
  const out: Candle[] = [{ t: 0, o: c, h: c, l: c, c, v: 0 }];
  moves.forEach((m, i) => {
    c *= Math.exp(i % 2 ? m : -m);
    out.push({ t: (i + 1) * 86_400, o: c, h: c, l: c, c, v: 0 });
  });
  return out;
}

test('vol cone: a calm stretch after a wild one sits at the bottom of the cone', () => {
  const cone = volCone(alternating([...Array(400).fill(0.02), ...Array(100).fill(0.005)]));
  const r20 = cone.rows.find((r) => r.window === 20)!;
  assert.ok(Math.abs(r20.now - 0.005 * Math.sqrt(252) * 100) < 0.3, `now ${r20.now}`);
  assert.ok(r20.percentile <= 25);
  assert.ok(r20.min <= r20.p25 && r20.p25 <= r20.median && r20.median <= r20.p75 && r20.p75 <= r20.max);
  assert.match(cone.sentence, /^20-day volatility is \d+(\.\d)?% a year, (unusually calm|calmer than usual) for this stock/);
});

test('vol cone: windows need three times their length of history', () => {
  const cone = volCone(alternating(Array(100).fill(0.01)));
  assert.deepEqual(cone.rows.map((r) => r.window), [10, 20]);
  assert.equal(volCone([]).sentence, 'Not enough history to build a volatility cone.');
});
