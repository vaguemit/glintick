// Drawdowns: how far a price has fallen from its running peak, the worst falls on record, and how long
// each took to win back. Uses closes only, oldest first.
import type { Candle } from './api';
import { candleDate } from './ruleTest';

export type DrawdownEpisode = {
  peakDate: string;
  troughDate: string;
  /** undefined while the price is still below that peak. */
  recoveryDate?: string;
  depthPct: number;
  /** Trading days from peak to trough, and from trough back to the peak (undefined if not yet). */
  fallDays: number;
  recoverDays?: number;
};

export type Drawdowns = {
  /** % below the running peak on each bar (0 at a new high, negative below it). */
  underwater: { t: number; pct: number }[];
  current: { pct: number; peakDate: string; days: number };
  worst: DrawdownEpisode[];
  sentence: string;
};

export function drawdowns(candles: Candle[], top = 5, minDepth = 5): Drawdowns | undefined {
  const cs = [...candles].filter((c) => c.c > 0).sort((a, b) => a.t - b.t);
  if (cs.length < 2) return undefined;
  const underwater: { t: number; pct: number }[] = [];
  const episodes: DrawdownEpisode[] = [];
  let peak = 0; // index of the running peak
  let trough = 0;
  for (let i = 0; i < cs.length; i++) {
    if (cs[i].c >= cs[peak].c) {
      // A new high closes any episode that was open.
      if (trough > peak) {
        const depth = (cs[trough].c / cs[peak].c - 1) * 100;
        episodes.push({ peakDate: candleDate(cs[peak].t), troughDate: candleDate(cs[trough].t), recoveryDate: candleDate(cs[i].t), depthPct: depth, fallDays: trough - peak, recoverDays: i - trough });
      }
      peak = i;
      trough = i;
    } else if (cs[i].c < cs[trough].c) trough = i;
    underwater.push({ t: cs[i].t, pct: (cs[i].c / cs[peak].c - 1) * 100 });
  }
  if (trough > peak) {
    episodes.push({ peakDate: candleDate(cs[peak].t), troughDate: candleDate(cs[trough].t), depthPct: (cs[trough].c / cs[peak].c - 1) * 100, fallDays: trough - peak });
  }
  const worst = episodes.filter((e) => e.depthPct <= -minDepth).sort((a, b) => a.depthPct - b.depthPct).slice(0, top);
  const last = cs.length - 1;
  const current = { pct: (cs[last].c / cs[peak].c - 1) * 100, peakDate: candleDate(cs[peak].t), days: last - peak };

  let sentence: string;
  const w = worst[0];
  const nowPart = current.pct > -0.5 ? 'It is at or near its high.' : `It is ${Math.abs(current.pct).toFixed(1)}% below its ${current.peakDate} high, ${current.days} trading days on.`;
  if (!w) sentence = `${nowPart} No fall of ${minDepth}% or more in this history.`;
  else {
    const rec = w.recoverDays != null ? `took ${w.fallDays} trading days to fall and ${w.recoverDays} to win back` : `took ${w.fallDays} trading days to fall and has not been won back`;
    const typical = worst.filter((e) => e.recoverDays != null);
    const med = typical.length ? [...typical.map((e) => e.recoverDays!)].sort((a, b) => a - b)[typical.length >> 1] : undefined;
    sentence = `${nowPart} The worst fall in this history was ${w.depthPct.toFixed(1)}% from ${w.peakDate}, which ${rec}.${med != null && typical.length >= 3 ? ` Among the ${worst.length} deepest falls, the middle recovery took ${med} trading days.` : ''}`;
  }
  return { underwater, current, worst, sentence };
}
