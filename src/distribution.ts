// Distribution of daily returns: how wide, how lopsided, and how fat-tailed compared with a normal
// bell curve. "Fat tails" are the point: big days come far more often than the bell curve says.
import type { Candle } from './api';
import { candleDate } from './ruleTest';

export type ReturnDistribution = {
  days: number;
  meanPct: number;
  sdPct: number;
  skew: number;
  /** Excess kurtosis: 0 for a normal curve, above 0 means fatter tails. */
  kurtosis: number;
  beyond2sd: { share: number; normal: number };
  beyond3sd: { share: number; normal: number };
  bins: { from: number; to: number; count: number; normal: number }[];
  worst: { date: string; pct: number }[];
  best: { date: string; pct: number }[];
  sentence: string;
};

/** Standard normal cumulative distribution (Abramowitz–Stegun 7.1.26, error < 1.5e-7). */
export function normCdf(z: number): number {
  const t = 1 / (1 + 0.3275911 * Math.abs(z) / Math.SQRT2);
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-(z * z) / 2);
  return z >= 0 ? (1 + y) / 2 : (1 - y) / 2;
}

export function returnDistribution(candles: Candle[], binCount = 21): ReturnDistribution | undefined {
  const cs = [...candles].filter((c) => c.c > 0).sort((a, b) => a.t - b.t);
  const rets: { date: string; pct: number }[] = [];
  for (let i = 1; i < cs.length; i++) rets.push({ date: candleDate(cs[i].t), pct: (cs[i].c / cs[i - 1].c - 1) * 100 });
  const n = rets.length;
  if (n < 60) return undefined;
  const xs = rets.map((r) => r.pct);
  const mean = xs.reduce((a, b) => a + b, 0) / n;
  const m2 = xs.reduce((a, b) => a + (b - mean) ** 2, 0) / n;
  const sd = Math.sqrt(m2);
  const m3 = xs.reduce((a, b) => a + (b - mean) ** 3, 0) / n;
  const m4 = xs.reduce((a, b) => a + (b - mean) ** 4, 0) / n;
  const skew = sd > 0 ? m3 / sd ** 3 : 0;
  const kurtosis = sd > 0 ? m4 / sd ** 4 - 3 : 0;
  const share = (k: number) => xs.filter((x) => Math.abs(x - mean) > k * sd).length / n;
  const normalShare = (k: number) => 2 * (1 - normCdf(k));
  // Bins span ±4 sd; the outer bins also hold everything beyond.
  const width = (8 * sd) / binCount;
  const bins = Array.from({ length: binCount }, (_, b) => {
    const from = mean - 4 * sd + b * width, to = from + width;
    const lo = b === 0 ? -Infinity : (from - mean) / sd, hi = b === binCount - 1 ? Infinity : (to - mean) / sd;
    return { from, to, count: 0, normal: n * (normCdf(hi) - normCdf(lo)) };
  });
  for (const x of xs) bins[Math.max(0, Math.min(binCount - 1, Math.floor((x - (mean - 4 * sd)) / width)))].count++;
  const sorted = [...rets].sort((a, b) => a.pct - b.pct);
  const b3 = share(3), n3 = normalShare(3);
  const ratio = n3 > 0 ? b3 / n3 : 0;
  const sentence =
    `Over ${n} sessions the typical daily move was ±${sd.toFixed(2)}%. ` +
    `Moves beyond 3 times that came on ${(b3 * 100).toFixed(1)}% of days, ${ratio >= 1.5 ? `about ${ratio.toFixed(0)} times what a bell curve predicts (${(n3 * 100).toFixed(2)}%)` : `close to a bell curve's ${(n3 * 100).toFixed(2)}%`}. ` +
    `The worst day was ${sorted[0].pct.toFixed(1)}% (${sorted[0].date}), the best +${sorted[n - 1].pct.toFixed(1)}% (${sorted[n - 1].date}).`;
  return {
    days: n, meanPct: mean, sdPct: sd, skew, kurtosis,
    beyond2sd: { share: share(2), normal: normalShare(2) },
    beyond3sd: { share: b3, normal: n3 },
    bins,
    worst: sorted.slice(0, 5),
    best: sorted.slice(-5).reverse(),
    sentence,
  };
}
