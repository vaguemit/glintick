// Technical indicators computed on-device from OHLCV candles.
import type { Candle } from './api';

export type Series = (number | null)[];

export function sma(values: number[], n: number): Series {
  const out: Series = [];
  let sum = 0;
  values.forEach((v, i) => {
    sum += v;
    if (i >= n) sum -= values[i - n];
    out.push(i >= n - 1 ? sum / n : null);
  });
  return out;
}

export function ema(values: number[], n: number): Series {
  const out: Series = [];
  const k = 2 / (n + 1);
  let prev: number | null = null;
  values.forEach((v, i) => {
    if (i < n - 1) return out.push(null);
    if (prev == null) prev = values.slice(0, n).reduce((a, b) => a + b, 0) / n;
    else prev = v * k + prev * (1 - k);
    out.push(prev);
  });
  return out;
}

/** Wilder's RSI. */
export function rsi(values: number[], n = 14): Series {
  const out: Series = [null];
  let gain = 0;
  let loss = 0;
  for (let i = 1; i < values.length; i++) {
    const d = values[i] - values[i - 1];
    const g = Math.max(d, 0);
    const l = Math.max(-d, 0);
    if (i <= n) {
      gain += g;
      loss += l;
      if (i === n) {
        gain /= n;
        loss /= n;
        out.push(loss === 0 ? 100 : 100 - 100 / (1 + gain / loss));
      } else out.push(null);
    } else {
      gain = (gain * (n - 1) + g) / n;
      loss = (loss * (n - 1) + l) / n;
      out.push(loss === 0 ? 100 : 100 - 100 / (1 + gain / loss));
    }
  }
  return out;
}

export function macd(values: number[], fast = 12, slow = 26, signal = 9) {
  const f = ema(values, fast);
  const s = ema(values, slow);
  const line: Series = values.map((_, i) => (f[i] != null && s[i] != null ? (f[i] as number) - (s[i] as number) : null));
  const start = line.findIndex((v) => v != null);
  const sig: Series = values.map(() => null);
  if (start >= 0) {
    const e = ema(line.slice(start) as number[], signal);
    e.forEach((v, i) => (sig[start + i] = v));
  }
  const hist: Series = line.map((v, i) => (v != null && sig[i] != null ? v - (sig[i] as number) : null));
  return { line, signal: sig, hist };
}

export function bollinger(values: number[], n = 20, k = 2) {
  const mid = sma(values, n);
  const upper: Series = [];
  const lower: Series = [];
  values.forEach((_, i) => {
    const m = mid[i];
    if (m == null) {
      upper.push(null);
      lower.push(null);
      return;
    }
    const win = values.slice(i - n + 1, i + 1);
    const sd = Math.sqrt(win.reduce((a, v) => a + (v - m) ** 2, 0) / n);
    upper.push(m + k * sd);
    lower.push(m - k * sd);
  });
  return { mid, upper, lower };
}

/** Average True Range (Wilder smoothing). */
export function atr(candles: Candle[], n = 14): Series {
  if (!candles.length) return [];
  const tr: number[] = candles.map((c, i) => {
    if (i === 0) return c.h - c.l;
    const prev = candles[i - 1].c;
    return Math.max(c.h - c.l, Math.abs(c.h - prev), Math.abs(c.l - prev));
  });
  const out: Series = [];
  let prevAtr: number | null = null;
  tr.forEach((v, i) => {
    if (i < n - 1) out.push(null);
    else if (i === n - 1) {
      prevAtr = tr.slice(0, n).reduce((a, b) => a + b, 0) / n;
      out.push(prevAtr);
    } else {
      prevAtr = ((prevAtr as number) * (n - 1) + v) / n;
      out.push(prevAtr);
    }
  });
  return out;
}

export const relVolume = (volume?: number, avgVolume?: number) =>
  volume != null && avgVolume != null && avgVolume > 0 ? volume / avgVolume : undefined;

export function trendCross(closes: number[], fast = 50, slow = 200): {
  state: 'above' | 'below' | null;
  recentCross: 'golden' | 'death' | 'none';
} {
  const sf = sma(closes, fast);
  const ss = sma(closes, slow);
  const n = closes.length;
  const fNow = sf[n - 1];
  const sNow = ss[n - 1];
  if (fNow == null || sNow == null) return { state: null, recentCross: 'none' };
  const state = fNow >= sNow ? 'above' : 'below';
  // Detect crossover within the last 3 trading bars
  let recentCross: 'golden' | 'death' | 'none' = 'none';
  for (let i = Math.max(1, n - 3); i < n; i++) {
    const f0 = sf[i - 1];
    const s0 = ss[i - 1];
    const f1 = sf[i];
    const s1 = ss[i];
    if (f0 == null || s0 == null || f1 == null || s1 == null) continue;
    if (f0 <= s0 && f1 > s1) recentCross = 'golden';
    else if (f0 >= s0 && f1 < s1) recentCross = 'death';
  }
  return { state, recentCross };
}

export const last = (s: Series) => {
  for (let i = s.length - 1; i >= 0; i--) if (s[i] != null) return s[i] as number;
  return undefined;
};

/** Annualised volatility of daily log returns. */
export function volatility(closes: number[]) {
  if (closes.length < 3) return undefined;
  const r = closes.slice(1).map((c, i) => Math.log(c / closes[i]));
  const m = r.reduce((a, b) => a + b, 0) / r.length;
  const v = r.reduce((a, b) => a + (b - m) ** 2, 0) / (r.length - 1);
  return Math.sqrt(v * 252) * 100;
}

/** % return over the last `bars` candles. */
export function perf(candles: Candle[], bars: number) {
  if (candles.length <= bars) return undefined;
  const a = candles[candles.length - 1 - bars].c;
  const b = candles[candles.length - 1].c;
  return ((b - a) / a) * 100;
}

export type Signal = { name: string; value: string; verdict: 'Bullish' | 'Bearish' | 'Neutral' };

function computePointsFromValues(input: {
  price: number;
  s50?: number | null;
  s200?: number | null;
  rsi14?: number | null;
  macdHist?: number | null;
  targetMean?: number;
  recMean?: number;
  wk52High?: number;
  wk52Low?: number;
}): { score: number; signals: Signal[] } {
  const sig: Signal[] = [];
  const pts: number[] = [];
  const add = (name: string, value: string, p: number) => {
    pts.push(p);
    sig.push({ name, value, verdict: p > 0.15 ? 'Bullish' : p < -0.15 ? 'Bearish' : 'Neutral' });
  };
  const { price, s50, s200, rsi14, macdHist } = input;
  if (s50) add('Price vs 50-day avg', `${(((price - s50) / s50) * 100).toFixed(1)}%`, Math.max(-1, Math.min(1, ((price - s50) / s50) * 10)));
  if (s200) add('Price vs 200-day avg', `${(((price - s200) / s200) * 100).toFixed(1)}%`, Math.max(-1, Math.min(1, ((price - s200) / s200) * 5)));
  if (s50 && s200) add('50 / 200 trend', s50 > s200 ? 'Golden (50 > 200)' : 'Death (50 < 200)', s50 > s200 ? 0.7 : -0.7);
  if (rsi14 != null) add('RSI (14)', rsi14.toFixed(1), rsi14 > 70 ? -0.5 : rsi14 < 30 ? 0.5 : (rsi14 - 50) / 40);
  if (macdHist != null) add('MACD histogram', macdHist.toFixed(2), macdHist > 0 ? 0.5 : -0.5);
  if (input.targetMean) {
    const up = ((input.targetMean - price) / price) * 100;
    add('Upside to analyst target', `${up.toFixed(1)}%`, Math.max(-1, Math.min(1, up / 20)));
  }
  if (input.recMean) add('Analyst consensus', input.recMean.toFixed(2) + ' / 5', Math.max(-1, Math.min(1, (3 - input.recMean) / 1.5)));
  if (input.wk52High && input.wk52Low && input.wk52High > input.wk52Low) {
    const pos = (price - input.wk52Low) / (input.wk52High - input.wk52Low);
    add('Position in 52-week range', `${(pos * 100).toFixed(0)}%`, (pos - 0.5) * 0.8);
  }
  const avg = pts.length ? pts.reduce((a, b) => a + b, 0) / pts.length : 0;
  return { score: Math.round((avg + 1) * 50), signals: sig };
}

/** A transparent 0-100 score from simple, explainable rules. Not investment advice. */
export function pulseScore(input: {
  price: number;
  closes: number[];
  sma50?: number;
  sma200?: number;
  targetMean?: number;
  recMean?: number; // 1 strong buy .. 5 strong sell
  wk52High?: number;
  wk52Low?: number;
}): { score: number; signals: Signal[] } {
  const s50 = input.sma50 ?? last(sma(input.closes, 50));
  const s200 = input.sma200 ?? last(sma(input.closes, 200));
  const r = last(rsi(input.closes));
  const m = macd(input.closes);
  return computePointsFromValues({
    price: input.price,
    s50,
    s200,
    rsi14: r,
    macdHist: last(m.hist),
    targetMean: input.targetMean,
    recMean: input.recMean,
    wk52High: input.wk52High,
    wk52Low: input.wk52Low,
  });
}

export type BacktestBucket = {
  count: number;
  winRate: number | null;
  avgReturnPct: number | null;
};

/**
 * Historical signal check: measures non-overlapping forward returns when technical Pulse Score
 * enters Bullish (>= 65) or Bearish (<= 35) zones on daily candles.
 */
export function backtestPulseScore(candles: Candle[], holdBars = 20): {
  holdBars: number;
  bullish: BacktestBucket;
  bearish: BacktestBucket;
} {
  const closes = candles.map((c) => c.c);
  const s50 = sma(closes, 50);
  const s200 = sma(closes, 200);
  const r14 = rsi(closes);
  const m = macd(closes);

  const bullRets: number[] = [];
  const bearRets: number[] = [];
  let lastBullIdx = -100;
  let lastBearIdx = -100;
  const start = Math.min(Math.max(50, Math.floor(closes.length * 0.2)), closes.length - holdBars - 1);

  for (let i = start; i < closes.length - holdBars; i++) {
    const price = closes[i];
    if (!(price > 0)) continue;
    const { score } = computePointsFromValues({
      price,
      s50: s50[i],
      s200: s200[i],
      rsi14: r14[i],
      macdHist: m.hist[i],
    });
    const fwd = ((closes[i + holdBars] - price) / price) * 100;
    if (score >= 65 && i - lastBullIdx >= 10) {
      bullRets.push(fwd);
      lastBullIdx = i;
    } else if (score <= 35 && i - lastBearIdx >= 10) {
      bearRets.push(fwd);
      lastBearIdx = i;
    }
  }

  const summarize = (rets: number[], expectUp: boolean): BacktestBucket => {
    if (!rets.length) return { count: 0, winRate: null, avgReturnPct: null };
    const wins = rets.filter((r) => (expectUp ? r > 0 : r < 0)).length;
    const avg = rets.reduce((a, b) => a + b, 0) / rets.length;
    return {
      count: rets.length,
      winRate: (wins / rets.length) * 100,
      avgReturnPct: avg,
    };
  };

  return {
    holdBars,
    bullish: summarize(bullRets, true),
    bearish: summarize(bearRets, false),
  };
}
