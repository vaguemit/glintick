// A data-only stock report: trend, momentum, volatility, volume, range, returns, levels,
// valuation, analyst views and upcoming results, plus plain-language notes on what stands out.
// Pure (no network), so the MCP server and the app can both use it and it's unit-tested.
// Facts and rule-based readings only: no buy/sell recommendations.
import type { Candle, Insights, Snapshot, Summary } from './api';
import { atr, last, macd, perf, pulseScore, rsi, sma, trendCross, volatility, type Signal } from './indicators';

export type StockReport = {
  symbol: string;
  name: string;
  currency: string;
  price: number;
  changePct: number;
  trend: {
    label: 'uptrend' | 'downtrend' | 'mixed';
    vsSma20Pct?: number;
    vsSma50Pct?: number;
    vsSma200Pct?: number;
    sma50vs200: 'above' | 'below' | null;
    recentCross: 'golden' | 'death' | 'none';
  };
  momentum: { rsi14?: number; rsiZone?: 'overbought' | 'oversold' | 'neutral'; macdHist?: number; macd?: 'bullish' | 'bearish' };
  volatility: { atr14?: number; atrPct?: number; annualVolPct?: number };
  volume: { today?: number; average?: number; relative?: number };
  range52w: { high?: number; low?: number; positionPct?: number; fromHighPct?: number };
  returns: { w1?: number; m1?: number; m3?: number; m6?: number; y1?: number };
  levels: { support?: number; resistance?: number; stop?: number; source: 'technical-research' | 'recent-swings' };
  valuation: { pe?: number; forwardPe?: number; priceToBook?: number; dividendYieldPct?: number; marketCap?: number };
  analysts: { targetMean?: number; upsidePct?: number; count?: number; consensus?: string };
  events: { nextEarnings?: string; daysToEarnings?: number };
  score: { value: number; signals: Signal[] };
  notes: string[];
};

const pct = (a: number | undefined, b: number | undefined) => (a != null && b ? ((a - b) / b) * 100 : undefined);
const round = (n: number | undefined, d = 2) => (n == null || !Number.isFinite(n) ? undefined : Math.round(n * 10 ** d) / 10 ** d);

export function stockReport(input: {
  snapshot: Snapshot;
  daily: Candle[];
  summary?: Summary | null;
  levels?: Pick<Insights, 'support' | 'resistance' | 'stop'> | null;
  now?: number;
}): StockReport {
  const { snapshot: s, daily, summary } = input;
  const now = input.now ?? Date.now();
  const closes = daily.map((c) => c.c);
  const price = s.price;
  const s20 = last(sma(closes, 20));
  const s50 = s.sma50 ?? last(sma(closes, 50));
  const s200 = s.sma200 ?? last(sma(closes, 200));
  const cross = trendCross(closes);
  const r14 = last(rsi(closes));
  const hist = last(macd(closes).hist);
  const atr14 = last(atr(daily, 14));
  const avgVol = s.avgVolume ?? summary?.stats.avgVolume ?? (daily.length >= 20 ? daily.slice(-20).reduce((a, c) => a + c.v, 0) / 20 : undefined);
  const hi = s.wk52High ?? (daily.length ? Math.max(...daily.map((c) => c.h)) : undefined);
  const lo = s.wk52Low ?? (daily.length ? Math.min(...daily.map((c) => c.l)) : undefined);

  const label: StockReport['trend']['label'] =
    s50 && s200 && price > s50 && s50 > s200 ? 'uptrend' : s50 && s200 && price < s50 && s50 < s200 ? 'downtrend' : 'mixed';

  // Levels: technical research when available, else the last 20 sessions' swing low/high.
  const recent = daily.slice(-20);
  const hasResearch = input.levels && (input.levels.support || input.levels.resistance);
  const levels: StockReport['levels'] = hasResearch
    ? { support: input.levels!.support, resistance: input.levels!.resistance, stop: input.levels!.stop, source: 'technical-research' }
    : {
        // Today's range counts too: daily candles can lag the live quote (e.g. before the open).
        support: recent.length ? Math.min(...recent.map((c) => c.l), s.low ?? price, price) : undefined,
        resistance: recent.length ? Math.max(...recent.map((c) => c.h), s.high ?? price, price) : undefined,
        source: 'recent-swings',
      };

  const t = summary?.targets;
  const earnSec = summary?.nextEarnings;
  const daysToEarnings = earnSec ? Math.ceil((earnSec * 1000 - now) / 86_400_000) : undefined;
  const score = pulseScore({ price, closes, sma50: s50, sma200: s200, targetMean: t?.mean, recMean: t?.score, wk52High: hi, wk52Low: lo });

  const report: StockReport = {
    symbol: s.symbol,
    name: s.name,
    currency: s.currency,
    price,
    changePct: round(s.changePct)!,
    trend: { label, vsSma20Pct: round(pct(price, s20)), vsSma50Pct: round(pct(price, s50)), vsSma200Pct: round(pct(price, s200)), sma50vs200: cross.state, recentCross: cross.recentCross },
    momentum: {
      rsi14: round(r14, 1),
      rsiZone: r14 == null ? undefined : r14 >= 70 ? 'overbought' : r14 <= 30 ? 'oversold' : 'neutral',
      macdHist: round(hist, 3),
      macd: hist == null ? undefined : hist > 0 ? 'bullish' : 'bearish',
    },
    volatility: { atr14: round(atr14), atrPct: round(pct((atr14 ?? 0) + price, price)), annualVolPct: round(volatility(closes), 1) },
    volume: { today: s.volume, average: avgVol ? Math.round(avgVol) : undefined, relative: round(s.volume && avgVol ? s.volume / avgVol : undefined) },
    range52w: {
      high: hi,
      low: lo,
      positionPct: round(hi != null && lo != null && hi > lo ? ((price - lo) / (hi - lo)) * 100 : undefined, 0),
      fromHighPct: round(pct(price, hi)),
    },
    returns: {
      w1: round(perf(daily, 5)),
      m1: round(perf(daily, 21)),
      m3: round(perf(daily, 63)),
      m6: round(perf(daily, 126)),
      y1: round(daily.length > 200 ? pct(closes[closes.length - 1], closes[0]) : undefined),
    },
    levels,
    valuation: {
      pe: round(s.pe ?? summary?.stats.pe),
      forwardPe: round(s.forwardPe ?? summary?.stats.forwardPe),
      priceToBook: round(s.priceToBook ?? summary?.stats.priceToBook),
      dividendYieldPct: round(s.divYield),
      marketCap: s.marketCap,
    },
    analysts: { targetMean: t?.mean, upsidePct: round(pct(t?.mean, price)), count: t?.analysts, consensus: t?.key },
    events: { nextEarnings: earnSec ? new Date(earnSec * 1000).toISOString().slice(0, 10) : undefined, daysToEarnings: daysToEarnings != null && daysToEarnings >= 0 ? daysToEarnings : undefined },
    score: { value: score.score, signals: score.signals },
    notes: [],
  };
  report.notes = notesFor(report);
  return report;
}

/** What stands out, in plain words. Observations, not advice. */
export function notesFor(r: StockReport): string[] {
  const n: string[] = [];
  const f = (x: number) => x.toFixed(1);
  if (r.trend.label === 'uptrend') n.push('Uptrend: price is above its 50-day average, which is above the 200-day.');
  if (r.trend.label === 'downtrend') n.push('Downtrend: price is below its 50-day average, which is below the 200-day.');
  if (r.trend.recentCross === 'golden') n.push('The 50-day average crossed above the 200-day in the last 3 sessions (golden cross).');
  if (r.trend.recentCross === 'death') n.push('The 50-day average crossed below the 200-day in the last 3 sessions (death cross).');
  if (r.momentum.rsiZone === 'overbought') n.push(`RSI ${f(r.momentum.rsi14!)}: overbought zone (70+); stretched after recent gains.`);
  if (r.momentum.rsiZone === 'oversold') n.push(`RSI ${f(r.momentum.rsi14!)}: oversold zone (30 or less); stretched after recent falls.`);
  if (r.volume.relative != null && r.volume.relative >= 1.5) n.push(`Volume is ${r.volume.relative.toFixed(1)}× the average: unusual interest today.`);
  if (r.range52w.fromHighPct != null && r.range52w.fromHighPct > -3) n.push(`Within ${Math.abs(r.range52w.fromHighPct).toFixed(1)}% of its 52-week high.`);
  if (r.range52w.positionPct != null && r.range52w.positionPct <= 10) n.push('Near the bottom of its 52-week range.');
  if (r.events.daysToEarnings != null && r.events.daysToEarnings <= 14)
    n.push(`Results due in ${r.events.daysToEarnings} day${r.events.daysToEarnings === 1 ? '' : 's'} (${r.events.nextEarnings}): moves are often larger around results.`);
  if (r.volatility.atrPct != null) n.push(`A typical day's range is about ${f(r.volatility.atrPct)}% (14-day ATR).`);
  if (r.analysts.upsidePct != null && r.analysts.count)
    n.push(`Average analyst target is ${f(r.analysts.upsidePct)}% ${r.analysts.upsidePct >= 0 ? 'above' : 'below'} the price (${r.analysts.count} analysts).`);
  return n;
}
