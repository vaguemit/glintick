import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rangeCalibration } from '../src/confluence/calibration.ts';
import type { Candle } from '../src/api.ts';

/** Seeded PRNG (mulberry32). */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
/** A random walk with i.i.d. daily moves: the bootstrap's own assumption, so it should calibrate well. */
function walk(n: number, vol: number, seed = 3): Candle[] {
  const r = rng(seed);
  let c = 100;
  return Array.from({ length: n }, (_, i) => {
    const z = Math.sqrt(-2 * Math.log(r() || 1e-9)) * Math.cos(2 * Math.PI * r());
    c *= Math.exp(vol * z);
    return { t: i * 86_400, o: c, h: c, l: c, c, v: 0 };
  });
}

test('calibration: a random walk lands inside the 90% band about 90% of the time', () => {
  const c = rangeCalibration(walk(1400, 0.015), { step: 10, paths: 800 })!;
  assert.ok(c.tests > 100);
  assert.ok(c.inside90 > 80 && c.inside90 < 97, `inside90 ${c.inside90}`);
  assert.ok(c.inside50 > 35 && c.inside50 < 65, `inside50 ${c.inside50}`);
  assert.ok(Math.abs(c.inside90 + c.below + c.above - 100) < 0.5);
  assert.match(c.sentence, /^Checked at \d+ past dates: the real price 30 sessions later landed inside the 90% range/);
});

test('calibration: volatility that jumps up after the lookback makes the range too narrow', () => {
  const calm = walk(400, 0.005, 5);
  const wild = walk(600, 0.04, 9).map((k) => ({ ...k, c: (k.c * calm[calm.length - 1].c) / 100, t: k.t + 400 * 86_400 }));
  const c = rangeCalibration([...calm, ...wild], { step: 5, paths: 500 })!;
  assert.ok(c.tests > 10);
  assert.ok(c.inside90 < 85, `a calm lookback should under-cover wild moves (${c.inside90})`);
  assert.match(c.sentence, /too narrow/);
});

test('calibration: too little history gives null', () => {
  assert.equal(rangeCalibration(walk(260, 0.01)), null);
});
