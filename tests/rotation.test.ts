import { test } from 'node:test';
import assert from 'node:assert/strict';
import { alignCloses, quadrantOf, rotationSentence, sectorRotation } from '../src/rotation.ts';
import type { Candle } from '../src/api.ts';

const T0 = Date.UTC(2026, 0, 1, 3, 45) / 1000;
/** n daily bars following f(i). */
const series = (n: number, f: (i: number) => number): Candle[] => Array.from({ length: n }, (_, i) => ({ t: T0 + i * 86_400, o: f(i), h: f(i), l: f(i), c: f(i), v: 0 }));

test('rotation: quadrants from trend and momentum', () => {
  assert.equal(quadrantOf(2, 1), 'leading');
  assert.equal(quadrantOf(2, -1), 'weakening');
  assert.equal(quadrantOf(-2, -1), 'lagging');
  assert.equal(quadrantOf(-2, 1), 'improving');
});

test('rotation: a sector steadily beating a flat benchmark is leading', () => {
  const bench = series(120, () => 1000);
  const sector = series(120, (i) => 100 * 1.003 ** i);
  const r = sectorRotation('^CNXIT', 'NIFTY IT', sector, bench)!;
  assert.equal(r.quadrant, 'leading');
  assert.ok(r.trend > 0 && r.momentum > 0);
  assert.ok(Math.abs(r.momentum - (1.003 ** 10 - 1) * 100) < 0.01);
  assert.equal(r.benchReturn20, 0);
  assert.equal(r.tail.length, 10);
  assert.equal(r.tail.at(-1)!.date, r.asOf);
  assert.match(rotationSentence(r, 'Nifty 50'), /^NIFTY IT is leading: outperforming and still gaining against the Nifty 50/);
});

test('rotation: a sector that ran up and then turned down is weakening', () => {
  const bench = series(120, () => 1000);
  const sector = series(120, (i) => (i < 110 ? 100 * 1.004 ** i : 100 * 1.004 ** 110 * 0.995 ** (i - 110)));
  assert.equal(sectorRotation('^CNXAUTO', 'NIFTY AUTO', sector, bench)!.quadrant, 'weakening');
});

test('rotation: only shared dates count; too little history gives null', () => {
  const bench = series(30, () => 1000);
  const sector = series(30, (i) => 100 + i);
  assert.equal(sectorRotation('x', 'X', sector, bench), null);
  const { dates } = alignCloses(series(5, () => 1), series(3, () => 1));
  assert.equal(dates.length, 3);
});
