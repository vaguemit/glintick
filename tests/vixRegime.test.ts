import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sizeVsDirection, vixPercentiles, vixRegime, type VixBucket } from '../src/vixRegime.ts';
import { hasActionWords } from '../src/confluence/narrative.ts';
import type { Candle } from '../src/api.ts';

const day = (i: number, c: number): Candle => ({ t: Date.UTC(2020, 0, 1 + i, 10) / 1000, o: c, h: c, l: c, c, v: 0 });

// VIX cycles between calm and fearful; the index swings much more after fearful days.
function world(n: number) {
  let x = 9;
  const rnd = () => ((x = (x * 16807) % 2147483647) / 2147483647) - 0.5;
  const vix: Candle[] = [], idx: Candle[] = [];
  let p = 100;
  for (let i = 0; i < n; i++) {
    const v = 15 + 8 * Math.sin(i / 40) + rnd();
    vix.push(day(i, v));
    p *= 1 + rnd() * (v / 15) * 0.02;
    idx.push(day(i, p));
  }
  return { idx, vix };
}

test('fearful days are followed by bigger swings, and the current reading is placed', () => {
  const { idx, vix } = world(1200);
  const r = vixRegime(idx, vix)!;
  assert.equal(r.buckets.length, 5);
  assert.ok(r.buckets[4].fwdVolPct > r.buckets[0].fwdVolPct * 1.3, `${r.buckets[4].fwdVolPct} vs ${r.buckets[0].fwdVolPct}`);
  assert.ok(r.current && r.current.bucket >= 0 && r.current.bucket <= 4);
  assert.equal(r.current!.vix, vix[vix.length - 1].c);
  assert.match(r.sentence, /Higher fear has been followed by bigger swings/);
  assert.ok(!hasActionWords(r.sentence));
  // Every known day lands in exactly one bucket.
  const total = r.buckets.reduce((a, b) => a + b.days, 0);
  assert.equal(total, 1200 - 252 - 1 - 20 + 1);
});

test('no lookahead: a day\'s VIX percentile ignores every later day', () => {
  const { vix } = world(800);
  const a = vixPercentiles(vix);
  const later = vix.map((c, i) => (i > 600 ? { ...c, c: c.c * 5 } : c));
  const b = vixPercentiles(later);
  for (const [date, x] of a) {
    const i = vix.findIndex((c) => new Date(c.t * 1000).toISOString().slice(0, 10) === date);
    if (i <= 600) assert.deepEqual(b.get(date), x, date);
  }
  assert.equal(a.size, 800 - 252);
});

test('wording follows the numbers', () => {
  const mk = (vol: number, t: number): VixBucket => ({ label: '', from: 0, to: 20, days: 100, avgFwdPct: 0, upShare: 0.5, fwdVolPct: vol, t });
  assert.match(sizeVsDirection([mk(10, 0), mk(11, 0), mk(12, 0), mk(13, 0), mk(10.5, 0)]), /not changed the size.*did not differ/);
  assert.match(sizeVsDirection([mk(10, 0), mk(11, 2.5), mk(12, 0), mk(13, 0), mk(20, 0)]), /bigger swings.*\(1 did here\)/);
  assert.equal(vixRegime([day(0, 1)], [day(0, 1)]), undefined);
});
