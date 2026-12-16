import { test } from 'node:test';
import assert from 'node:assert/strict';
import { monteCarloRange, rangeSentence } from '../src/confluence/montecarlo.ts';
import type { Candle } from '../src/api.ts';
import type { MonteCarloResult } from '../src/confluence/types.ts';

const DAY = 86_400;
const candlesFrom = (closes: number[]): Candle[] => closes.map((c, i) => ({ t: 1_700_000_000 + i * DAY, o: c, h: c, l: c, c, v: 1000 }));

/** Deterministic noisy series: drift per day plus a bounded wobble, so tests don't rely on Math.random. */
function series(len: number, drift: number, wobble: number, start = 100): number[] {
  const out: number[] = [start];
  for (let i = 1; i < len; i++) {
    const noise = Math.sin(i * 1.7) * wobble + Math.cos(i * 0.31) * wobble * 0.5;
    out.push(out[i - 1] * Math.exp(drift + noise));
  }
  return out;
}

const noisy = candlesFrom(series(300, 0, 0.015));

test('montecarlo: same seed gives identical output, a different seed differs', () => {
  const a = monteCarloRange(noisy, { seed: 7 });
  const b = monteCarloRange(noisy, { seed: 7 });
  const c = monteCarloRange(noisy, { seed: 8 });
  assert.ok(a && b && c);
  assert.deepEqual(a, b);
  assert.notDeepEqual(a.percentiles, c.percentiles);
  assert.equal(a.seed, 7);
});

test('montecarlo: defaults are 30 days, 5000 paths, 250-day lookback, seed 42', () => {
  const r = monteCarloRange(noisy)!;
  assert.equal(r.days, 30);
  assert.equal(r.paths, 5000);
  assert.equal(r.lookbackDays, 250);
  assert.equal(r.seed, 42);
  assert.equal(r.method, 'bootstrap');
  assert.equal(r.start, Math.round(noisy.at(-1)!.c * 100) / 100);
});

test('montecarlo: a flat series gives every percentile at the start and probAbove 0', () => {
  const r = monteCarloRange(candlesFrom(Array.from({ length: 200 }, () => 1234.5)))!;
  const { p5, p25, p50, p75, p95 } = r.percentiles;
  for (const v of [p5, p25, p50, p75, p95]) assert.equal(v, 1234.5);
  assert.equal(r.probAbove, 0);
  assert.equal(r.lookbackDays, 199);
});

test('montecarlo: a rising series lifts the median and most paths end higher', () => {
  const r = monteCarloRange(candlesFrom(series(300, 0.004, 0.01)))!;
  assert.ok(r.percentiles.p50 > r.start, `median ${r.percentiles.p50} vs start ${r.start}`);
  assert.ok(r.probAbove > 0.5, `probAbove ${r.probAbove}`);
});

test('montecarlo: a falling series lowers the median', () => {
  const r = monteCarloRange(candlesFrom(series(300, -0.004, 0.01)))!;
  assert.ok(r.percentiles.p50 < r.start);
  assert.ok(r.probAbove < 0.5);
});

test('montecarlo: percentiles are ordered and probAbove is within 0..1 with 3 dp', () => {
  for (const seed of [1, 2, 3, 42, 999]) {
    const r = monteCarloRange(noisy, { seed })!;
    const { p5, p25, p50, p75, p95 } = r.percentiles;
    assert.ok(p5 <= p25 && p25 <= p50 && p50 <= p75 && p75 <= p95, JSON.stringify(r.percentiles));
    assert.ok(p5 < p95, 'a noisy series has a real spread');
    assert.ok(r.probAbove >= 0 && r.probAbove <= 1);
    assert.equal(Math.round(r.probAbove * 1000) / 1000, r.probAbove);
    for (const v of [p5, p25, p50, p75, p95]) assert.equal(Math.round(v * 100) / 100, v);
  }
});

test('montecarlo: fewer than 60 usable returns gives null', () => {
  assert.equal(monteCarloRange([]), null);
  assert.equal(monteCarloRange(candlesFrom(series(60, 0, 0.01))), null); // 59 returns
  assert.ok(monteCarloRange(candlesFrom(series(61, 0, 0.01)))); // 60 returns
});

test('montecarlo: bad closes are skipped, not turned into returns', () => {
  const closes = series(120, 0, 0.01);
  const dirty: number[] = [];
  closes.forEach((c, i) => {
    dirty.push(c);
    if (i % 10 === 5) dirty.push(i % 20 === 5 ? 0 : -3);
  });
  const withNaN = candlesFrom(dirty).concat(candlesFrom([Number.NaN, Number.POSITIVE_INFINITY]));
  withNaN.push(candlesFrom([closes.at(-1)!])[0]);
  const clean = monteCarloRange(candlesFrom(closes.concat(closes.at(-1)!)))!;
  const r = monteCarloRange(withNaN)!;
  assert.ok(r);
  assert.deepEqual(r, clean);
  assert.equal(r.lookbackDays, 120);

  // Too few once the bad closes are gone.
  const mostlyBad = candlesFrom([...series(40, 0, 0.01), ...Array.from({ length: 50 }, () => 0)]);
  assert.equal(monteCarloRange(mostlyBad), null);
});

test('montecarlo: options are clamped and lookback uses only the most recent closes', () => {
  const lo = monteCarloRange(noisy, { days: 0, paths: 5 })!;
  assert.equal(lo.days, 1);
  assert.equal(lo.paths, 100);
  const hi = monteCarloRange(noisy, { days: 9999, paths: 1e9 })!;
  assert.equal(hi.days, 250);
  assert.equal(hi.paths, 20000);
  assert.equal(monteCarloRange(noisy, { lookbackDays: 100 })!.lookbackDays, 100);
  assert.equal(monteCarloRange(noisy, { lookbackDays: 10_000 })!.lookbackDays, 299, 'capped by the data');
  assert.equal(monteCarloRange(noisy, { lookbackDays: 10 })!.lookbackDays, 60, 'below the 60-return minimum is raised');
  // Old history outside the lookback window doesn't matter.
  const oldCrash = candlesFrom([...series(100, -0.05, 0.02, 500), ...series(200, 0, 0.015)]);
  const recentOnly = candlesFrom(series(200, 0, 0.015));
  assert.deepEqual(monteCarloRange(oldCrash, { lookbackDays: 150 }), monteCarloRange(recentOnly, { lookbackDays: 150 }));
});

test('montecarlo: 5000 paths x 30 days runs well under 200 ms', () => {
  monteCarloRange(noisy); // warm up the JIT
  const t0 = performance.now();
  const r = monteCarloRange(noisy, { paths: 5000, days: 30, seed: 11 });
  const ms = performance.now() - t0;
  assert.ok(r);
  assert.ok(ms < 200, `took ${ms.toFixed(1)} ms`);
});

const sample: MonteCarloResult = {
  days: 30,
  paths: 5000,
  lookbackDays: 250,
  start: 1281,
  percentiles: { p5: 1180.4, p25: 1240, p50: 1281, p75: 1330, p95: 1390.1 },
  probAbove: 0.523,
  method: 'bootstrap',
  seed: 42,
};

test('rangeSentence: INR uses ₹ and Indian grouping', () => {
  assert.equal(
    rangeSentence(sample, 'INR'),
    "In 90% of 5,000 simulated paths, the price ended between ₹1,180.40 and ₹1,390.10 after 30 trading days (median ₹1,281.00; 52% ended higher). Based on the past 250 days' moves; a range, not a forecast.",
  );
  const big = { ...sample, percentiles: { ...sample.percentiles, p5: 123456.7, p50: 150000, p95: 1234567.891 } };
  const s = rangeSentence(big, 'INR');
  assert.ok(s.includes('₹1,23,456.70') && s.includes('₹12,34,567.89') && s.includes('₹1,50,000.00'), s);
});

test('rangeSentence: USD uses $ and US grouping, other codes go after the number', () => {
  const r = { ...sample, paths: 20000, days: 1, percentiles: { ...sample.percentiles, p5: 1180.4, p95: 12345.678 } };
  const s = rangeSentence(r, 'USD');
  assert.ok(s.startsWith('In 90% of 20,000 simulated paths, the price ended between $1,180.40 and $12,345.68 after 1 trading day (median $1,281.00'), s);
  const e = rangeSentence(sample, 'EUR');
  assert.ok(e.includes('between 1,180.40 EUR and 1,390.10 EUR'), e);
  assert.ok(e.includes('median 1,281.00 EUR; 52% ended higher'), e);
});

test('rangeSentence works on a real simulation result', () => {
  const r = monteCarloRange(noisy)!;
  const s = rangeSentence(r, 'INR');
  assert.match(s, /^In 90% of 5,000 simulated paths, the price ended between ₹[\d,]+\.\d\d and ₹[\d,]+\.\d\d after 30 trading days \(median ₹[\d,]+\.\d\d; \d+% ended higher\)\. Based on the past 250 days' moves; a range, not a forecast\.$/);
});

test('montecarlo: volatility matching draws from days like today', async () => {
  const { monteCarloRange: mc } = await import('../src/confluence/montecarlo.ts');
  // Seeded normal daily moves: calm ones with 0.3% volatility, wild ones with 3%.
  let seed = 7;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const z = () => Math.sqrt(-2 * Math.log(rand())) * Math.cos(2 * Math.PI * rand());
  const mk = (moves: number[]) => {
    let c = 100;
    return moves.map((m, i) => ({ t: i * 86_400, o: c, h: c, l: c, c: (c *= Math.exp(m)), v: 0 }));
  };
  const calmThenWild = mk([...Array.from({ length: 200 }, () => 0.003 * z()), ...Array.from({ length: 60 }, () => 0.03 * z())]);
  const plain = mc(calmThenWild, { seed: 1 })!;
  const matched = mc(calmThenWild, { seed: 1, volMatch: true })!;
  const width = (r: NonNullable<typeof plain>) => r.percentiles.p95 / r.percentiles.p5;
  assert.equal(matched.volMatched, true);
  assert.equal(plain.volMatched, undefined);
  assert.ok(width(matched) > width(plain) * 1.2, 'a stressed today widens the range');

  const wildThenCalm = mk([...Array.from({ length: 60 }, () => 0.03 * z()), ...Array.from({ length: 200 }, () => 0.003 * z())]);
  assert.ok(width(mc(wildThenCalm, { seed: 1, volMatch: true })!) < width(mc(wildThenCalm, { seed: 1 })!), 'a calm today narrows it');
});
