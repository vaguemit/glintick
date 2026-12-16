import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RidgeAccumulator, fitRidge, predict, solve } from '../src/model/ridge.ts';

test('solve handles a small system', () => {
  const x = solve([[2, 1], [1, 3]], [3, 5]);
  assert.ok(Math.abs(x[0] - 0.8) < 1e-9 && Math.abs(x[1] - 1.4) < 1e-9);
});

test('ridge with no penalty recovers exact weights', () => {
  let s = 3;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647) - 0.5;
  const X = Array.from({ length: 200 }, () => [rnd(), rnd(), rnd()]);
  const y = X.map((x) => 0.5 + 2 * x[0] - 1 * x[1] + 0 * x[2]);
  const m = fitRidge(X, y, 0);
  assert.ok(Math.abs(m.intercept - 0.5) < 1e-6);
  assert.ok(Math.abs(m.weights[0] - 2) < 1e-6 && Math.abs(m.weights[1] + 1) < 1e-6 && Math.abs(m.weights[2]) < 1e-6);
  assert.ok(Math.abs(predict(m, [1, 1, 1]) - 1.5) < 1e-6);
});

test('the penalty shrinks weights toward zero but not the intercept', () => {
  const X = Array.from({ length: 100 }, (_, i) => [Math.sin(i), Math.cos(i * 1.3)]);
  const y = X.map((x) => 3 + x[0]);
  const loose = fitRidge(X, y, 0.001);
  const tight = fitRidge(X, y, 10);
  assert.ok(Math.abs(tight.weights[0]) < Math.abs(loose.weights[0]));
  assert.ok(Math.abs(tight.intercept - 3) < 0.2);
});

test('a constant column gets weight 0 instead of breaking the fit', () => {
  const acc = new RidgeAccumulator(2);
  for (let i = 0; i < 50; i++) acc.add([i % 7, 0], (i % 7) * 2);
  const m = acc.fit(0);
  assert.equal(m.weights[1], 0);
  assert.ok(Math.abs(m.weights[0] - 2) < 1e-6);
});
