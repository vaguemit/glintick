import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FEATURES, MIN_BARS, featuresAt, zScoreAgainst, zScoreCross } from '../src/model/features.ts';
import type { Candle } from '../src/api.ts';

function walk(n: number, seed: number, drift = 0): Candle[] {
  let x = seed;
  const rnd = () => ((x = (x * 16807) % 2147483647) / 2147483647) - 0.5;
  let p = 100;
  return Array.from({ length: n }, (_, i) => {
    const o = p;
    p = p * (1 + drift + rnd() * 0.03);
    return { t: 1_600_000_000 + i * 86400, o, h: Math.max(o, p) * 1.005, l: Math.min(o, p) * 0.995, c: p, v: 1000 + i };
  });
}

test('features need a year of history', () => {
  const cs = walk(300, 7);
  const idx = walk(300, 11);
  assert.equal(featuresAt(cs, MIN_BARS - 2, idx), undefined);
  const row = featuresAt(cs, MIN_BARS - 1, idx);
  assert.ok(row);
  for (const k of FEATURES) assert.ok(Number.isFinite(row![k]), k);
});

test('features use no bar after i', () => {
  const cs = walk(320, 5);
  const idx = walk(320, 9);
  const a = featuresAt(cs, 280, idx)!;
  // Change every later bar wildly: the row for bar 280 must not move.
  const later = cs.map((c, i) => (i > 280 ? { ...c, c: c.c * 3, h: c.h * 3, l: c.l * 3, v: 1e9 } : c));
  const laterIdx = idx.map((c, i) => (i > 280 ? { ...c, c: c.c * 0.2 } : c));
  assert.deepEqual(featuresAt(later, 280, laterIdx), a);
});

test('a stock that tracks the index has beta near 1 and no relative strength', () => {
  const cs = walk(300, 3);
  const row = featuresAt(cs, 299, cs)!;
  assert.ok(Math.abs(row.beta63 - 1) < 1e-9);
  assert.ok(Math.abs(row.relStr21) < 1e-9);
});

test('a rising stock reads above its averages with high RSI', () => {
  const cs = walk(300, 13, 0.004);
  const row = featuresAt(cs, 299, cs)!;
  assert.ok(row.dist200 > 0);
  assert.ok(row.mom6_1 > 0);
  assert.ok(row.rsi14 > 50);
});

test('cross-sectional z-scores centre each feature and clip at 3', () => {
  const idx = walk(300, 1);
  const rows = [3, 5, 7, 9, 17].map((s) => featuresAt(walk(300, s), 299, idx)!);
  const z = zScoreCross(rows);
  for (const k of FEATURES) {
    const m = z.reduce((a, r) => a + r[k], 0) / z.length;
    assert.ok(Math.abs(m) < 1e-9 || z.some((r) => Math.abs(r[k]) === 3), k);
    for (const r of z) assert.ok(Math.abs(r[k]) <= 3);
  }
  const ref = Object.fromEntries(FEATURES.map((k) => [k, { mean: 0, sd: 0 }])) as Parameters<typeof zScoreAgainst>[1];
  assert.equal(zScoreAgainst(rows[0], ref).ret5, 0);
});
