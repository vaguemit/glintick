// Sector rotation: where each sector index stands against the benchmark, from daily closes.
// Relative strength (RS) = sector ÷ benchmark. Two transparent numbers per sector:
// - trend: RS vs its own 50-day average, in % (above 0 = outperforming its recent norm);
// - momentum: RS change over the last 10 sessions, in % (above 0 = gaining on the benchmark).
// Quadrants: leading (both up), weakening (trend up, momentum down), lagging (both down),
// improving (trend down, momentum up). A description of the past, not a forecast.
// Pure: no network, no clock.
import type { Candle } from './api';
import { candleDate } from './ruleTest';

export type Quadrant = 'leading' | 'weakening' | 'lagging' | 'improving';
export type RotationPoint = { date: string; trend: number; momentum: number };
export type SectorRotation = {
  symbol: string;
  label: string;
  /** Latest reading. */
  trend: number;
  momentum: number;
  quadrant: Quadrant;
  /** Sector's own return over the last 20 sessions, %. */
  return20: number;
  /** Benchmark's return over the same 20 sessions, %. */
  benchReturn20: number;
  /** Weekly points over the last ~10 weeks, oldest first, ending at the latest reading. */
  tail: RotationPoint[];
  asOf: string;
};

export const TREND_DAYS = 50;
export const MOMENTUM_DAYS = 10;

export const quadrantOf = (trend: number, momentum: number): Quadrant =>
  trend >= 0 ? (momentum >= 0 ? 'leading' : 'weakening') : momentum >= 0 ? 'improving' : 'lagging';

const r2 = (x: number) => Math.round(x * 100) / 100;

/** Sector and benchmark closes on shared dates, oldest first. */
export function alignCloses(sector: Candle[], bench: Candle[]): { dates: string[]; s: number[]; b: number[] } {
  const bm = new Map<string, number>();
  for (const c of bench) if (c.c > 0) bm.set(candleDate(c.t), c.c);
  const sm = new Map<string, number>();
  for (const c of sector) if (c.c > 0) sm.set(candleDate(c.t), c.c);
  const dates = [...sm.keys()].filter((d) => bm.has(d)).sort();
  return { dates, s: dates.map((d) => sm.get(d)!), b: dates.map((d) => bm.get(d)!) };
}

/** Trend and momentum of relative strength at index i of the aligned series, or null without enough history. */
function readingAt(rs: number[], i: number): { trend: number; momentum: number } | null {
  if (i < TREND_DAYS - 1 || i < MOMENTUM_DAYS) return null;
  let sum = 0;
  for (let k = i - TREND_DAYS + 1; k <= i; k++) sum += rs[k];
  const avg = sum / TREND_DAYS;
  return { trend: (rs[i] / avg - 1) * 100, momentum: (rs[i] / rs[i - MOMENTUM_DAYS] - 1) * 100 };
}

export function sectorRotation(symbol: string, label: string, sector: Candle[], bench: Candle[], opts?: { tailWeeks?: number }): SectorRotation | null {
  const { dates, s, b } = alignCloses(sector, bench);
  const n = dates.length;
  const rs = s.map((x, i) => x / b[i]);
  const now = readingAt(rs, n - 1);
  if (!now || n < 21) return null;
  const weeks = Math.max(1, opts?.tailWeeks ?? 10);
  const tail: RotationPoint[] = [];
  for (let w = weeks - 1; w >= 0; w--) {
    const i = n - 1 - w * 5;
    const p = readingAt(rs, i);
    if (p) tail.push({ date: dates[i], trend: r2(p.trend), momentum: r2(p.momentum) });
  }
  return {
    symbol,
    label,
    trend: r2(now.trend),
    momentum: r2(now.momentum),
    quadrant: quadrantOf(now.trend, now.momentum),
    return20: r2((s[n - 1] / s[n - 21] - 1) * 100),
    benchReturn20: r2((b[n - 1] / b[n - 21] - 1) * 100),
    tail,
    asOf: dates[n - 1],
  };
}

export const QUADRANT_TEXT: Record<Quadrant, string> = {
  leading: 'outperforming and still gaining',
  weakening: 'outperforming but losing ground',
  lagging: 'underperforming and still slipping',
  improving: 'underperforming but catching up',
};

/** One plain sentence for a sector. */
export function rotationSentence(r: SectorRotation, benchLabel: string): string {
  const sgn = (x: number) => `${x > 0 ? '+' : x < 0 ? '−' : ''}${Math.abs(x).toFixed(1)}`;
  return `${r.label} is ${r.quadrant}: ${QUADRANT_TEXT[r.quadrant]} against the ${benchLabel} (relative strength ${sgn(r.trend)}% vs its 50-day average, ${sgn(r.momentum)}% over 10 sessions; ${sgn(r.return20)}% in 20 sessions vs ${sgn(r.benchReturn20)}% for the ${benchLabel}).`;
}
