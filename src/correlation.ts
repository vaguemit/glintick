// How a set of stocks has moved together: the correlation of daily returns for every pair over
// the last N shared sessions, the average pairwise correlation, and the most and least related
// pairs. Pure: no network, no clock.
import type { Candle } from './api';
import { candleDate } from './ruleTest';

export type CorrelationMatrix = {
  symbols: string[];
  /** matrix[i][j] = correlation of daily returns, −1..1 (rounded to 2 places); 1 on the diagonal. */
  matrix: number[][];
  sessions: number;
  average: number | null;
  most: { a: string; b: string; r: number } | null;
  least: { a: string; b: string; r: number } | null;
  sentence: string;
};

const r2 = (x: number) => Math.round(x * 100) / 100;

function pearson(a: number[], b: number[]): number {
  const n = a.length;
  let ma = 0;
  let mb = 0;
  for (let i = 0; i < n; i++) {
    ma += a[i];
    mb += b[i];
  }
  ma /= n;
  mb /= n;
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < n; i++) {
    num += (a[i] - ma) * (b[i] - mb);
    da += (a[i] - ma) ** 2;
    db += (b[i] - mb) ** 2;
  }
  return da && db ? num / Math.sqrt(da * db) : 0;
}

/** `series` maps symbol -> daily candles. Uses the last `sessions` dates every symbol traded. */
export function correlationMatrix(series: Record<string, Candle[]>, opts?: { sessions?: number; label?: (s: string) => string }): CorrelationMatrix {
  const sessions = opts?.sessions ?? 120;
  const label = opts?.label ?? ((s: string) => s);
  const symbols = Object.keys(series).filter((s) => series[s].length > 20);
  const maps = symbols.map((s) => new Map(series[s].filter((c) => c.c > 0).map((c) => [candleDate(c.t), c.c])));
  const shared = maps.length ? [...maps[0].keys()].filter((d) => maps.every((m) => m.has(d))).sort().slice(-(sessions + 1)) : [];
  const rets = maps.map((m) => shared.slice(1).map((d, i) => Math.log(m.get(d)! / m.get(shared[i])!)));
  const n = symbols.length;
  const matrix: number[][] = symbols.map((_, i) => symbols.map((__, j) => (i === j ? 1 : 0)));
  const pairs: { a: string; b: string; r: number }[] = [];
  if (shared.length > 20)
    for (let i = 0; i < n; i++)
      for (let j = i + 1; j < n; j++) {
        const r = r2(pearson(rets[i], rets[j]));
        matrix[i][j] = r;
        matrix[j][i] = r;
        pairs.push({ a: symbols[i], b: symbols[j], r });
      }
  const average = pairs.length ? r2(pairs.reduce((a, p) => a + p.r, 0) / pairs.length) : null;
  const sorted = [...pairs].sort((x, y) => y.r - x.r);
  const most = sorted[0] ?? null;
  const least = sorted[sorted.length - 1] ?? null;
  const word = (r: number) => (r >= 0.7 ? 'move very closely together' : r >= 0.4 ? 'tend to move together' : r >= 0.15 ? 'are loosely related' : 'move largely independently');
  const sentence =
    average == null || !most || !least
      ? 'Need at least two stocks with enough shared history.'
      : `Over the last ${shared.length - 1} sessions these stocks ${word(average)} (average correlation ${average}). Most alike: ${label(most.a)} and ${label(most.b)} (${most.r}); least: ${label(least.a)} and ${label(least.b)} (${least.r}).`;
  return { symbols, matrix, sessions: Math.max(0, shared.length - 1), average, most, least, sentence };
}
