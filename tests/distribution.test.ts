import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normCdf, returnDistribution } from '../src/distribution.ts';
import { hasActionWords } from '../src/confluence/narrative.ts';
import type { Candle } from '../src/api.ts';

function fromReturns(rets: number[]): Candle[] {
  let p = 100;
  const out: Candle[] = [{ t: Date.UTC(2020, 0, 1, 10) / 1000, o: p, h: p, l: p, c: p, v: 0 }];
  rets.forEach((r, i) => {
    p *= 1 + r / 100;
    out.push({ t: Date.UTC(2020, 0, 2 + i, 10) / 1000, o: p, h: p, l: p, c: p, v: 0 });
  });
  return out;
}

// Box–Muller normal draws from a fixed seed.
function normals(n: number, seed = 1): number[] {
  let x = seed;
  const u = () => ((x = (x * 16807) % 2147483647) / 2147483647);
  return Array.from({ length: n }, () => Math.sqrt(-2 * Math.log(u())) * Math.cos(2 * Math.PI * u()));
}

test('normCdf matches known values', () => {
  assert.ok(Math.abs(normCdf(0) - 0.5) < 1e-7);
  assert.ok(Math.abs(normCdf(1.96) - 0.975) < 1e-4);
  assert.ok(Math.abs(2 * (1 - normCdf(3)) - 0.0027) < 1e-4);
});

test('bell-curve returns look like a bell curve', () => {
  const d = returnDistribution(fromReturns(normals(4000).map((z) => z * 1)))!;
  assert.ok(Math.abs(d.sdPct - 1) < 0.08, String(d.sdPct));
  assert.ok(Math.abs(d.kurtosis) < 0.4, String(d.kurtosis));
  assert.ok(Math.abs(d.beyond2sd.share - d.beyond2sd.normal) < 0.015);
  assert.equal(d.bins.reduce((a, b) => a + b.count, 0), 4000);
  assert.ok(Math.abs(d.bins.reduce((a, b) => a + b.normal, 0) - 4000) < 1e-6);
});

test('fat tails are flagged against the bell curve', () => {
  const z = normals(3000, 7).map((v, i) => (i % 100 === 0 ? v * 8 : v));
  const d = returnDistribution(fromReturns(z))!;
  assert.ok(d.kurtosis > 3);
  assert.ok(d.beyond3sd.share > d.beyond3sd.normal * 1.5);
  assert.match(d.sentence, /times what a bell curve predicts/);
  assert.ok(!hasActionWords(d.sentence));
  assert.ok(d.worst[0].pct <= d.worst[4].pct && d.best[0].pct >= d.best[4].pct);
});

test('short histories are refused', () => {
  assert.equal(returnDistribution(fromReturns([1, 2, 3])), undefined);
});
