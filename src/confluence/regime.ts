// Market regime: is the benchmark index trending, and is the market calm or stressed?
// OWNER: regime agent. Contract in ./types.ts.
// Pure functions over the index's own daily closes (plus VIX and breadth when given). Data only, no advice.
import type { Regime, RegimeInput, RegimeLabel, StreamReading } from './types';
import { sma } from '../indicators';

// ------------------------------------------------------------------ thresholds
/** Bars over which the 50-day average's slope is measured. */
const SLOPE_BARS = 10;
/** 50-day average must move more than this (% over SLOPE_BARS) to count as rising/falling. */
const SLOPE_CLEAR_PCT = 1;
/** In the 50-day fallback (< 200 bars) a smaller move already counts as rising/falling. */
const SLOPE_FALLBACK_PCT = 0.5;
/** 50-day must sit this far (%) from the 200-day before "50 above/below 200" counts. */
const CROSS_MARGIN_PCT = 0.5;
/** Percentile bands for the volatility level. */
const LOW_PCT = 30;
const HIGH_PCT = 80;
/** A volatility percentile at or above this is extreme (part of the high-stress test). */
const STRESS_PCT = 90;
/** Breadth at or below this % advancing is "very negative". */
const WEAK_BREADTH_PCT = 25;
/** At least this many VIX closes before the VIX percentile is used. */
const MIN_VIX_HISTORY = 60;
/** At least this many rolling 20-day windows before the realized-vol percentile is used. */
const MIN_VOL_WINDOWS = 20;
const VOL_WINDOW = 20;

/** Absolute VIX bands when no VIX history is given. `extreme` stands in for the 90th percentile. */
const VIX_BANDS = {
  india: { low: 13, high: 20, extreme: 25 },
  us: { low: 15, high: 25, extreme: 30 },
};
/** Absolute bands for an index's 20-day realized volatility (annualized %) when history is too short for a percentile. */
const REALIZED_BANDS = { low: 12, high: 25, extreme: 35 };

// ------------------------------------------------------------------ helpers
const round = (x: number, dp: number) => {
  const f = 10 ** dp;
  return Math.round(x * f) / f;
};
const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
const pctDiff = (a: number, b: number) => ((a - b) / b) * 100;
const isNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

/** Share (0..100) of `history` at or below `value`. */
function percentileOf(value: number, history: number[]): number {
  if (!history.length) return 50;
  let below = 0;
  for (const h of history) if (h <= value) below++;
  return (below / history.length) * 100;
}

function ordinal(n: number): string {
  const v = n % 100;
  if (v >= 11 && v <= 13) return `${n}th`;
  const d = n % 10;
  return `${n}${d === 1 ? 'st' : d === 2 ? 'nd' : d === 3 ? 'rd' : 'th'}`;
}

const fmt = (x: number, dp = 1) => x.toFixed(dp);

/** Annualized % stdev of each trailing 20-return window, oldest first. */
function rollingVols(closes: number[]): number[] {
  const r: number[] = [];
  for (let i = 1; i < closes.length; i++) r.push(Math.log(closes[i] / closes[i - 1]));
  const out: number[] = [];
  for (let end = VOL_WINDOW; end <= r.length; end++) {
    const w = r.slice(end - VOL_WINDOW, end);
    const m = w.reduce((a, b) => a + b, 0) / w.length;
    const v = w.reduce((a, b) => a + (b - m) ** 2, 0) / (w.length - 1);
    out.push(Math.sqrt(v * 252) * 100);
  }
  return out;
}

const levelFromPct = (p: number): Regime['volatility'] => (p < LOW_PCT ? 'low' : p > HIGH_PCT ? 'high' : 'normal');
const levelFromBands = (x: number, b: { low: number; high: number }): Regime['volatility'] => (x < b.low ? 'low' : x > b.high ? 'high' : 'normal');

function historyPhrase(count: number): string {
  return count >= 200 ? 'the past year' : `the last ${count} sessions`;
}

// ------------------------------------------------------------------ classifyRegime
/**
 * Classifies the market regime from the index's own history (and VIX/breadth when given).
 *
 * Trend (from the index's closes):
 *   - >= 200 bars: up = close above the 200-day AND (50-day above the 200-day by > 0.5%, or the 50-day
 *     rising > 1% over 10 bars); down is the mirror; otherwise sideways.
 *   - 50..199 bars: the 50-day stands in: up = close above the 50-day and the 50-day rising > 0.5%
 *     over (up to) 10 bars; down the mirror; otherwise sideways.
 *   - < 50 bars: sideways, and the description says the history is too short.
 *
 * Volatility: VIX takes precedence over realized volatility when given.
 *   - VIX with >= 60 history values: its percentile in that history.
 *   - VIX without history: absolute bands (India "Nifty"/"Sensex": low < 13, high > 20; US: low < 15, high > 25).
 *   - No VIX: 20-day realized volatility of daily log returns (annualized), and its percentile among all
 *     rolling 20-day windows (needs >= 20 windows, else absolute bands: low < 12%, high > 25%).
 *   - Percentile bands: < 30th low, > 80th high, otherwise normal.
 *
 * Label precedence (first match wins):
 *   1. high-stress: volatility high AND (stress percentile >= 90, or absolute level extreme when there is
 *      no percentile (India VIX >= 25, VIX >= 30, realized >= 35%), or trend not up with breadth <= 25% advancing).
 *      In an UPtrend only the volatility index can signal stress: a jump in the index's own realized
 *      volatility during a rally (big up days count too) reads as a volatile uptrend, not stress.
 *   2. up -> volatile-uptrend if volatility high, else calm-uptrend.
 *   3. down -> volatile-downtrend if volatility high, else calm-downtrend.
 *   4. sideways -> range-bound (including sideways with high but not extreme volatility; the description says so).
 */
export function classifyRegime(input: RegimeInput): Regime {
  const label = input.indexLabel || 'The index';
  const closes = input.index.map((c) => c.c).filter((c) => isNum(c) && c > 0);
  const n = closes.length;
  const close = closes[n - 1];
  const facts: Regime['facts'] = {};

  // ---- trend
  let trend: Regime['trend'] = 'sideways';
  let trendSentence: string;
  if (n < 50) {
    trendSentence = `Only ${n} days of ${label} history, too short to read a trend.`;
  } else {
    const s50 = sma(closes, 50);
    const s50Now = s50[n - 1] as number;
    const k = Math.min(SLOPE_BARS, n - 50);
    const s50Then = k >= 1 ? (s50[n - 1 - k] as number) : undefined;
    const slope = s50Then != null ? pctDiff(s50Now, s50Then) : undefined;
    const vs50 = pctDiff(close, s50Now);
    facts.indexVs50dPct = round(vs50, 2);
    const slopeWord = (limit: number) =>
      slope == null ? 'flat' : slope > limit ? 'rising' : slope < -limit ? 'falling' : 'flat';

    if (n >= 200) {
      const s200Now = sma(closes, 200)[n - 1] as number;
      const vs200 = pctDiff(close, s200Now);
      const cross = pctDiff(s50Now, s200Now);
      facts.indexVs200dPct = round(vs200, 2);
      const rising = slope != null && slope > SLOPE_CLEAR_PCT;
      const falling = slope != null && slope < -SLOPE_CLEAR_PCT;
      if (close > s200Now && (cross > CROSS_MARGIN_PCT || rising)) trend = 'up';
      else if (close < s200Now && (cross < -CROSS_MARGIN_PCT || falling)) trend = 'down';
      const word = slopeWord(SLOPE_CLEAR_PCT);
      trendSentence =
        `${label} is ${fmt(Math.abs(vs200))}% ${vs200 >= 0 ? 'above' : 'below'} its 200-day average ` +
        `and the 50-day average is ${word}${slope != null ? ` (${slope >= 0 ? '+' : ''}${fmt(slope)}% over ${k} days)` : ''}, ` +
        `${trend === 'up' ? 'an uptrend' : trend === 'down' ? 'a downtrend' : 'no clear trend'}.`;
    } else {
      const rising = slope != null && slope > SLOPE_FALLBACK_PCT;
      const falling = slope != null && slope < -SLOPE_FALLBACK_PCT;
      if (close > s50Now && rising) trend = 'up';
      else if (close < s50Now && falling) trend = 'down';
      const word = slopeWord(SLOPE_FALLBACK_PCT);
      trendSentence =
        `${label} is ${fmt(Math.abs(vs50))}% ${vs50 >= 0 ? 'above' : 'below'} its 50-day average, which is ${word} ` +
        `(only ${n} days of history, so the 50-day average stands in for the 200-day), ` +
        `${trend === 'up' ? 'an uptrend' : trend === 'down' ? 'a downtrend' : 'no clear trend'}.`;
    }
  }

  // ---- volatility
  const vols = n >= VOL_WINDOW + 1 ? rollingVols(closes) : [];
  const realized = vols.length ? vols[vols.length - 1] : undefined;
  const realizedPct = realized != null && vols.length >= MIN_VOL_WINDOWS ? percentileOf(realized, vols) : undefined;
  if (realized != null) facts.realizedVol20dPct = round(realized, 2);
  if (realizedPct != null) facts.realizedVolPercentile = round(realizedPct, 0);

  const isIndia = /nifty|sensex|india/i.test(label);
  const vixName = isIndia ? 'India VIX' : 'VIX';
  const bands = isIndia ? VIX_BANDS.india : VIX_BANDS.us;
  let volatility: Regime['volatility'] = 'normal';
  /** Percentile behind the volatility level, if any (for the high-stress test). */
  let stressPct: number | undefined;
  /** Absolute level is extreme (used when there is no percentile). */
  let extreme = false;
  let volSentence: string;

  if (isNum(input.vix)) {
    const vix = input.vix;
    facts.vix = round(vix, 2);
    const hist = (input.vixHistory ?? []).filter((v) => isNum(v) && v > 0);
    if (hist.length >= MIN_VIX_HISTORY) {
      const p = percentileOf(vix, hist);
      facts.vixPercentile = round(p, 0);
      stressPct = p;
      volatility = levelFromPct(p);
      volSentence = `${vixName} ${fmt(vix)} is ${volatility} (${ordinal(round(p, 0))} percentile of ${historyPhrase(hist.length)})`;
    } else {
      volatility = levelFromBands(vix, bands);
      extreme = vix >= bands.extreme;
      const range =
        volatility === 'low' ? `below ${bands.low}` : volatility === 'high' ? `above ${bands.high}` : `between ${bands.low} and ${bands.high}`;
      volSentence = `${vixName} ${fmt(vix)} is ${volatility} (${range})`;
    }
  } else if (realized != null) {
    if (realizedPct != null) {
      stressPct = realizedPct;
      volatility = levelFromPct(realizedPct);
      volSentence =
        `20-day realized volatility is ${fmt(realized)}% annualized, ${volatility} ` +
        `(${ordinal(round(realizedPct, 0))} percentile of ${historyPhrase(vols.length + VOL_WINDOW)})`;
    } else {
      volatility = levelFromBands(realized, REALIZED_BANDS);
      extreme = realized >= REALIZED_BANDS.extreme;
      volSentence = `20-day realized volatility is ${fmt(realized)}% annualized, ${volatility} for an index`;
    }
  } else {
    volSentence = 'Volatility cannot be measured yet';
  }

  // ---- breadth
  const b = input.breadth;
  if (b && isNum(b.advancing) && isNum(b.declining) && b.advancing + b.declining > 0) {
    facts.breadthPct = round((b.advancing / (b.advancing + b.declining)) * 100, 2);
    volSentence += `; ${fmt(facts.breadthPct, 0)}% of members are advancing today`;
  }

  // ---- label (precedence documented above)
  const veryWeakBreadth = facts.breadthPct != null && facts.breadthPct <= WEAK_BREADTH_PCT;
  const extremeVol = stressPct != null ? stressPct >= STRESS_PCT : extreme;
  let regimeLabel: RegimeLabel;
  const stressed = trend === 'up' ? facts.vix != null && extremeVol : extremeVol || veryWeakBreadth;
  if (volatility === 'high' && stressed) regimeLabel = 'high-stress';
  else if (trend === 'up') regimeLabel = volatility === 'high' ? 'volatile-uptrend' : 'calm-uptrend';
  else if (trend === 'down') regimeLabel = volatility === 'high' ? 'volatile-downtrend' : 'calm-downtrend';
  else regimeLabel = 'range-bound';

  return { label: regimeLabel, trend, volatility, description: `${trendSentence} ${volSentence}.`, facts };
}

// ------------------------------------------------------------------ regimeStream
const BASE_SCORE: Record<RegimeLabel, number> = {
  'calm-uptrend': 70,
  'volatile-uptrend': 30,
  'range-bound': 0,
  'calm-downtrend': -50,
  'volatile-downtrend': -70,
  'high-stress': -85,
};

const signed = (x: number) => `${x >= 0 ? '+' : ''}${x.toFixed(2)}%`;

/** The regime as a Confluence stream: up/calm reads bullish, down/stressed bearish. */
export function regimeStream(regime: Regime | null): StreamReading {
  const base = { key: 'regime' as const, label: 'Market regime' };
  if (!regime) {
    return { ...base, direction: 'neutral', score: 0, reason: 'Not enough index data to read the market regime.', available: false };
  }
  const f = regime.facts;
  let score = BASE_SCORE[regime.label];
  if (f.breadthPct != null) score += clamp((f.breadthPct - 50) / 5, -10, 10);
  score = Math.round(clamp(score, -100, 100));
  // Avoid -0.
  if (score === 0) score = 0;
  const direction = score >= 15 ? 'bullish' : score <= -15 ? 'bearish' : 'neutral';

  const evidence: NonNullable<StreamReading['evidence']> = [{ text: `Regime: ${regime.label.replace(/-/g, ' ')}` }];
  if (f.indexVs200dPct != null) evidence.push({ text: `Index vs 200-day average: ${signed(f.indexVs200dPct)}`, value: f.indexVs200dPct });
  if (f.indexVs50dPct != null) evidence.push({ text: `Index vs 50-day average: ${signed(f.indexVs50dPct)}`, value: f.indexVs50dPct });
  if (f.vix != null) {
    const p = f.vixPercentile != null ? ` (${ordinal(f.vixPercentile)} percentile)` : '';
    evidence.push({ text: `Volatility index: ${f.vix.toFixed(2)}${p}`, value: f.vix });
  }
  if (f.realizedVol20dPct != null) {
    const p = f.realizedVolPercentile != null ? ` (${ordinal(f.realizedVolPercentile)} percentile)` : '';
    evidence.push({ text: `20-day realized volatility: ${f.realizedVol20dPct.toFixed(2)}% annualized${p}`, value: f.realizedVol20dPct });
  }
  if (f.breadthPct != null) evidence.push({ text: `Breadth: ${f.breadthPct.toFixed(0)}% of members advancing`, value: f.breadthPct });

  return { ...base, direction, score, reason: regime.description, available: true, evidence };
}
