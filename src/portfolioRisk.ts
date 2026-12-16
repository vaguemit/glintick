// Portfolio risk from today's holdings replayed over the past year: what the combined value would have
// done if these quantities had been held throughout. Volatility, beta to a benchmark, worst and best
// day, and the deepest drawdown. One currency only (INR holdings, or USD holdings), so FX never mixes in.
import type { Candle } from './api';
import { candleDate } from './ruleTest';
import { drawdowns } from './drawdown';

export type Holding = { symbol: string; qty: number };
export type PortfolioRisk = {
  sessions: number;
  volPct: number;
  beta?: number;
  worstDay: { date: string; pct: number };
  bestDay: { date: string; pct: number };
  maxDrawdownPct: number;
  currentDrawdownPct: number;
  /** Each holding's share of the day-to-day swings (sums to ~100). */
  riskShare: { symbol: string; pct: number }[];
  sentence: string;
};

export function portfolioRisk(holdings: Holding[], series: Record<string, Candle[]>, benchmark?: Candle[]): PortfolioRisk | undefined {
  const live = holdings.filter((h) => h.qty > 0 && (series[h.symbol]?.length ?? 0) > 1);
  if (!live.length) return undefined;
  const maps = live.map((h) => new Map(series[h.symbol].map((c) => [candleDate(c.t), c.c])));
  // Only dates every holding traded on, so a missing bar never looks like a crash.
  const dates = [...maps[0].keys()].filter((d) => maps.every((m) => m.has(d))).sort();
  if (dates.length < 30) return undefined;
  const value = dates.map((d) => live.reduce((a, h, k) => a + h.qty * maps[k].get(d)!, 0));
  const rets: number[] = [];
  for (let i = 1; i < value.length; i++) rets.push((value[i] / value[i - 1] - 1) * 100);
  const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
  const sd = Math.sqrt(rets.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, rets.length - 1));

  let worst = 0, best = 0;
  rets.forEach((r, i) => {
    if (r < rets[worst]) worst = i;
    if (r > rets[best]) best = i;
  });

  let beta: number | undefined;
  if (benchmark?.length) {
    const bm = new Map(benchmark.map((c) => [candleDate(c.t), c.c]));
    const pairs: [number, number][] = [];
    for (let i = 1; i < dates.length; i++) {
      const a = bm.get(dates[i]), b = bm.get(dates[i - 1]);
      if (a && b) pairs.push([rets[i - 1], (a / b - 1) * 100]);
    }
    if (pairs.length >= 30) {
      const mp = pairs.reduce((s, p) => s + p[0], 0) / pairs.length, mb = pairs.reduce((s, p) => s + p[1], 0) / pairs.length;
      let cov = 0, vb = 0;
      for (const [p, b] of pairs) {
        cov += (p - mp) * (b - mb);
        vb += (b - mb) ** 2;
      }
      if (vb > 0) beta = cov / vb;
    }
  }

  // Risk share: each holding's covariance with the whole portfolio, weighted by its money in it.
  const contrib = live.map((h, k) => {
    let cov = 0;
    for (let i = 1; i < dates.length; i++) {
      const pnl = h.qty * (maps[k].get(dates[i])! - maps[k].get(dates[i - 1])!);
      const total = value[i] - value[i - 1];
      cov += pnl * total;
    }
    return { symbol: h.symbol, c: cov };
  });
  const totalC = contrib.reduce((a, x) => a + x.c, 0) || 1;
  const riskShare = contrib.map((x) => ({ symbol: x.symbol, pct: (x.c / totalC) * 100 })).sort((a, b) => b.pct - a.pct);

  const dd = drawdowns(dates.map((d, i) => ({ t: Date.parse(`${d}T10:00:00Z`) / 1000, o: value[i], h: value[i], l: value[i], c: value[i], v: 0 })))!;
  const volPct = sd * Math.sqrt(252);
  const maxDrawdownPct = Math.min(0, ...dd.underwater.map((u) => u.pct));
  const top = riskShare[0];
  const sentence =
    `Held as they are now over the last ${dates.length} sessions, these holdings would have swung about ${volPct.toFixed(0)}% a year` +
    `${beta != null ? `, moving ${beta.toFixed(2)}× the Nifty 50 on an average day` : ''}. ` +
    `The worst day was ${rets[worst].toFixed(1)}% (${dates[worst + 1]}) and the deepest fall from a peak ${maxDrawdownPct.toFixed(1)}%.` +
    `${live.length > 1 && top ? ` ${top.symbol.replace(/\.(NS|BO)$/, '')} accounts for about ${Math.round(top.pct)}% of the swings.` : ''}`;
  return {
    sessions: dates.length,
    volPct,
    beta,
    worstDay: { date: dates[worst + 1], pct: rets[worst] },
    bestDay: { date: dates[best + 1], pct: rets[best] },
    maxDrawdownPct,
    currentDrawdownPct: dd.current.pct,
    riskShare,
    sentence,
  };
}
