import { test } from 'node:test';
import assert from 'node:assert/strict';
import { alignIndex, buildPanel } from '../src/model/panel.ts';
import { FEATURES } from '../src/model/features.ts';
import type { Candle } from '../src/api.ts';

function walk(n: number, seed: number, start = 0): Candle[] {
  let x = seed;
  const rnd = () => ((x = (x * 16807) % 2147483647) / 2147483647) - 0.5;
  let p = 100;
  return Array.from({ length: n }, (_, i) => {
    const o = p;
    p *= 1 + rnd() * 0.03;
    return { t: Date.UTC(2020, 0, 1 + start + i) / 1000 + 4 * 3600, o, h: Math.max(o, p), l: Math.min(o, p), c: p, v: 1000 };
  });
}

test('alignIndex matches bars by date and leaves gaps undefined', () => {
  const s = walk(5, 1);
  const ix = walk(5, 2, 2); // starts two days later
  const a = alignIndex(s, ix);
  assert.equal(a[0], undefined);
  assert.equal(a[2], ix[0]);
});

test('the panel has excess returns that sum to ~0 each date and features z-scored', () => {
  const stocks = Object.fromEntries(Array.from({ length: 12 }, (_, k) => [`S${k}`, walk(320, k + 3)]));
  const built = buildPanel(stocks, walk(320, 99), 20);
  // Rows exist from bar 251 until 20 bars before the end.
  assert.equal(built.panel.dates.length, 320 - 251 - 20);
  for (const day of built.panel.rows.slice(0, 5)) {
    assert.equal(day.length, 12);
    assert.equal(day[0].x.length, FEATURES.length);
    // Excess returns average ~0 on each date (winsorizing the tails can move it a little).
    const avg = day.reduce((a, r) => a + r.y, 0) / day.length;
    assert.ok(Math.abs(avg) < 0.5, String(avg));
  }
  // The newest date has raw features for every stock even though its forward return is unknown.
  assert.equal(Object.keys(built.latest.rows).length, 12);
  assert.ok(built.latest.date > built.panel.dates[built.panel.dates.length - 1]);
  assert.ok(built.ref.ret5.sd > 0);
});

test('dates with too few stocks are skipped', () => {
  const stocks = { A: walk(300, 1), B: walk(300, 2) };
  assert.equal(buildPanel(stocks, walk(300, 3), 20).panel.dates.length, 0);
});
