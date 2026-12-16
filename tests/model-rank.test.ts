import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rankByModel } from '../src/model/rank.ts';
import { FEATURES } from '../src/model/features.ts';
import type { ModelWeights } from '../src/model/reading.ts';
import type { Candle } from '../src/api.ts';

function walk(n: number, seed: number, drift = 0): Candle[] {
  let x = seed;
  const rnd = () => ((x = (x * 16807) % 2147483647) / 2147483647) - 0.5;
  let p = 100;
  return Array.from({ length: n }, (_, i) => {
    const o = p;
    p *= 1 + drift + rnd() * 0.02;
    return { t: Date.UTC(2024, 0, 1 + i) / 1000, o, h: Math.max(o, p), l: Math.min(o, p), c: p, v: 1000 };
  });
}

const momentum: ModelWeights = {
  intercept: 0,
  weights: FEATURES.map((k) => (k === 'mom6_1' ? 1 : 0)),
  ref: { date: '', stats: Object.fromEntries(FEATURES.map((k) => [k, { mean: 0, sd: 10 }])) as ModelWeights['ref']['stats'] },
  horizon: 20,
};

test('ranks follow the model and run 1..n', () => {
  const series: Record<string, Candle[]> = {};
  for (let k = 0; k < 12; k++) series[`S${k}`] = walk(300, k + 2, (k - 6) * 0.0008);
  const r = rankByModel(series, walk(300, 99), momentum);
  assert.equal(r.length, 12);
  assert.deepEqual(r.map((x) => x.rank), Array.from({ length: 12 }, (_, i) => i + 1));
  for (let i = 1; i < r.length; i++) assert.ok(r[i - 1].excessPct >= r[i].excessPct);
  assert.equal(r[0].topDriver, '6-mo momentum');
  // The steepest riser should rank near the top.
  assert.ok(r.findIndex((x) => x.symbol === 'S11') < 3);
});

test('stocks without a year of history are left out; a small set uses the reference', () => {
  const r = rankByModel({ A: walk(300, 3), B: walk(100, 4) }, walk(300, 5), momentum);
  assert.deepEqual(r.map((x) => x.symbol), ['A']);
});
