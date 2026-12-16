// Trend, breadth & sector, and global backdrop streams; combining all five into a summary;
// and a historical check of the price-based part of Confluence.
// OWNER: streams agent. Contract in ./types.ts.
// Pure (no network, no clock): data and rule-based readings only, never buy/sell advice.
import type { Candle } from '../api';
import type { StockReport } from '../report';
import { sma } from '../indicators';
import { candleDate } from '../ruleTest';
import type { BreadthInput, Coherence, CoherenceGrade, ConfluenceBacktest, ConfluenceSummary, Direction, GlobalInput, StreamReading } from './types';

// ------------------------------------------------------------------ helpers
const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
/** Integer score in -100..100 (never -0). */
const toScore = (x: number) => Math.round(clamp(x, -100, 100)) || 0;
const directionOf = (score: number): Direction => (score >= 15 ? 'bullish' : score <= -15 ? 'bearish' : 'neutral');
const has = (x: number | undefined | null): x is number => x != null && Number.isFinite(x);
const abs1 = (x: number) => Math.abs(x).toFixed(1);
/** "+1.2" / "−1.9" / "0.0" (typographic minus for display). */
const signed = (x: number, d = 1) => {
  const s = Math.abs(x).toFixed(d);
  if (Number(s) === 0) return (0).toFixed(d);
  return `${x > 0 ? '+' : '−'}${s}`;
};
const r2 = (x: number) => Math.round(x * 100) / 100;
const capFirst = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);
/** "a", "a and b", "a, b and c". */
const joinAnd = (xs: string[]) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);

/** Weighted average of the parts present; null when none. */
function weighted(parts: { score: number; weight: number }[]): number | null {
  const w = parts.reduce((a, p) => a + p.weight, 0);
  return w > 0 ? parts.reduce((a, p) => a + p.score * p.weight, 0) / w : null;
}

function reading(key: StreamReading['key'], label: string, raw: number, reason: string, evidence?: StreamReading['evidence']): StreamReading {
  const score = toScore(raw);
  return { key, label, direction: directionOf(score), score, reason, available: true, ...(evidence?.length ? { evidence } : {}) };
}

function unavailable(key: StreamReading['key'], label: string, reason: string): StreamReading {
  return { key, label, direction: 'neutral', score: 0, reason, available: false };
}

// ------------------------------------------------------------------ trend
/**
 * Weights: trend label ±55 (mixed: position vs the 50-day, 5 points per 1%, capped ±25), MACD ±15,
 * 1-month return 2 points per 1% capped ±10, golden/death cross in the last 3 sessions ±10.
 * An overbought RSI pulls a bullish score 20% toward 0, an oversold RSI a bearish one (stretched).
 */
export function trendStream(report: StockReport | null): StreamReading {
  const key = 'trend';
  const label = 'Trend';
  if (!report) return unavailable(key, label, 'Not enough price history to read the trend.');
  const { trend, momentum, returns } = report;
  const v50 = has(trend.vsSma50Pct) ? trend.vsSma50Pct : undefined;
  const v200 = has(trend.vsSma200Pct) ? trend.vsSma200Pct : undefined;
  if (v50 == null && v200 == null && !momentum.macd && !has(returns.m1)) return unavailable(key, label, 'Not enough price history to read the trend.');

  let score = trend.label === 'uptrend' ? 55 : trend.label === 'downtrend' ? -55 : v50 != null ? clamp(v50 * 5, -25, 25) : 0;
  if (momentum.macd === 'bullish') score += 15;
  if (momentum.macd === 'bearish') score -= 15;
  if (has(returns.m1)) score += clamp(returns.m1 * 2, -10, 10);
  if (trend.recentCross === 'golden') score += 10;
  if (trend.recentCross === 'death') score -= 10;
  const stretched = (score > 0 && momentum.rsiZone === 'overbought') || (score < 0 && momentum.rsiZone === 'oversold');
  if (stretched) score *= 0.8;

  // Reason: "Uptrend: 9.7% above the 50-day and 14.3% above the 200-day average, MACD positive, up 7.8% in a month."
  const lead = trend.label === 'uptrend' ? 'Uptrend' : trend.label === 'downtrend' ? 'Downtrend' : 'Mixed trend';
  const pos = (v: number, n: number) => `${abs1(v)}% ${v >= 0 ? 'above' : 'below'} the ${n}-day`;
  const avgs =
    v50 != null && v200 != null
      ? `${pos(v50, 50)} and ${pos(v200, 200)} average`
      : v50 != null
        ? `${pos(v50, 50)} average`
        : v200 != null
          ? `${pos(v200, 200)} average`
          : 'moving averages not available';
  const bits = [avgs];
  if (momentum.macd) bits.push(`MACD ${momentum.macd === 'bullish' ? 'positive' : 'negative'}`);
  if (has(returns.m1)) bits.push(returns.m1 === 0 ? 'flat over a month' : `${returns.m1 > 0 ? 'up' : 'down'} ${abs1(returns.m1)}% in a month`);
  if (trend.recentCross === 'golden') bits.push('a golden cross in the last 3 sessions');
  if (trend.recentCross === 'death') bits.push('a death cross in the last 3 sessions');
  if (has(momentum.rsi14) && momentum.rsiZone === 'overbought') bits.push(`RSI ${momentum.rsi14.toFixed(0)} is stretched (overbought)`);
  if (has(momentum.rsi14) && momentum.rsiZone === 'oversold') bits.push(`RSI ${momentum.rsi14.toFixed(0)} is stretched (oversold)`);
  const reason = `${lead}: ${bits.join(', ')}.`;

  const evidence: NonNullable<StreamReading['evidence']> = [];
  if (has(momentum.rsi14)) evidence.push({ text: `RSI (14) ${momentum.rsi14.toFixed(1)}${momentum.rsiZone && momentum.rsiZone !== 'neutral' ? ` (${momentum.rsiZone})` : ''}`, value: momentum.rsi14 });
  if (v50 != null) evidence.push({ text: `${signed(v50)}% vs the 50-day average`, value: v50 });
  if (v200 != null) evidence.push({ text: `${signed(v200)}% vs the 200-day average`, value: v200 });
  return reading(key, label, score, reason, evidence);
}

// ------------------------------------------------------------------ breadth & sector
/**
 * Parts (weighted average of those present): breadth share 0.4 (50% advancing = 0, 80% = +100),
 * sector index 0.35 (40 points per 1% day change, plus 4 per 1% vs its 50-day capped ±40),
 * stock vs index today 0.25 (40 points per percentage point of out/under-performance).
 */
export function breadthStream(input: BreadthInput | null): StreamReading {
  const key = 'breadth';
  const label = 'Breadth & sector';
  const none = 'No breadth, sector or relative-strength data today.';
  if (!input) return unavailable(key, label, none);
  const parts: { score: number; weight: number }[] = [];
  const bits: string[] = [];
  const evidence: NonNullable<StreamReading['evidence']> = [];
  const indexLabel = input.indexLabel || 'index';

  const b = input.breadth;
  if (b && has(b.advancing) && has(b.declining) && b.advancing + b.declining > 0) {
    const total = b.advancing + b.declining;
    const share = b.advancing / total;
    parts.push({ score: clamp(((share - 0.5) / 0.3) * 100, -100, 100), weight: 0.4 });
    bits.push(b.advancing >= b.declining ? `${b.advancing} of ${total} ${indexLabel} stocks rose` : `${b.declining} of ${total} ${indexLabel} stocks fell`);
    evidence.push({ text: `${Math.round(share * 100)}% of ${indexLabel} stocks advancing`, value: Math.round(share * 100) });
  }

  const s = input.sector;
  if (s && has(s.changePct)) {
    const trendPart = has(s.vs50dPct) ? clamp(s.vs50dPct * 4, -40, 40) : 0;
    parts.push({ score: clamp(s.changePct * 40 + trendPart, -100, 100), weight: 0.35 });
    bits.push(`${s.label} ${signed(s.changePct)}%${has(s.vs50dPct) ? ` (${abs1(s.vs50dPct)}% ${s.vs50dPct >= 0 ? 'above' : 'below'} its 50-day average)` : ''}`);
    evidence.push({ text: `${s.label} ${signed(s.changePct)}% ${s.lastClose ? 'at the last close' : 'today'}`, value: s.changePct });
  }

  if (has(input.stockChangePct) && has(input.indexChangePct)) {
    const diff = input.stockChangePct - input.indexChangePct;
    parts.push({ score: clamp(diff * 40, -100, 100), weight: 0.25 });
    const d = Math.abs(diff).toFixed(1);
    bits.push(Number(d) === 0 ? `the stock moved in line with the ${indexLabel}` : `the stock did ${d} pt ${diff > 0 ? 'better' : 'worse'} than the ${indexLabel}`);
    evidence.push({ text: `Stock ${signed(input.stockChangePct)}% vs ${indexLabel} ${signed(input.indexChangePct)}%`, value: r2(diff) });
  }

  const score = weighted(parts);
  if (score == null) return unavailable(key, label, none);
  return reading(key, label, score, `${capFirst(bits.join('; '))}.`, evidence);
}

// ------------------------------------------------------------------ global backdrop
type Factor = { name: string; score: number; weight: number; text: string; value: number };

/**
 * Each factor becomes a sub-score (US index and Asia 60 points per 1%; rupee weakening −150 per 1%;
 * crude −20 per 1% for India; US 10-year −6 per bp; dollar index −100 per 1%), each capped ±100.
 * Weights for India: US 0.3, Asia 0.2, rupee 0.2, crude 0.15, 10-year 0.1, dollar 0.05.
 * For US stocks: US 0.55, 10-year 0.2, dollar 0.15, Asia 0.1 (rupee and crude are not read).
 * Weighted average × 1.3, so a broad 1% risk-on day reads clearly bullish.
 */
export function globalStream(input: GlobalInput | null): StreamReading {
  const key = 'global';
  const label = 'Global backdrop';
  const none = 'No global market data available.';
  if (!input) return unavailable(key, label, none);
  const india = input.isIndian;
  const f: Factor[] = [];
  const cap = (x: number) => clamp(x, -100, 100);
  if (has(input.usIndexPct))
    f.push({ name: 'us', score: cap(input.usIndexPct * 60), weight: india ? 0.3 : 0.55, text: `S&P 500 ${signed(input.usIndexPct)}%`, value: input.usIndexPct });
  if (has(input.asiaPct)) f.push({ name: 'asia', score: cap(input.asiaPct * 60), weight: india ? 0.2 : 0.1, text: `Asia ${signed(input.asiaPct)}%`, value: input.asiaPct });
  if (india && has(input.usdinrPct)) {
    const x = input.usdinrPct;
    const t = Number(abs1(x)) === 0 ? 'rupee unchanged' : `rupee ${abs1(x)}% ${x > 0 ? 'weaker' : 'stronger'}`;
    f.push({ name: 'inr', score: cap(-x * 150), weight: 0.2, text: t, value: x });
  }
  if (india && has(input.crudePct)) f.push({ name: 'crude', score: cap(-input.crudePct * 20), weight: 0.15, text: `crude ${signed(input.crudePct)}%`, value: input.crudePct });
  if (has(input.us10yChangeBp)) {
    const bp = input.us10yChangeBp;
    f.push({ name: '10y', score: cap(-bp * 6), weight: india ? 0.1 : 0.2, text: `US 10-year yield ${signed(bp, 0)} bp`, value: bp });
  }
  if (has(input.dollarIndexPct))
    f.push({ name: 'dxy', score: cap(-input.dollarIndexPct * 100), weight: india ? 0.05 : 0.15, text: `dollar index ${signed(input.dollarIndexPct)}%`, value: input.dollarIndexPct });

  const avg = weighted(f);
  if (avg == null) return unavailable(key, label, none);
  // US stocks: lead with the dominant factors (US index, 10-year, dollar), then Asia.
  const order = india ? ['us', 'asia', 'inr', 'crude', '10y', 'dxy'] : ['us', '10y', 'dxy', 'asia'];
  const sorted = [...f].sort((a, b) => order.indexOf(a.name) - order.indexOf(b.name));
  const reason = `${capFirst(sorted.map((x) => x.text).join(', '))}.`;
  return reading(key, label, avg * 1.3, reason, sorted.map((x) => ({ text: capFirst(x.text), value: x.value })));
}

// ------------------------------------------------------------------ coherence
/**
 * How strongly the available streams agree. Net agreement = |Σ score| ÷ Σ |score| (1 when every
 * reading points one way, 0 when they cancel out); the value is that × 100, scaled down when the
 * average strength is under 30 (faint readings can't look "coherent") and when fewer than half the
 * streams lean the leading way (two strong streams with three near zero isn't broad agreement).
 */
export function coherenceOf(streams: StreamReading[]): Coherence {
  const live = streams.filter((s) => s.available);
  if (!live.length) return { value: 0, grade: 'D', strength: 0, agreement: 0, sentence: 'No streams have data.' };
  const scores = live.map((s) => clamp(s.score, -100, 100));
  const pos = scores.filter((x) => x > 0).reduce((a, b) => a + b, 0);
  const neg = -scores.filter((x) => x < 0).reduce((a, b) => a + b, 0);
  const total = pos + neg;
  if (!total) return { value: 0, grade: 'D', strength: 0, agreement: 0, sentence: 'Every reading is flat, so there is nothing to agree on.' };
  const strength = Math.round(total / live.length);
  const net = Math.abs(pos - neg) / total;
  const side = pos >= neg ? 'bullish' : 'bearish';
  const leading = live.filter((s) => s.direction === side).length;
  const majority = Math.ceil(live.length / 2);
  const participation = Math.min(1, leading / majority);
  const value = Math.round(net * 100 * Math.min(1, total / live.length / 30) * participation);
  const agreement = Math.round((Math.max(pos, neg) / total) * 100);
  const grade: CoherenceGrade = value >= 75 ? 'A' : value >= 50 ? 'B' : value >= 25 ? 'C' : 'D';
  let sentence: string;
  if (strength < 15) sentence = `The readings are weak (average strength ${strength} of 100), so their agreement means little.`;
  else if (agreement >= 65 && leading < majority)
    sentence = `${agreement}% of the readings' combined strength leans ${side}, but only ${leading} of ${live.length} streams carry it; the rest are near zero or opposed.`;
  else if (agreement >= 85) sentence = `${agreement}% of the readings' combined strength leans ${side}: they agree closely.`;
  else if (agreement >= 65) sentence = `${agreement}% of the readings' combined strength leans ${side}, with some pulling the other way.`;
  else sentence = `The readings pull in different directions and largely cancel out (${agreement}% leans ${side}).`;
  return { value, grade, strength, agreement, sentence };
}

// ------------------------------------------------------------------ summary
/** Combines stream readings into the summary (unavailable streams excluded). */
export function combineStreams(streams: StreamReading[]): ConfluenceSummary {
  const live = streams.filter((s) => s.available);
  const of = live.length;
  const coherence = coherenceOf(live);
  if (!of) return { score: 50, direction: 'neutral', aligned: 0, of: 0, headline: 'No streams have data.', coherence };
  const bull = live.filter((s) => s.direction === 'bullish');
  const bear = live.filter((s) => s.direction === 'bearish');
  const neutralN = of - bull.length - bear.length;
  const direction: Direction =
    bull.length >= 2 && bull.length > bear.length ? 'bullish' : bear.length >= 2 && bear.length > bull.length ? 'bearish' : 'neutral';
  const aligned = direction === 'bullish' ? bull.length : direction === 'bearish' ? bear.length : Math.max(bull.length, bear.length);
  const mean = live.reduce((a, s) => a + clamp(s.score, -100, 100), 0) / of;
  const score = Math.round(clamp(50 + mean / 2, 0, 100));
  const names = (xs: StreamReading[]) => joinAnd(xs.map((s) => s.label.toLowerCase()));
  const word = (n: number) => (n === 1 ? 'stream' : 'streams');

  let headline: string;
  if (direction !== 'neutral') {
    const side = direction === 'bullish' ? bull : bear;
    headline = `${aligned} of ${of} ${word(of)} lean ${direction}: ${names(side)}.`;
  } else if (!bull.length && !bear.length) {
    headline = of === 1 ? 'The one stream with data reads neutral.' : `All ${of} streams with data read neutral.`;
  } else {
    const parts: string[] = [];
    const list = (xs: StreamReading[]) => xs.map((s) => s.label.toLowerCase()).join(', ');
    if (bull.length) parts.push(`${bull.length} bullish (${list(bull)})`);
    if (bear.length) parts.push(`${bear.length} bearish (${list(bear)})`);
    if (neutralN) parts.push(`${neutralN} neutral`);
    headline = `${bull.length && bear.length ? 'Streams are split' : 'No clear lean'}: ${parts.join(', ')}.`;
  }
  return { score, direction, aligned, of, headline, coherence };
}

// ------------------------------------------------------------------ backtest
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
/** Value at quantile q (0..1) of an unsorted list, linear interpolation. */
function quantile(xs: number[], q: number): number {
  const s = [...xs].sort((a, b) => a - b);
  const pos = (s.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return s[lo] + (s[hi] - s[lo]) * (pos - lo);
}

/**
 * Replays the price-derivable streams (stock trend, index trend/volatility) over past candles and
 * measures forward returns when they agreed bullish, vs the stock's ordinary returns.
 */
export function backtestConfluence(stock: Candle[], index: Candle[], opts?: { minAligned?: number; horizonDays?: number }): ConfluenceBacktest {
  const minAligned = clamp(Math.round(opts?.minAligned ?? 3), 1, 3);
  const horizonDays = Math.max(1, Math.round(opts?.horizonDays ?? 20));
  const rule = `price-based confluence: at least ${minAligned} of 3 bullish (stock trend, index trend, calm market)`;
  const empty = (caveat: string): ConfluenceBacktest => ({ rule, horizonDays, signals: 0, avgReturnPct: null, upPct: null, baselineAvgPct: null, baselineUpPct: null, caveat });

  // Align by calendar date (one bar per date, last one wins), oldest first.
  const byDate = (cs: Candle[]) => {
    const m = new Map<string, number>();
    for (const c of [...cs].sort((a, b) => a.t - b.t)) if (has(c.c) && c.c > 0) m.set(candleDate(c.t), c.c);
    return m;
  };
  const sMap = byDate(stock);
  const iMap = byDate(index);
  const dates = [...sMap.keys()].filter((d) => iMap.has(d)).sort();
  const sc = dates.map((d) => sMap.get(d)!);
  const ic = dates.map((d) => iMap.get(d)!);
  const n = dates.length;
  const START = 200;
  if (n < 220) return empty('Not enough history to test.');

  const s50 = sma(sc, 50);
  const s200 = sma(sc, 200);
  const i200 = sma(ic, 200);
  // 20-day realized volatility of the index (std dev of daily log returns), known at the close of day j.
  const vol: (number | null)[] = ic.map((_, j) => {
    if (j < 20) return null;
    const r: number[] = [];
    for (let k = j - 19; k <= j; k++) r.push(Math.log(ic[k] / ic[k - 1]));
    const m = r.reduce((a, b) => a + b, 0) / r.length;
    return Math.sqrt(r.reduce((a, b) => a + (b - m) ** 2, 0) / (r.length - 1));
  });

  const bullishCount = (i: number) => {
    let count = 0;
    const a = s50[i];
    const b = s200[i];
    if (a != null && b != null && sc[i] > a && a > b) count++; // stock trend
    const ib = i200[i];
    if (ib != null && ic[i] > ib) count++; // index trend
    const v = vol[i];
    if (v != null) {
      const past = vol.slice(Math.max(0, i - 251), i + 1).filter((x): x is number => x != null);
      if (past.length >= 20 && v < quantile(past, 0.5)) count++; // calm market
    }
    return count;
  };

  const fwd = (i: number) => ((sc[i + horizonDays] - sc[i]) / sc[i]) * 100;
  const signalReturns: number[] = [];
  const all: number[] = [];
  let prevOn = bullishCount(START - 1) >= minAligned;
  let lastSignal = -Infinity;
  for (let i = START; i + horizonDays < n; i++) {
    const on = bullishCount(i) >= minAligned;
    const r = fwd(i);
    all.push(r);
    if (on && !prevOn && i - lastSignal >= 5) {
      signalReturns.push(r);
      lastSignal = i;
    }
    prevOn = on;
  }
  if (!all.length) return empty('Not enough history to test.');

  const upShare = (xs: number[]) => (xs.length ? Math.round((xs.filter((x) => x > 0).length / xs.length) * 100) : null);
  const sAvg = mean(signalReturns);
  const bAvg = mean(all);
  const k = signalReturns.length;
  return {
    rule,
    horizonDays,
    signals: k,
    avgReturnPct: sAvg == null ? null : r2(sAvg),
    upPct: upShare(signalReturns),
    baselineAvgPct: bAvg == null ? null : r2(bAvg),
    baselineUpPct: upShare(all),
    caveat:
      k === 0
        ? 'No past signals in this period, so there is nothing to compare.'
        : k < 8
        ? `Only ${k} past signal${k === 1 ? '' : 's'}: too few to read much into. Past behaviour does not predict future returns.`
        : 'Past behaviour does not predict future returns.',
  };
}
