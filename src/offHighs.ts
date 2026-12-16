// Off their highs: every stock's distance below its highest close of the past year, and above its
// lowest, sorted from furthest below the high. A map of where the damage is, not a list of bargains.
import type { Candle } from './api';
import { candleDate } from './ruleTest';

export type OffHigh = { symbol: string; fromHighPct: number; highDate: string; fromLowPct: number; daysSinceHigh: number };
export type OffHighs = { rows: OffHigh[]; median: number; nearHigh: number; deep: number; sentence: string };

export function offHigh(symbol: string, candles: Candle[]): OffHigh | undefined {
  const cs = [...candles].filter((c) => c.c > 0).sort((a, b) => a.t - b.t);
  if (cs.length < 20) return undefined;
  let hi = 0, lo = 0;
  cs.forEach((c, i) => {
    if (c.c >= cs[hi].c) hi = i;
    if (c.c <= cs[lo].c) lo = i;
  });
  const last = cs[cs.length - 1].c;
  return { symbol, fromHighPct: (last / cs[hi].c - 1) * 100, highDate: candleDate(cs[hi].t), fromLowPct: (last / cs[lo].c - 1) * 100, daysSinceHigh: cs.length - 1 - hi };
}

export function offHighs(series: Record<string, Candle[]>, label: (s: string) => string = (s) => s): OffHighs | undefined {
  const rows = Object.entries(series)
    .map(([sym, cs]) => offHigh(sym, cs))
    .filter((x): x is OffHigh => !!x)
    .sort((a, b) => a.fromHighPct - b.fromHighPct);
  if (!rows.length) return undefined;
  const sorted = rows.map((r) => r.fromHighPct).sort((a, b) => a - b);
  const median = sorted[sorted.length >> 1];
  const nearHigh = rows.filter((r) => r.fromHighPct > -2).length;
  const deep = rows.filter((r) => r.fromHighPct <= -20).length;
  const worst = rows[0];
  const sentence = `The middle stock is ${Math.abs(median).toFixed(1)}% below its 1-year high. ${nearHigh} of ${rows.length} are within 2% of theirs and ${deep} are 20% or more below; ${label(worst.symbol)} is furthest, ${Math.abs(worst.fromHighPct).toFixed(1)}% below its ${worst.highDate} high.`;
  return { rows, median, nearHigh, deep, sentence };
}
