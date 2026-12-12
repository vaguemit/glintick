import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyRegime, regimeStream } from '../src/confluence/regime.ts';
import type { Candle } from '../src/api.ts';
import type { Regime, RegimeLabel } from '../src/confluence/types.ts';

const DAY = 86_400_000;
const T0 = Date.UTC(2025, 0, 1);

/** Seeded PRNG (mulberry32) so every run sees the same noise. */
function prng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
/** Standard normal draws from a seeded uniform (Box-Muller). */
function normal(seed: number) {
  const u = prng(seed);
  return () => Math.sqrt(-2 * Math.log(u() || 1e-12)) * Math.cos(2 * Math.PI * u());
}

const candlesFrom = (closes: number[]): Candle[] =>
  closes.map((c, i) => ({ t: T0 + i * DAY, o: c, h: c * 1.005, l: c * 0.995, c, v: 1000 }));

/**
 * Random walk of log returns: `drift` per bar, `sd` per bar, with the last `tailBars` using `tailSd`
 * (so the current 20-day volatility can be made low or high against the rest of the history).
 */
function walk(o: { n: number; drift: number; sd: number; tailBars?: number; tailSd?: number; seed?: number }): Candle[] {
  const z = normal(o.seed ?? 7);
  const closes: number[] = [100];
  for (let i = 1; i < o.n; i++) {
    const inTail = o.tailBars != null && i >= o.n - o.tailBars;
    const sd = inTail ? (o.tailSd ?? o.sd) : o.sd;
    closes.push(closes[i - 1] * Math.exp(o.drift + sd * z()));
  }
  return candlesFrom(closes);
}

/** Mean-reverting flat series: i.i.d. noise around 100, quieter in the last `tailBars`. */
function flat(o: { n: number; sd: number; tailBars?: number; tailSd?: number; seed?: number }): Candle[] {
  const z = normal(o.seed ?? 11);
  const closes = Array.from({ length: o.n }, (_, i) => {
    const inTail = o.tailBars != null && i >= o.n - o.tailBars;
    return 100 * (1 + (inTail ? (o.tailSd ?? o.sd) : o.sd) * z());
  });
  return candlesFrom(closes);
}

/** 100 VIX closes spread evenly from 10 to 29.8. */
const vixHistory = Array.from({ length: 100 }, (_, i) => 10 + i * 0.2);

const fakeRegime = (label: RegimeLabel, facts: Regime['facts'] = {}): Regime => ({
  label,
  trend: 'sideways',
  volatility: 'normal',
  description: `A ${label} test regime.`,
  facts,
});

// ------------------------------------------------------------------ trend and labels from price alone

test('regime: steady low-noise rise reads as a calm uptrend with facts filled', () => {
  const r = classifyRegime({ index: walk({ n: 250, drift: 0.0015, sd: 0.008, tailBars: 30, tailSd: 0.003 }), indexLabel: 'Nifty 50' });
  assert.equal(r.trend, 'up');
  assert.equal(r.volatility, 'low');
  assert.equal(r.label, 'calm-uptrend');
  assert.ok(r.facts.indexVs200dPct! > 0);
  assert.ok(r.facts.indexVs50dPct != null);
  assert.ok(r.facts.realizedVol20dPct! > 0);
  assert.ok(r.facts.realizedVolPercentile! < 30);
  assert.equal(r.facts.vix, undefined);
  assert.equal(r.facts.breadthPct, undefined);
  // Rounding: pct to 2 dp, percentile to whole numbers.
  assert.equal(r.facts.indexVs200dPct, Math.round(r.facts.indexVs200dPct! * 100) / 100);
  assert.equal(r.facts.realizedVolPercentile, Math.round(r.facts.realizedVolPercentile!));
  assert.match(r.description, /^Nifty 50 is \d+\.\d% above its 200-day average/);
  assert.match(r.description, /realized volatility is \d+\.\d% annualized, low \(\d+(st|nd|rd|th) percentile/);
});

test('regime: steady fall reads as a calm downtrend', () => {
  const r = classifyRegime({ index: walk({ n: 250, drift: -0.0015, sd: 0.008, tailBars: 30, tailSd: 0.003 }), indexLabel: 'S&P 500' });
  assert.equal(r.trend, 'down');
  assert.equal(r.label, 'calm-downtrend');
  assert.ok(r.facts.indexVs200dPct! < 0);
  assert.match(r.description, /below its 200-day average/);
  assert.match(r.description, /a downtrend/);
});

test('regime: flat noisy series with a quiet tail reads as range-bound', () => {
  const r = classifyRegime({ index: flat({ n: 250, sd: 0.01, tailBars: 30, tailSd: 0.004 }), indexLabel: 'S&P 500' });
  assert.equal(r.trend, 'sideways');
  assert.notEqual(r.volatility, 'high');
  assert.equal(r.label, 'range-bound');
  assert.match(r.description, /no clear trend/);
});

test('regime: a volatility spike at the top of its history is high stress (>= 90th percentile)', () => {
  const r = classifyRegime({ index: flat({ n: 250, sd: 0.004, tailBars: 25, tailSd: 0.03 }), indexLabel: 'S&P 500' });
  assert.equal(r.volatility, 'high');
  assert.ok(r.facts.realizedVolPercentile! >= 90);
  assert.equal(r.label, 'high-stress');
});

test('regime: a realized-volatility spike during an uptrend is a volatile uptrend, not stress', () => {
  const r = classifyRegime({ index: walk({ n: 250, drift: 0.003, sd: 0.005, tailBars: 22, tailSd: 0.025 }), indexLabel: 'S&P 500' });
  assert.equal(r.trend, 'up');
  assert.ok(r.facts.realizedVolPercentile! >= 90);
  assert.equal(r.label, 'volatile-uptrend');
});

// ------------------------------------------------------------------ VIX

test('regime: VIX percentile path gives volatile uptrend / downtrend between the 80th and 90th percentile', () => {
  const up = classifyRegime({ index: walk({ n: 250, drift: 0.0015, sd: 0.008, tailBars: 30, tailSd: 0.003 }), indexLabel: 'Nifty 50', vix: 27, vixHistory });
  assert.equal(up.facts.vixPercentile, 86);
  assert.equal(up.volatility, 'high');
  assert.equal(up.label, 'volatile-uptrend');
  assert.match(up.description, /India VIX 27\.0 is high \(86th percentile of the last 100 sessions\)/);

  const down = classifyRegime({ index: walk({ n: 250, drift: -0.0015, sd: 0.008, tailBars: 30, tailSd: 0.003 }), indexLabel: 'S&P 500', vix: 27, vixHistory });
  assert.equal(down.label, 'volatile-downtrend');
  assert.match(down.description, /^S&P 500 .* VIX 27\.0 is high/);

  const stressed = classifyRegime({ index: walk({ n: 250, drift: 0.0015, sd: 0.008, tailBars: 30, tailSd: 0.003 }), indexLabel: 'S&P 500', vix: 29, vixHistory });
  assert.ok(stressed.facts.vixPercentile! >= 90);
  assert.equal(stressed.label, 'high-stress');

  const calm = classifyRegime({ index: walk({ n: 250, drift: 0.0015, sd: 0.008, tailBars: 30, tailSd: 0.003 }), indexLabel: 'Nifty 50', vix: 12, vixHistory });
  assert.equal(calm.facts.vixPercentile, 11);
  assert.equal(calm.volatility, 'low');
});

test('regime: VIX takes precedence over realized volatility', () => {
  const index = flat({ n: 250, sd: 0.004, tailBars: 25, tailSd: 0.03 }); // realized vol at the top of its range
  const r = classifyRegime({ index, indexLabel: 'Nifty 50', vix: 12 });
  assert.ok(r.facts.realizedVolPercentile! >= 90, 'realized vol is still reported');
  assert.equal(r.volatility, 'low');
  assert.equal(r.label, 'range-bound');
  assert.match(r.description, /India VIX 12\.0 is low \(below 13\)/);
});

test('regime: absolute VIX thresholds for India and the US when no history is given', () => {
  const index = walk({ n: 250, drift: 0.0015, sd: 0.008, tailBars: 30, tailSd: 0.003 });
  const india = (vix: number) => classifyRegime({ index, indexLabel: 'Nifty 50', vix }).volatility;
  const us = (vix: number) => classifyRegime({ index, indexLabel: 'S&P 500', vix }).volatility;
  assert.equal(india(12.8), 'low');
  assert.equal(india(16), 'normal');
  assert.equal(india(21), 'high');
  assert.equal(us(14), 'low');
  assert.equal(us(21), 'normal'); // high for India, normal for the US
  assert.equal(us(26), 'high');
  // Too little VIX history falls back to the absolute bands and leaves no percentile.
  const short = classifyRegime({ index, indexLabel: 'S&P 500', vix: 26, vixHistory: vixHistory.slice(0, 30) });
  assert.equal(short.facts.vixPercentile, undefined);
  assert.equal(short.volatility, 'high');
  assert.equal(short.label, 'volatile-uptrend');
  assert.match(short.description, /VIX 26\.0 is high \(above 25\)/);
  // An extreme absolute level counts as stress.
  assert.equal(classifyRegime({ index, indexLabel: 'S&P 500', vix: 32 }).label, 'high-stress');
});

// ------------------------------------------------------------------ breadth

test('regime: breadth is reported and very weak breadth turns a high-vol sideways market into high stress', () => {
  const index = flat({ n: 250, sd: 0.01, tailBars: 30, tailSd: 0.004 });
  const noBreadth = classifyRegime({ index, indexLabel: 'S&P 500', vix: 27 });
  assert.equal(noBreadth.label, 'range-bound');

  const weak = classifyRegime({ index, indexLabel: 'S&P 500', vix: 27, breadth: { advancing: 80, declining: 420 } });
  assert.equal(weak.facts.breadthPct, 16);
  assert.equal(weak.label, 'high-stress');
  assert.match(weak.description, /16% of members are advancing today/);

  const ok = classifyRegime({ index, indexLabel: 'S&P 500', vix: 27, breadth: { advancing: 2, declining: 1 } });
  assert.equal(ok.facts.breadthPct, 66.67);
  assert.equal(ok.label, 'range-bound');

  // Empty breadth is ignored.
  assert.equal(classifyRegime({ index, indexLabel: 'S&P 500', breadth: { advancing: 0, declining: 0 } }).facts.breadthPct, undefined);
});

// ------------------------------------------------------------------ short history

test('regime: under 200 bars falls back to the 50-day average and says so', () => {
  const r = classifyRegime({ index: walk({ n: 120, drift: 0.003, sd: 0.006 }), indexLabel: 'Nifty 50' });
  assert.equal(r.trend, 'up');
  assert.equal(r.facts.indexVs200dPct, undefined);
  assert.ok(r.facts.indexVs50dPct! > 0);
  assert.match(r.description, /only 120 days of history, so the 50-day average stands in/);
});

test('regime: under 50 bars the trend is sideways and the history is called too short', () => {
  const r = classifyRegime({ index: walk({ n: 30, drift: 0.01, sd: 0.005 }), indexLabel: 'Nifty 50' });
  assert.equal(r.trend, 'sideways');
  assert.equal(r.facts.indexVs50dPct, undefined);
  assert.match(r.description, /Only 30 days of Nifty 50 history, too short to read a trend/);
  assert.ok(r.facts.realizedVol20dPct! > 0, 'realized vol is still measured');
  assert.equal(r.facts.realizedVolPercentile, undefined, 'too few windows for a percentile');

  const empty = classifyRegime({ index: [], indexLabel: 'S&P 500' });
  assert.equal(empty.label, 'range-bound');
  assert.match(empty.description, /Volatility cannot be measured yet/);
});

// ------------------------------------------------------------------ stream

test('regimeStream: null is unavailable and neutral', () => {
  const s = regimeStream(null);
  assert.deepEqual(s, {
    key: 'regime',
    label: 'Market regime',
    direction: 'neutral',
    score: 0,
    reason: 'Not enough index data to read the market regime.',
    available: false,
  });
});

test('regimeStream: base scores and directions by label', () => {
  const expected: [RegimeLabel, number, string][] = [
    ['calm-uptrend', 70, 'bullish'],
    ['volatile-uptrend', 30, 'bullish'],
    ['range-bound', 0, 'neutral'],
    ['calm-downtrend', -50, 'bearish'],
    ['volatile-downtrend', -70, 'bearish'],
    ['high-stress', -85, 'bearish'],
  ];
  for (const [label, score, direction] of expected) {
    const s = regimeStream(fakeRegime(label));
    assert.equal(s.key, 'regime');
    assert.equal(s.label, 'Market regime');
    assert.equal(s.available, true);
    assert.equal(s.score, score, label);
    assert.equal(s.direction, direction, label);
    assert.equal(s.reason, `A ${label} test regime.`);
  }
});

test('regimeStream: breadth adjusts the score by up to 10 points', () => {
  assert.equal(regimeStream(fakeRegime('calm-uptrend', { breadthPct: 70 })).score, 74);
  assert.equal(regimeStream(fakeRegime('calm-uptrend', { breadthPct: 100 })).score, 80);
  assert.equal(regimeStream(fakeRegime('high-stress', { breadthPct: 0 })).score, -95);
  assert.equal(regimeStream(fakeRegime('range-bound', { breadthPct: 80 })).score, 6);
  assert.equal(regimeStream(fakeRegime('range-bound', { breadthPct: 80 })).direction, 'neutral');
  assert.equal(regimeStream(fakeRegime('range-bound', { breadthPct: 52 })).score, 0);
  assert.ok(!Object.is(regimeStream(fakeRegime('range-bound', { breadthPct: 49 })).score, -0));
});

test('regimeStream: evidence carries the facts from a real classification', () => {
  const r = classifyRegime({
    index: walk({ n: 250, drift: 0.0015, sd: 0.008, tailBars: 30, tailSd: 0.003 }),
    indexLabel: 'Nifty 50',
    vix: 12.8,
    vixHistory,
    breadth: { advancing: 35, declining: 15 },
  });
  const s = regimeStream(r);
  assert.equal(s.reason, r.description);
  assert.equal(s.direction, 'bullish');
  assert.equal(s.score, 74);
  const values = (s.evidence ?? []).map((e) => e.value);
  assert.ok(values.includes(r.facts.indexVs200dPct));
  assert.ok(values.includes(12.8));
  assert.ok(values.includes(70));
  assert.ok((s.evidence ?? []).some((e) => e.text === 'Regime: calm uptrend'));
});
