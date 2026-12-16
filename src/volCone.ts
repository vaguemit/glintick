// Volatility cone: today's realised volatility over several windows (10, 20, 60, 120 sessions),
// against the range each window has covered across the available history. Annualised with 252
// trading days. Pure: no network, no clock.
import type { Candle } from './api';

export type ConeRow = {
  window: number;
  /** Annualised realised volatility now, %. */
  now: number;
  min: number;
  p25: number;
  median: number;
  p75: number;
  max: number;
  /** Where `now` sits among past values of this window, 0..100. */
  percentile: number;
};

export type VolCone = { rows: ConeRow[]; sessions: number; sentence: string };

export const CONE_WINDOWS = [10, 20, 60, 120];

const q = (sorted: number[], p: number) => {
  const pos = (sorted.length - 1) * p;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
};
const r1 = (x: number) => Math.round(x * 10) / 10;

export function volCone(candles: Candle[], windows = CONE_WINDOWS): VolCone {
  const closes = candles.map((c) => c.c).filter((c) => Number.isFinite(c) && c > 0);
  const rets = closes.slice(1).map((c, i) => Math.log(c / closes[i]));
  const rows: ConeRow[] = [];
  for (const w of windows) {
    if (rets.length < w * 3) continue;
    // Rolling sums for a fast sample standard deviation of every window.
    const s1 = new Float64Array(rets.length + 1);
    const s2 = new Float64Array(rets.length + 1);
    rets.forEach((r, i) => {
      s1[i + 1] = s1[i] + r;
      s2[i + 1] = s2[i] + r * r;
    });
    const vols: number[] = [];
    for (let end = w; end <= rets.length; end++) {
      const sum = s1[end] - s1[end - w];
      const sq = s2[end] - s2[end - w];
      const v = Math.max(0, (sq - (sum * sum) / w) / (w - 1));
      vols.push(Math.sqrt(v * 252) * 100);
    }
    const now = vols[vols.length - 1];
    const sorted = [...vols].sort((a, b) => a - b);
    const below = sorted.filter((v) => v < now).length;
    rows.push({
      window: w,
      now: r1(now),
      min: r1(sorted[0]),
      p25: r1(q(sorted, 0.25)),
      median: r1(q(sorted, 0.5)),
      p75: r1(q(sorted, 0.75)),
      max: r1(sorted[sorted.length - 1]),
      percentile: Math.round((below / sorted.length) * 100),
    });
  }
  const main = rows.find((r) => r.window === 20) ?? rows[0];
  const word = (p: number) => (p < 20 ? 'unusually calm' : p < 40 ? 'calmer than usual' : p <= 60 ? 'about usual' : p <= 80 ? 'livelier than usual' : 'unusually volatile');
  const sentence = main
    ? `${main.window}-day volatility is ${main.now}% a year, ${word(main.percentile)} for this stock (${main.percentile}th percentile of the last ${rets.length} sessions; typical range ${main.p25}–${main.p75}%).`
    : 'Not enough history to build a volatility cone.';
  return { rows, sessions: rets.length, sentence };
}
