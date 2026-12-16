import test from 'node:test';
import assert from 'node:assert/strict';

import { atr, backtestPulseScore, ema, last, macd, pulseScore, relVolume, rsi, sma, trendCross } from '../src/indicators.ts';
import { calcXirr, computePortfolio, exportPortfolioCsv, parsePortfolioCsv } from '../src/portfolio.ts';
import { alertNeedsCandles, alertPriceTargets, describe, evaluateAlert } from '../src/alertsEngine.ts';
import { bindCacheStorage, cached, invalidateCache } from '../src/cache.ts';
import type { Candle, Snapshot } from '../src/api.ts';

function makeCandles(closes: number[]): Candle[] {
  return closes.map((c, i) => ({
    t: 1_700_000_000 + i * 86400,
    o: c * 0.99,
    h: c * 1.02,
    l: c * 0.98,
    c,
    v: 1_000_000 + i * 1000,
  }));
}

test('indicators: SMA, EMA, RSI, ATR, trendCross, and pulseScore', () => {
  const closes = Array.from({ length: 240 }, (_, i) => 100 + i * 0.5 + (i % 5 === 0 ? -1 : 1));
  const candles = makeCandles(closes);

  const s50 = sma(closes, 50);
  const e20 = ema(closes, 20);
  const r14 = rsi(closes, 14);
  const m = macd(closes);
  const a14 = atr(candles, 14);

  assert.equal(s50[48], null);
  assert.ok(typeof s50[49] === 'number');
  assert.ok(typeof e20[239] === 'number');
  assert.ok((last(r14) ?? 0) > 60 && (last(r14) ?? 0) <= 100);
  assert.ok(typeof last(m.hist) === 'number');
  assert.ok((last(a14) ?? 0) > 0);
  assert.equal(relVolume(3_000_000, 1_500_000), 2);

  const cross = trendCross(closes, 50, 200);
  assert.equal(cross.state, 'above');

  const score = pulseScore({ price: closes[closes.length - 1], closes, wk52High: 230, wk52Low: 95 });
  assert.ok(score.score >= 50 && score.score <= 100);
  assert.ok(score.signals.length >= 4);

  const bt = backtestPulseScore(candles, 20);
  assert.equal(bt.holdBars, 20);
  assert.ok(bt.bullish.count >= 1);
  assert.equal(bt.bullish.winRate, 100);
});

test('portfolio: multi-currency valuation, XIRR, and CSV round-trip', () => {
  const now = Date.parse('2026-12-10T00:00:00Z');
  // 100 invested 1 year ago -> 120 now = ~20% XIRR
  const xirr = calcXirr([
    { amount: -100, dateMs: Date.parse('2025-12-10T00:00:00Z') },
    { amount: 120, dateMs: now },
  ]);
  assert.ok(xirr != null && Math.abs(xirr - 0.2) < 0.01);

  // Same-day trades return null instead of absurd annualized rates
  assert.equal(
    calcXirr([
      { amount: -100, dateMs: now },
      { amount: 110, dateMs: now + 3600 * 1000 },
    ]),
    null,
  );

  const csv = 'symbol,qty,avgCost,buyDate,currency\nRELIANCE.NS,10,2500,2025-12-10,INR\nAAPL,2,200,2025-12-10,USD\nbad,row';
  const parsed = parsePortfolioCsv(csv);
  assert.equal(parsed.lots.length, 2);
  assert.equal(parsed.skipped, 1);
  assert.ok(exportPortfolioCsv(parsed.lots).includes('RELIANCE.NS,10,2500,2025-12-10,INR'));

  const snaps: Record<string, Snapshot> = {
    'RELIANCE.NS': {
      symbol: 'RELIANCE.NS', name: 'Reliance', exchange: 'NSE', currency: 'INR', type: 'EQUITY',
      price: 3000, change: 30, changePct: 1, marketState: 'CLOSED', time: now,
    },
    AAPL: {
      symbol: 'AAPL', name: 'Apple', exchange: 'NASDAQ', currency: 'USD', type: 'EQUITY',
      price: 250, change: 5, changePct: 2, marketState: 'CLOSED', time: now,
    },
  };

  const summary = computePortfolio(parsed.lots, snaps, 85, 'INR', now);
  // RELIANCE = 30,000 INR + AAPL = 500 USD * 85 = 42,500 INR -> 72,500 INR
  assert.equal(summary.totalValue, 72_500);
  // Invested = 25,000 INR + 400 USD * 85 = 34,000 INR -> 59,000 INR
  assert.equal(summary.totalInvested, 59_000);
  assert.equal(summary.totalPnl, 13_500);
  assert.equal(summary.missingFx, false);
  assert.ok(summary.xirr != null && summary.xirr > 0.2);
});

test('alertsEngine: simple, compound AND/OR, technical metrics, cooldown, and chart targets', () => {
  const closes = Array.from({ length: 60 }, (_, i) => 100 - i * 0.8);
  const candles = makeCandles(closes);
  const snap: Snapshot = {
    symbol: 'INFY.NS', name: 'Infosys', exchange: 'NSE', currency: 'INR', type: 'EQUITY',
    price: 52.8, change: -1.2, changePct: -2.2, volume: 3_000_000, avgVolume: 1_500_000,
    marketState: 'REGULAR', time: Date.now(),
  };

  // Compound AND alert: RSI <= 30 AND relVolume >= 1.8x
  const compoundAlert = {
    id: 'a1',
    symbol: 'INFY.NS',
    field: 'rsi14' as const,
    op: 'below' as const,
    value: 30,
    extra: [{ field: 'relVolume' as const, op: 'above' as const, value: 1.8 }],
    logic: 'AND' as const,
    repeatMinutes: 60,
    active: true,
  };

  assert.equal(alertNeedsCandles(compoundAlert), true);
  assert.ok(describe(compoundAlert).includes('RSI (14) ≤ 30 & Rel. volume (x) ≥ 1.8x'));

  const t0 = 1_700_000_000_000;
  const hit = evaluateAlert(compoundAlert, { snapshot: snap, candles }, t0);
  assert.equal(hit.fired, true);
  assert.equal(hit.nextAlert.active, true); // stays active due to repeatMinutes
  assert.equal(hit.nextAlert.firedAt, t0);

  // Within cooldown window -> does not refire
  const duringCooldown = evaluateAlert(hit.nextAlert, { snapshot: snap, candles }, t0 + 10 * 60_000);
  assert.equal(duringCooldown.fired, false);

  // After cooldown window -> fires again
  const afterCooldown = evaluateAlert(hit.nextAlert, { snapshot: snap, candles }, t0 + 61 * 60_000);
  assert.equal(afterCooldown.fired, true);

  // Chart price target extraction ignores technical fields and keeps price fields
  const priceTargets = alertPriceTargets(
    [
      compoundAlert,
      { id: 'a2', symbol: 'INFY.NS', field: 'last', op: 'above', value: 1600, active: true },
      { id: 'a3', symbol: 'INFY.NS', field: 'last', op: 'below', value: 1400, active: false },
    ],
    'INFY.NS',
  );
  assert.deepEqual(priceTargets, [{ price: 1600, label: '≥ 1600', op: 'above' }]);
});

test('cache: TTL deduplication and persistent storage hydration', async () => {
  invalidateCache();
  const store = new Map<string, string>();
  bindCacheStorage({
    getItem: async (k) => store.get(k) ?? null,
    setItem: async (k, v) => {
      store.set(k, v);
    },
  });

  let calls = 0;
  const fetcher = async () => {
    calls++;
    await new Promise((r) => setTimeout(r, 15));
    return { v: calls };
  };

  // Concurrent calls coalesce into 1 fetch
  const [a, b] = await Promise.all([
    cached('k1', 60_000, fetcher, { persist: true }),
    cached('k1', 60_000, fetcher, { persist: true }),
  ]);
  assert.equal(a.v, 1);
  assert.equal(b.v, 1);
  assert.equal(calls, 1);

  // Clear in-memory cache and ensure persistent storage hydrates without calling fetcher
  invalidateCache();
  const c = await cached('k1', 60_000, fetcher, { persist: true });
  assert.equal(c.v, 1);
  assert.equal(calls, 1);
  bindCacheStorage(null);
});

test('storage keys keep their saved names (renaming would strand data on installed phones)', async () => {
  const { KEYS } = await import('../src/storageKeys.ts');
  assert.deepEqual(
    { ...KEYS },
    {
      watchlistLegacy: 'sp.watchlist',
      watchlists: 'sp.watchlists.v2',
      alerts: 'sp.alerts',
      portfolio: 'sp.portfolio.v1',
      onboarded: 'sp.onboarded',
      displayCurrency: 'sp.displayCurrency',
      server: 'sp.server',
      deviceId: 'sp.deviceId',
      cloudMeta: 'sp.cloud.meta',
      widget: 'sp.widget',
      cachePrefix: 'sp.cache.',
    },
  );
});
