// Price range simulation: resamples the stock's own past daily moves to show a plausible range
// N trading days ahead. A spread of outcomes from history, not a forecast.
// OWNER: simulation agent. Contract in ./types.ts.
import type { Candle } from '../api';
import type { MonteCarloResult } from './types';

const BLOCK = 5; // consecutive daily returns per resampled block (keeps some volatility clustering)
const MIN_RETURNS = 60;

const clampInt = (v: number | undefined, def: number, lo: number, hi: number): number => {
  const n = typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : def;
  return Math.min(hi, Math.max(lo, n));
};

/** mulberry32: small, fast, seeded PRNG returning floats in [0, 1). */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Linear-interpolated quantile of an ascending-sorted array. */
function quantile(sorted: Float64Array, q: number): number {
  const n = sorted.length;
  if (n === 1) return sorted[0];
  const pos = q * (n - 1);
  const lo = Math.floor(pos);
  const hi = Math.min(n - 1, lo + 1);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

const round = (v: number, dp: number): number => {
  const f = 10 ** dp;
  return Math.round(v * f) / f;
};

/**
 * Block-bootstrap Monte Carlo of the price `days` trading days ahead, built from the stock's own
 * daily log returns over the last `lookbackDays`. Returns null when fewer than 60 usable returns exist.
 */
export function monteCarloRange(candles: Candle[], opts?: { days?: number; paths?: number; lookbackDays?: number; seed?: number; volMatch?: boolean }): MonteCarloResult | null {
  const days = clampInt(opts?.days, 30, 1, 250);
  const paths = clampInt(opts?.paths, 5000, 100, 20000);
  const lookback = clampInt(opts?.lookbackDays, 250, MIN_RETURNS, 5000);
  const seed = typeof opts?.seed === 'number' && Number.isFinite(opts.seed) ? Math.trunc(opts.seed) : 42;

  // Usable closes only (positive, finite), oldest first; keep the last lookback+1.
  const closes: number[] = [];
  for (const k of candles ?? []) {
    const c = k?.c;
    if (typeof c === 'number' && Number.isFinite(c) && c > 0) closes.push(c);
  }
  const recent = closes.slice(-(lookback + 1));
  const n = recent.length - 1;
  if (n < MIN_RETURNS) return null;

  // Returns stored twice back to back so a block can wrap around without a modulo in the hot loop.
  const rets = new Float64Array(n * 2);
  for (let i = 0; i < n; i++) {
    const r = Math.log(recent[i + 1] / recent[i]);
    rets[i] = r;
    rets[i + n] = r;
  }
  const start = recent[n];

  // Volatility-matched draws: only start blocks on days whose trailing 20-day volatility was within
  // ×0.67–×1.5 of today's, so a stressed market is simulated from stressed days (and calm from calm).
  let starts: Int32Array | null = null;
  if (opts?.volMatch && n >= 80) {
    const sd = (from: number, to: number) => {
      let m = 0;
      for (let k = from; k < to; k++) m += rets[k];
      m /= to - from;
      let v = 0;
      for (let k = from; k < to; k++) v += (rets[k] - m) ** 2;
      return Math.sqrt(v / (to - from - 1));
    };
    const now = sd(n - 20, n);
    const pick: number[] = [];
    for (let i = 20; i < n; i++) {
      const v = sd(i - 20, i);
      if (v >= now * 0.67 && v <= now * 1.5) pick.push(i);
    }
    if (pick.length >= 30) starts = Int32Array.from(pick);
  }

  const rand = mulberry32(seed);
  const finals = new Float64Array(paths);
  let above = 0;
  for (let p = 0; p < paths; p++) {
    let sum = 0;
    let left = days;
    while (left > 0) {
      const from = starts ? starts[Math.floor(rand() * starts.length)] : Math.floor(rand() * n);
      const take = left < BLOCK ? left : BLOCK;
      for (let j = 0; j < take; j++) sum += rets[from + j];
      left -= take;
    }
    const f = start * Math.exp(sum);
    finals[p] = f;
    if (f > start) above++;
  }
  finals.sort();

  return {
    days,
    paths,
    lookbackDays: n,
    start: round(start, 2),
    percentiles: {
      p5: round(quantile(finals, 0.05), 2),
      p25: round(quantile(finals, 0.25), 2),
      p50: round(quantile(finals, 0.5), 2),
      p75: round(quantile(finals, 0.75), 2),
      p95: round(quantile(finals, 0.95), 2),
    },
    probAbove: round(above / paths, 3),
    method: 'bootstrap',
    ...(starts ? { volMatched: true } : {}),
    seed,
  };
}

function money(v: number, currency: string): string {
  const code = (currency ?? '').trim().toUpperCase();
  const opts = { minimumFractionDigits: 2, maximumFractionDigits: 2 };
  if (code === 'INR') return `₹${v.toLocaleString('en-IN', opts)}`;
  if (code === 'USD') return `$${v.toLocaleString('en-US', opts)}`;
  const num = v.toLocaleString('en-US', opts);
  return code ? `${num} ${code}` : num;
}

/** One sentence, e.g. "In 90% of 5,000 simulated paths, the price ended between ₹1,180 and ₹1,390 after 30 trading days." */
export function rangeSentence(r: MonteCarloResult, currency: string): string {
  const locale = (currency ?? '').trim().toUpperCase() === 'INR' ? 'en-IN' : 'en-US';
  const paths = r.paths.toLocaleString(locale);
  const dayWord = r.days === 1 ? 'trading day' : 'trading days';
  const higher = Math.round(r.probAbove * 100);
  return (
    `In 90% of ${paths} simulated paths, the price ended between ${money(r.percentiles.p5, currency)} and ${money(r.percentiles.p95, currency)} ` +
    `after ${r.days} ${dayWord} (median ${money(r.percentiles.p50, currency)}; ${higher}% ended higher). ` +
    `Based on the past ${r.lookbackDays} days' moves; a range, not a forecast.`
  );
}
