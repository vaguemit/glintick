import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { stockReport } from '../src/report.ts';
import { testRule } from '../src/ruleTest.ts';
import { checkPlan, positionSize } from '../src/tradeMath.ts';
import { PaperBook } from '../server/paper.ts';
import type { Candle, Snapshot } from '../src/api.ts';

const DAY = 86_400_000;
const T0 = Date.UTC(2025, 0, 1);
/** Candles from a list of closes: high/low 1% around the close, steady volume. */
const candlesFrom = (closes: number[], volume = 1000): Candle[] =>
  closes.map((c, i) => ({ t: T0 + i * DAY, o: c, h: c * 1.01, l: c * 0.99, c, v: volume }));
const snap = (o: Partial<Snapshot>): Snapshot => ({ symbol: 'X.NS', name: 'X Ltd', exchange: 'NSE', currency: 'INR', type: 'EQUITY', price: 100, change: 0, changePct: 0, marketState: 'CLOSED', time: 0, ...o });

test('report: a steady climb reads as an uptrend with overbought RSI and near the 52-week high', () => {
  const closes = Array.from({ length: 250 }, (_, i) => 100 + i * 0.8);
  const price = closes.at(-1)!;
  const r = stockReport({ snapshot: snap({ price, changePct: 0.4, volume: 3000, avgVolume: 1000 }), daily: candlesFrom(closes), now: T0 });
  assert.equal(r.trend.label, 'uptrend');
  assert.equal(r.momentum.rsiZone, 'overbought');
  assert.equal(r.volume.relative, 3);
  assert.ok(r.range52w.fromHighPct! > -3);
  assert.equal(r.levels.source, 'recent-swings');
  assert.ok(r.levels.support! <= price && r.levels.resistance! >= price, 'swing levels bracket the live price');
  assert.ok(r.notes.some((n) => n.startsWith('Uptrend')));
  assert.ok(r.notes.some((n) => n.includes('3.0× the average')));
  assert.ok(r.score.value > 60);
});

test('report: research levels and results date flow through to notes', () => {
  const closes = Array.from({ length: 60 }, () => 100);
  const r = stockReport({
    snapshot: snap({ price: 100 }),
    daily: candlesFrom(closes),
    levels: { support: 95, resistance: 108, stop: 92 },
    summary: { stats: {}, trend: [], earnings: [], annual: [], estimates: [], nextEarnings: (T0 + 5 * DAY) / 1000, targets: { mean: 120, analysts: 12, key: 'buy' } } as never,
    now: T0,
  });
  assert.deepEqual([r.levels.support, r.levels.resistance, r.levels.source], [95, 108, 'technical-research']);
  assert.equal(r.events.daysToEarnings, 5);
  assert.equal(r.analysts.upsidePct, 20);
  assert.ok(r.notes.some((n) => n.startsWith('Results due in 5 days')));
});

test('rule test: fires on the day a condition becomes true, honours cooldown, compares with baseline', () => {
  // Flat at 100 with three one-day 5% drops; each drop recovers the next day.
  const closes = Array.from({ length: 120 }, () => 100);
  for (const i of [30, 32, 80]) closes[i] = 95;
  const res = testRule(candlesFrom(closes), [{ field: 'changePct', op: 'below', value: -3 }], { horizons: [1, 5], cooldownDays: 5 });
  assert.deepEqual(res.hits.map((h) => h.close), [95, 95], 'the drop on day 32 is inside the cooldown');
  assert.equal(res.horizons['1d'].count, 2);
  assert.equal(res.horizons['1d'].avgPct, 5.26); // 95 -> 100
  assert.equal(res.horizons['1d'].upPct, 100);
  assert.ok(res.baseline['1d'].avgPct != null);
  assert.match(res.caveat, /Only 2 past signals/);
});

test('rule test: dates work with Yahoo timestamps in seconds', () => {
  const closes = Array.from({ length: 40 }, () => 100);
  closes[30] = 95;
  const candles = candlesFrom(closes).map((c) => ({ ...c, t: c.t / 1000 }));
  const res = testRule(candles, [{ field: 'changePct', op: 'below', value: -3 }]);
  assert.equal(res.from, '2025-01-01');
  assert.equal(res.hits[0].date, '2025-01-31');
});

test('rule test: AND needs every condition; unsupported fields are reported', () => {
  const closes = Array.from({ length: 60 }, () => 100);
  closes[40] = 95;
  const candles = candlesFrom(closes);
  candles[40].v = 5000; // 5× volume on the drop day
  const both = testRule(candles, [{ field: 'changePct', op: 'below', value: -3 }, { field: 'relVolume', op: 'above', value: 2 }]);
  assert.equal(both.hits.length, 1);
  const neither = testRule(candles, [{ field: 'changePct', op: 'below', value: -3 }, { field: 'relVolume', op: 'above', value: 10 }]);
  assert.equal(neither.hits.length, 0);
  assert.deepEqual(testRule(candles, [{ field: 'pulseScore', op: 'above', value: 50 }]).unsupported, ['pulseScore']);
});

test('position size: risk budget, cash cap, lots, short side and bad input', () => {
  const p = positionSize({ capital: 500_000, riskPct: 1, entry: 1280, stop: 1240 });
  assert.deepEqual([p.side, p.quantity, p.riskAmount], ['long', 125, 5000]);
  assert.deepEqual(p.targets, { r1: 1320, r2: 1360, r3: 1400 });
  // A tight stop would allow more shares than the cash can buy.
  assert.equal(positionSize({ capital: 100_000, riskPct: 2, entry: 1000, stop: 999 }).quantity, 100);
  assert.equal(positionSize({ capital: 1_000_000, riskPct: 1, entry: 100, stop: 95, lotSize: 75 }).quantity, 1950);
  const s = positionSize({ capital: 100_000, riskPct: 1, entry: 50, stop: 52 });
  assert.deepEqual([s.side, s.quantity, s.targets.r2], ['short', 500, 46]);
  assert.throws(() => positionSize({ capital: 1000, riskPct: 1, entry: 100, stop: 105, side: 'long' }), /stop must be below/);
});

test('trade checks flag tight stops, results, poor reward-to-risk and concentration', () => {
  const c = checkPlan({ side: 'long', entry: 100, stop: 99, target: 101, atr: 3, daysToEarnings: 2, pctOfCapital: 40 });
  assert.equal(c.rewardToRisk, 1);
  assert.equal(c.stopInAtr, 0.33);
  const text = c.checks.map((x) => x.text).join(' | ');
  for (const bit of ['Reward-to-risk is 1.00', 'typical daily range', 'Results are due in 2', '40% of your capital']) assert.ok(text.includes(bit), bit);
  assert.match(checkPlan({ side: 'short', entry: 100, stop: 105, target: 110 }).checks[0].text, /wrong side/);
});

test('paper account: buys, sells with realised P&L, refuses overspending and short sales, persists', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gl-paper-'));
  const file = path.join(dir, 'paper.json');
  const book = new PaperBook(file);
  book.order({ symbol: 'TCS.NS', side: 'buy', qty: 10, price: 3000, currency: 'INR' });
  book.order({ symbol: 'TCS.NS', side: 'buy', qty: 10, price: 3200, currency: 'INR' });
  const sell = book.order({ symbol: 'TCS.NS', side: 'sell', qty: 5, price: 3300, currency: 'INR' });
  assert.equal(sell.realized, 1000); // avg 3100
  assert.throws(() => book.order({ symbol: 'TCS.NS', side: 'sell', qty: 50, price: 3300, currency: 'INR' }), /no short selling/);
  assert.throws(() => book.order({ symbol: 'AAPL', side: 'buy', qty: 1000, price: 200, currency: 'USD' }), /You can buy up to 50/);
  assert.throws(() => book.order({ symbol: 'X', side: 'buy', qty: 1.5, price: 10, currency: 'INR' }), /whole number/);

  const again = new PaperBook(file);
  const s = again.summary({ 'TCS.NS': 3400 });
  const inr = s.accounts.find((a) => a.currency === 'INR')!;
  assert.equal(s.positions[0].qty, 15);
  assert.equal(s.positions[0].unrealized, 4500); // (3400 - 3100) × 15
  assert.equal(inr.cash, 1_000_000 - 62_000 + 16_500);
  assert.equal(inr.realized, 1000);
  assert.equal(inr.equity, inr.cash + 15 * 3400);
  again.reset({ INR: 50_000 });
  assert.deepEqual(new PaperBook(file).summary({}).positions, []);
  fs.rmSync(dir, { recursive: true, force: true });
});
