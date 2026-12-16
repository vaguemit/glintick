// Timeframe alignment: is the trend up, down or mixed on the daily, weekly and monthly charts, and
// do they agree? Each timeframe gets three plain checks (close above its short average, short
// average above the long one, positive return over the lookback); 2 or 3 of 3 up = "up", 2 or 3
// of 3 down = "down", otherwise "mixed". Pure: no network, no clock.
import type { Candle } from '../api';
import { candleDate } from '../ruleTest';

export type Timeframe = 'daily' | 'weekly' | 'monthly';
export type TfDirection = 'up' | 'down' | 'mixed';

export type TimeframeReading = {
  timeframe: Timeframe;
  direction: TfDirection;
  /** −3..3: one point per check that is up, minus one per check that is down. */
  score: number;
  /** Plain description of the checks, e.g. "above its 10-week average; 10-week above 40-week; +6.2% over 13 weeks". */
  detail: string;
  bars: number;
};

export type TimeframeAlignment = {
  readings: TimeframeReading[];
  /** How many timeframes point the same way as the majority (0 when none lean). */
  agree: number;
  direction: TfDirection;
  sentence: string;
};

/** Settings per timeframe: averages (in bars) and the return lookback (in bars). */
export const TF_RULES: Record<Timeframe, { short: number; long: number; lookback: number; unit: string; lookbackText: string }> = {
  daily: { short: 20, long: 50, lookback: 21, unit: 'day', lookbackText: 'a month' },
  weekly: { short: 10, long: 40, lookback: 13, unit: 'week', lookbackText: '13 weeks' },
  monthly: { short: 6, long: 12, lookback: 6, unit: 'month', lookbackText: '6 months' },
};

/** Last close of each ISO week (Monday start) or calendar month, oldest first. */
export function resample(daily: Candle[], to: 'weekly' | 'monthly'): Candle[] {
  const groups = new Map<string, Candle[]>();
  for (const c of [...daily].sort((a, b) => a.t - b.t)) {
    const d = candleDate(c.t);
    let key: string;
    if (to === 'monthly') key = d.slice(0, 7);
    else {
      const dt = new Date(`${d}T00:00:00Z`);
      const monday = new Date(dt.getTime() - ((dt.getUTCDay() + 6) % 7) * 86_400_000);
      key = monday.toISOString().slice(0, 10);
    }
    const g = groups.get(key);
    if (g) g.push(c);
    else groups.set(key, [c]);
  }
  return [...groups.values()].map((g) => ({
    t: g[g.length - 1].t,
    o: g[0].o,
    h: Math.max(...g.map((x) => x.h)),
    l: Math.min(...g.map((x) => x.l)),
    c: g[g.length - 1].c,
    v: g.reduce((a, x) => a + (x.v || 0), 0),
  }));
}

const avg = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
const pct = (x: number) => `${x >= 0 ? '+' : '−'}${Math.abs(x).toFixed(1)}%`;

export function readTimeframe(tf: Timeframe, bars: Candle[]): TimeframeReading | null {
  const r = TF_RULES[tf];
  const closes = bars.map((b) => b.c).filter((c) => Number.isFinite(c) && c > 0);
  const n = closes.length;
  if (n < r.long || n <= r.lookback) return null;
  const last = closes[n - 1];
  const s = avg(closes.slice(n - r.short));
  const l = avg(closes.slice(n - r.long));
  const ret = (last / closes[n - 1 - r.lookback] - 1) * 100;
  const checks = [last > s ? 1 : last < s ? -1 : 0, s > l ? 1 : s < l ? -1 : 0, ret > 0 ? 1 : ret < 0 ? -1 : 0];
  const score = checks.reduce((a, b) => a + b, 0);
  const ups = checks.filter((x) => x > 0).length;
  const downs = checks.filter((x) => x < 0).length;
  const direction: TfDirection = ups >= 2 ? 'up' : downs >= 2 ? 'down' : 'mixed';
  const detail = [
    `${last >= s ? 'above' : 'below'} its ${r.short}-${r.unit} average`,
    `${r.short}-${r.unit} ${s >= l ? 'above' : 'below'} ${r.long}-${r.unit}`,
    `${pct(ret)} over ${r.lookbackText}`,
  ].join('; ');
  return { timeframe: tf, direction, score, detail, bars: n };
}

/** Reads all three timeframes from daily candles (about 2 years are needed for the monthly one). */
export function timeframeAlignment(daily: Candle[]): TimeframeAlignment {
  const readings = [
    readTimeframe('daily', daily),
    readTimeframe('weekly', resample(daily, 'weekly')),
    readTimeframe('monthly', resample(daily, 'monthly')),
  ].filter((x): x is TimeframeReading => x != null);
  const up = readings.filter((r) => r.direction === 'up').length;
  const down = readings.filter((r) => r.direction === 'down').length;
  const direction: TfDirection = up > down && up >= 2 ? 'up' : down > up && down >= 2 ? 'down' : 'mixed';
  const agree = direction === 'up' ? up : direction === 'down' ? down : 0;
  const names = (d: TfDirection) => readings.filter((r) => r.direction === d).map((r) => r.timeframe);
  const list = (xs: string[]) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
  let sentence: string;
  if (!readings.length) sentence = 'Not enough price history to read the timeframes.';
  else if (direction !== 'mixed' && agree === readings.length) sentence = `The ${list(names(direction))} trends all point ${direction}.`;
  else if (direction !== 'mixed') {
    const others = readings.filter((r) => r.direction !== direction).map((r) => `${r.timeframe} is ${r.direction}`);
    sentence = `${agree} of ${readings.length} timeframes point ${direction} (${list(names(direction))}); ${list(others)}.`;
  } else sentence = `The timeframes disagree: ${list(readings.map((r) => `${r.timeframe} ${r.direction}`))}.`;
  return { readings, agree, direction, sentence };
}
