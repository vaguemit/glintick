// Opening gaps: how often a stock opens away from the previous close, by how much, and how often the
// gap was "filled" the same day (the day's range reached back to the previous close). Uses daily OHLC.
import type { Candle } from './api';

export type GapSide = { count: number; share: number; avgPct: number; filledShare: number; closedBeyondOpenShare: number };
export type GapStats = {
  days: number;
  thresholdPct: number;
  up: GapSide;
  down: GapSide;
  /** The latest session's gap, if any. */
  last?: { pct: number; filled: boolean };
  sentence: string;
};

function side(list: { pct: number; filled: boolean; follow: boolean }[], days: number): GapSide {
  const n = list.length;
  return {
    count: n,
    share: days ? n / days : 0,
    avgPct: n ? list.reduce((a, g) => a + g.pct, 0) / n : 0,
    filledShare: n ? list.filter((g) => g.filled).length / n : 0,
    closedBeyondOpenShare: n ? list.filter((g) => g.follow).length / n : 0,
  };
}

export function gapStats(candles: Candle[], thresholdPct = 1): GapStats | undefined {
  const cs = [...candles].filter((c) => c.o > 0 && c.c > 0).sort((a, b) => a.t - b.t);
  if (cs.length < 21) return undefined;
  const ups: { pct: number; filled: boolean; follow: boolean }[] = [];
  const downs: typeof ups = [];
  let last: GapStats['last'];
  for (let i = 1; i < cs.length; i++) {
    const prev = cs[i - 1].c;
    const b = cs[i];
    const pct = (b.o / prev - 1) * 100;
    if (Math.abs(pct) < thresholdPct) {
      if (i === cs.length - 1) last = undefined;
      continue;
    }
    const filled = pct > 0 ? b.l <= prev : b.h >= prev;
    // "Follow-through": the close ended further in the gap's direction than the open.
    const follow = pct > 0 ? b.c > b.o : b.c < b.o;
    (pct > 0 ? ups : downs).push({ pct, filled, follow });
    if (i === cs.length - 1) last = { pct, filled };
  }
  const days = cs.length - 1;
  const up = side(ups, days), down = side(downs, days);
  const both = ups.length + downs.length;
  const pctS = (x: number) => `${Math.round(x * 100)}%`;
  const sentence = both < 5
    ? `Over ${days} sessions it rarely opened ${thresholdPct}% or more away from the previous close (${both} times).`
    : `Over ${days} sessions it opened ${thresholdPct}% or more higher ${up.count} times and lower ${down.count} times. Gaps up were filled the same day ${pctS(up.filledShare)} of the time, gaps down ${pctS(down.filledShare)}.${last ? ` The latest session opened ${last.pct >= 0 ? '+' : ''}${last.pct.toFixed(1)}% and ${last.filled ? 'filled' : 'did not fill'} the gap.` : ''}`;
  return { days, thresholdPct, up, down, last, sentence };
}
