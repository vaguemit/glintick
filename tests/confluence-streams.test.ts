import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stockReport } from '../src/report.ts';
import { backtestConfluence, breadthStream, combineStreams, globalStream, trendStream } from '../src/confluence/streams.ts';
import type { Candle, Snapshot } from '../src/api.ts';
import type { StreamReading } from '../src/confluence/types.ts';

const DAY = 86_400_000;
const T0 = Date.UTC(2024, 0, 1);

/** Seeded PRNG (mulberry32) so noisy series are repeatable. */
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
const gauss = (r: () => number) => Math.sqrt(-2 * Math.log(r() || 1e-12)) * Math.cos(2 * Math.PI * r());

const candlesFrom = (closes: number[], t0 = T0): Candle[] => closes.map((c, i) => ({ t: t0 + i * DAY, o: c, h: c * 1.01, l: c * 0.99, c, v: 1000 }));
const snap = (o: Partial<Snapshot>): Snapshot => ({ symbol: 'X.NS', name: 'X Ltd', exchange: 'NSE', currency: 'INR', type: 'EQUITY', price: 100, change: 0, changePct: 0, marketState: 'CLOSED', time: 0, ...o });
const reportFor = (closes: number[]) => stockReport({ snapshot: snap({ price: closes.at(-1)! }), daily: candlesFrom(closes), now: T0 });

const isValid = (s: StreamReading) => {
  assert.ok(Number.isInteger(s.score), `integer score: ${s.score}`);
  assert.ok(s.score >= -100 && s.score <= 100);
  assert.equal(s.direction, s.score >= 15 ? 'bullish' : s.score <= -15 ? 'bearish' : 'neutral');
  assert.ok(s.reason.endsWith('.'));
  assert.ok(!/\b(buy|sell)\b/i.test(s.reason), 'no advice wording');
};

// ------------------------------------------------------------------ trend
test('trend: a steady rise reads bullish, a steady fall bearish, null unavailable', () => {
  const r = rng(1);
  const up = Array.from({ length: 260 }, (_, i) => 100 * Math.exp(0.004 * i + 0.004 * gauss(r)));
  const down = Array.from({ length: 260 }, (_, i) => 300 * Math.exp(-0.004 * i + 0.004 * gauss(r)));

  const bull = trendStream(reportFor(up));
  isValid(bull);
  assert.equal(bull.key, 'trend');
  assert.equal(bull.label, 'Trend');
  assert.equal(bull.available, true);
  assert.equal(bull.direction, 'bullish');
  assert.ok(bull.score >= 35, `score ${bull.score}`);
  assert.match(bull.reason, /^Uptrend: [\d.]+% above the 50-day and [\d.]+% above the 200-day average, MACD (positive|negative), up [\d.]+% in a month/);
  assert.ok(bull.evidence?.some((e) => e.text.startsWith('RSI')));
  assert.ok(bull.evidence?.some((e) => e.text.includes('50-day')));
  assert.ok(bull.evidence?.some((e) => e.text.includes('200-day')));

  const bear = trendStream(reportFor(down));
  isValid(bear);
  assert.equal(bear.direction, 'bearish');
  assert.ok(bear.score <= -35, `score ${bear.score}`);
  assert.match(bear.reason, /^Downtrend: [\d.]+% below the 50-day and [\d.]+% below the 200-day average, MACD (positive|negative), down [\d.]+% in a month/);

  const none = trendStream(null);
  assert.deepEqual(none, { key: 'trend', label: 'Trend', direction: 'neutral', score: 0, reason: 'Not enough price history to read the trend.', available: false });
});

test('trend: overbought RSI pulls a bullish score 20% toward zero', () => {
  const closes = Array.from({ length: 250 }, (_, i) => 100 + i * 0.8);
  const rep = reportFor(closes);
  assert.equal(rep.momentum.rsiZone, 'overbought');
  const stretched = trendStream(rep);
  const calm = trendStream({ ...rep, momentum: { ...rep.momentum, rsiZone: 'neutral' } });
  assert.equal(stretched.score, Math.round(calm.score * 0.8));
  assert.match(stretched.reason, /stretched \(overbought\)/);
});

test('trend: mixed trend scales with the position vs the 50-day', () => {
  const closes = Array.from({ length: 250 }, () => 100);
  const rep = reportFor(closes);
  const mixed = trendStream({
    ...rep,
    trend: { ...rep.trend, label: 'mixed', vsSma50Pct: 2, vsSma200Pct: -3, recentCross: 'none' },
    momentum: { rsi14: 55, rsiZone: 'neutral' },
    returns: {},
  });
  assert.equal(mixed.score, 10);
  assert.equal(mixed.direction, 'neutral');
  assert.match(mixed.reason, /^Mixed trend: 2\.0% above the 50-day and 3\.0% below the 200-day average\.$/);
});

// ------------------------------------------------------------------ breadth & sector
test('breadth: each part alone, all together, and none', () => {
  const b = breadthStream({ breadth: { advancing: 13, declining: 37 }, indexLabel: 'Nifty 50' });
  isValid(b);
  assert.equal(b.key, 'breadth');
  assert.equal(b.label, 'Breadth & sector');
  assert.equal(b.direction, 'bearish');
  assert.equal(b.reason, '37 of 50 Nifty 50 stocks fell.');

  const strong = breadthStream({ breadth: { advancing: 40, declining: 10 }, indexLabel: 'Nifty 50' });
  assert.equal(strong.score, 100);
  const even = breadthStream({ breadth: { advancing: 25, declining: 25 }, indexLabel: 'Nifty 50' });
  assert.equal(even.score, 0);

  const sec = breadthStream({ sector: { label: 'NIFTY IT', changePct: -1.9 }, indexLabel: 'Nifty 50' });
  isValid(sec);
  assert.equal(sec.direction, 'bearish');
  assert.equal(sec.reason, 'NIFTY IT −1.9%.');
  const secTrend = breadthStream({ sector: { label: 'NIFTY IT', changePct: 0.2, vs50dPct: 6 }, indexLabel: 'Nifty 50' });
  assert.ok(secTrend.score > 15, 'a sector well above its 50-day adds to the score');
  assert.match(secTrend.reason, /6\.0% above its 50-day average/);

  const rs = breadthStream({ stockChangePct: 0.5, indexChangePct: -0.5, indexLabel: 'Nifty 50' });
  isValid(rs);
  assert.equal(rs.score, 40);
  assert.equal(rs.reason, 'The stock did 1.0 pt better than the Nifty 50.');

  const all = breadthStream({
    breadth: { advancing: 13, declining: 37 },
    sector: { label: 'NIFTY IT', changePct: -1.9 },
    stockChangePct: -0.4,
    indexChangePct: -1.4,
    indexLabel: 'Nifty 50',
  });
  isValid(all);
  assert.equal(all.reason, '37 of 50 Nifty 50 stocks fell; NIFTY IT −1.9%; the stock did 1.0 pt better than the Nifty 50.');
  // (0.4·−80 + 0.35·−76 + 0.25·40) / 1 = −48.6
  assert.equal(all.score, -49);
  assert.equal(all.evidence?.length, 3);

  for (const x of [breadthStream(null), breadthStream({ indexLabel: 'Nifty 50' }), breadthStream({ stockChangePct: 1, indexLabel: 'Nifty 50' })]) {
    assert.equal(x.available, false);
    assert.equal(x.score, 0);
    assert.equal(x.direction, 'neutral');
  }
});

// ------------------------------------------------------------------ global
test('global: India reads rupee and crude; a broad risk-on day is clearly bullish', () => {
  const g = globalStream({ isIndian: true, usIndexPct: 0.8, asiaPct: 0.4, usdinrPct: 0.2, crudePct: -1.1 });
  isValid(g);
  assert.equal(g.key, 'global');
  assert.equal(g.label, 'Global backdrop');
  assert.equal(g.reason, 'S&P 500 +0.8%, Asia +0.4%, rupee 0.2% weaker, crude −1.1%.');
  assert.equal(g.direction, 'bullish');

  const riskOn = globalStream({ isIndian: true, usIndexPct: 1, asiaPct: 1, usdinrPct: -0.2, crudePct: -1, us10yChangeBp: -3, dollarIndexPct: -0.3 });
  assert.ok(riskOn.score >= 50, `risk-on ${riskOn.score}`);

  const riskOff = globalStream({ isIndian: true, usIndexPct: -1, asiaPct: -1.2, usdinrPct: 0.5, crudePct: 4, us10yChangeBp: 10, dollarIndexPct: 0.6 });
  assert.equal(riskOff.direction, 'bearish');
  assert.ok(riskOff.score <= -50, `risk-off ${riskOff.score}`);

  // Crude spikes hurt India, but are not read for US stocks.
  const crudeIn = globalStream({ isIndian: true, crudePct: 5 });
  assert.equal(crudeIn.direction, 'bearish');
  assert.equal(globalStream({ isIndian: false, crudePct: 5, usdinrPct: 1 }).available, false);
});

test('global: US stocks lead with the US index, then yields and the dollar', () => {
  const g = globalStream({ isIndian: false, asiaPct: 0.4, usIndexPct: 0.8, us10yChangeBp: -3, dollarIndexPct: -0.2, crudePct: 2 });
  isValid(g);
  assert.equal(g.reason, 'S&P 500 +0.8%, US 10-year yield −3 bp, dollar index −0.2%, Asia +0.4%.');
  assert.equal(g.direction, 'bullish');
  const yields = globalStream({ isIndian: false, us10yChangeBp: 15 });
  assert.equal(yields.direction, 'bearish');
  // The same US move weighs more for a US stock than for an Indian one when other factors are flat.
  const us = globalStream({ isIndian: false, usIndexPct: 1, asiaPct: 0 });
  const inr = globalStream({ isIndian: true, usIndexPct: 1, asiaPct: 0 });
  assert.ok(us.score > inr.score);

  for (const x of [globalStream(null), globalStream({ isIndian: true })]) {
    assert.equal(x.available, false);
    assert.equal(x.score, 0);
  }
});

// ------------------------------------------------------------------ combine
const st = (key: StreamReading['key'], label: string, score: number, available = true): StreamReading => ({
  key,
  label,
  score,
  direction: score >= 15 ? 'bullish' : score <= -15 ? 'bearish' : 'neutral',
  reason: 'x.',
  available,
});
const T = (s: number, a?: boolean) => st('trend', 'Trend', s, a);
const N = (s: number, a?: boolean) => st('news', 'News sentiment', s, a);
const R = (s: number, a?: boolean) => st('regime', 'Market regime', s, a);
const B = (s: number, a?: boolean) => st('breadth', 'Breadth & sector', s, a);
const G = (s: number, a?: boolean) => st('global', 'Global backdrop', s, a);

test('combine: bullish majority', () => {
  const s = combineStreams([T(60), N(30), R(40), B(20), G(-20)]);
  assert.equal(s.direction, 'bullish');
  assert.equal(s.aligned, 4);
  assert.equal(s.of, 5);
  assert.equal(s.score, 63); // 50 + 26/2
  assert.equal(s.headline, '4 of 5 streams lean bullish: trend, news sentiment, market regime and breadth & sector.');
});

test('combine: bearish majority', () => {
  const s = combineStreams([T(-60), N(-40), R(0), B(30), G(-50)]);
  assert.equal(s.direction, 'bearish');
  assert.equal(s.aligned, 3);
  assert.equal(s.headline, '3 of 5 streams lean bearish: trend, news sentiment and global backdrop.');
  assert.ok(s.score < 50);
});

test('combine: split, unavailable excluded, and empty', () => {
  const split = combineStreams([T(40), N(-40), R(-30), B(0), G(30)]);
  assert.equal(split.direction, 'neutral');
  assert.equal(split.aligned, 2);
  assert.equal(split.headline, 'Streams are split: 2 bullish (trend, global backdrop), 2 bearish (news sentiment, market regime), 1 neutral.');
  assert.equal(split.score, 50);

  const partial = combineStreams([T(70), N(0, false), R(40), B(0, false), G(5)]);
  assert.equal(partial.of, 3);
  assert.equal(partial.direction, 'bullish');
  assert.equal(partial.aligned, 2);
  assert.equal(partial.headline, '2 of 3 streams lean bullish: trend and market regime.');
  assert.equal(partial.score, Math.round(50 + (70 + 40 + 5) / 3 / 2));

  const one = combineStreams([T(80), N(0), R(5)]);
  assert.equal(one.direction, 'neutral', 'one bullish stream alone is not a lean');
  assert.equal(one.aligned, 1);
  assert.equal(one.headline, 'No clear lean: 1 bullish (trend), 2 neutral.');

  assert.deepEqual(combineStreams([]), {
    score: 50, direction: 'neutral', aligned: 0, of: 0, headline: 'No streams have data.',
    coherence: { value: 0, grade: 'D', strength: 0, agreement: 0, sentence: 'No streams have data.' },
  });
  assert.equal(combineStreams([T(50, false)]).headline, 'No streams have data.');
  assert.equal(combineStreams([T(0), N(5)]).headline, 'All 2 streams with data read neutral.');
});

// ------------------------------------------------------------------ backtest
/** A rising stock and a rising index whose volatility alternates between calm and choppy spells. */
function series(n: number, seed = 7) {
  const r = rng(seed);
  const stock: number[] = [];
  const index: number[] = [];
  let s = 100;
  let x = 10_000;
  for (let i = 0; i < n; i++) {
    const vol = Math.floor(i / 40) % 2 === 0 ? 0.003 : 0.014;
    s *= Math.exp(0.0025 + 0.004 * gauss(r));
    x *= Math.exp(0.001 + vol * gauss(r));
    stock.push(s);
    index.push(x);
  }
  return { stock: candlesFrom(stock), index: candlesFrom(index) };
}

test('backtest: a steady riser gives signals with positive forward returns', () => {
  const { stock, index } = series(520);
  const bt = backtestConfluence(stock, index);
  assert.equal(bt.horizonDays, 20);
  assert.equal(bt.rule, 'price-based confluence: at least 3 of 3 bullish (stock trend, index trend, calm market)');
  assert.ok(bt.signals > 0, `signals ${bt.signals}`);
  assert.ok(bt.avgReturnPct! > 0);
  assert.ok(bt.upPct! >= 0 && bt.upPct! <= 100 && Number.isInteger(bt.upPct));
  assert.ok(bt.baselineAvgPct! > 0);
  assert.ok(Number.isInteger(bt.baselineUpPct));
  assert.equal(bt.avgReturnPct, Math.round(bt.avgReturnPct! * 100) / 100);
  assert.match(bt.caveat, bt.signals < 8 ? /too few/ : /^Past behaviour does not predict future returns\.$/);

  const two = backtestConfluence(stock, index, { minAligned: 2, horizonDays: 10 });
  assert.equal(two.horizonDays, 10);
  assert.match(two.rule, /at least 2 of 3/);
});

test('backtest: too little history gives no signals', () => {
  const { stock, index } = series(180);
  assert.deepEqual(backtestConfluence(stock, index), {
    rule: 'price-based confluence: at least 3 of 3 bullish (stock trend, index trend, calm market)',
    horizonDays: 20,
    signals: 0,
    avgReturnPct: null,
    upPct: null,
    baselineAvgPct: null,
    baselineUpPct: null,
    caveat: 'Not enough history to test.',
  });
  // Plenty of index history doesn't help when the stock's own history is short.
  const long = series(520);
  assert.equal(backtestConfluence(long.stock.slice(-150), long.index).caveat, 'Not enough history to test.');
});

test('backtest: aligns by calendar date (extra index days, seconds vs milliseconds)', () => {
  const { stock, index } = series(560, 11);
  // The stock misses every 7th session (holidays on its exchange); the index has them all.
  const stockGaps = stock.filter((_, i) => i % 7 !== 3);
  const indexMatching = index.filter((_, i) => i % 7 !== 3);
  const a = backtestConfluence(stockGaps, index);
  const b = backtestConfluence(stockGaps, indexMatching);
  assert.deepEqual(a, b);
  assert.ok(a.baselineAvgPct != null);

  // Yahoo timestamps are epoch seconds; mixing units still lines the days up.
  const inSeconds = stockGaps.map((c) => ({ ...c, t: c.t / 1000 }));
  assert.deepEqual(backtestConfluence(inSeconds, index), a);
});
