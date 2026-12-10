// "Test a trigger before you set it": replays trigger conditions over past daily candles and
// reports what happened afterwards, next to the stock's ordinary returns over the same period.
// Pure and unit-tested. History, not a forecast.
import type { Candle } from './api';
import type { AlertCondition, Field } from './alertsEngine';
import { rsi, sma } from './indicators';

export type RuleTestResult = {
  bars: number;
  from: string;
  to: string;
  /** Days the rule became true (it must be false the day before, and at least `cooldownDays` since the last hit). */
  hits: { date: string; close: number; forward: Record<string, number | null> }[];
  horizons: Record<string, { count: number; avgPct: number | null; medianPct: number | null; upPct: number | null }>;
  /** Every day's forward return over the same span, for comparison. */
  baseline: Record<string, { avgPct: number | null; upPct: number | null }>;
  unsupported: Field[];
  caveat: string;
};

const SUPPORTED: Field[] = ['last', 'open', 'high', 'low', 'prevClose', 'change', 'changePct', 'volume', 'relVolume', 'rsi14', 'sma50Pct', 'sma200Pct'];

function metricSeries(candles: Candle[]) {
  const closes = candles.map((c) => c.c);
  const r = rsi(closes);
  const s50 = sma(closes, 50);
  const s200 = sma(closes, 200);
  const vols = candles.map((c) => c.v);
  const avgVol = sma(vols, 20);
  return (field: Field, i: number): number | undefined => {
    const c = candles[i];
    const prev = candles[i - 1]?.c;
    switch (field) {
      case 'last':
        return c.c;
      case 'open':
        return c.o;
      case 'high':
        return c.h;
      case 'low':
        return c.l;
      case 'prevClose':
        return prev;
      case 'change':
        return prev != null ? c.c - prev : undefined;
      case 'changePct':
        return prev ? ((c.c - prev) / prev) * 100 : undefined;
      case 'volume':
        return c.v;
      case 'relVolume': {
        // Against the 20 sessions *before* today, as the live trigger compares with the average.
        const a = avgVol[i - 1];
        return a ? c.v / a : undefined;
      }
      case 'rsi14':
        return r[i] ?? undefined;
      case 'sma50Pct':
        return s50[i] ? ((c.c - (s50[i] as number)) / (s50[i] as number)) * 100 : undefined;
      case 'sma200Pct':
        return s200[i] ? ((c.c - (s200[i] as number)) / (s200[i] as number)) * 100 : undefined;
      default:
        return undefined;
    }
  };
}

const median = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const r2 = (x: number | null) => (x == null ? null : Math.round(x * 100) / 100);
/** Candle time (Yahoo gives seconds; tests may use milliseconds) as YYYY-MM-DD. */
export const candleDate = (t: number) => new Date(t < 1e12 ? t * 1000 : t).toISOString().slice(0, 10);
const day = candleDate;

export function testRule(
  candles: Candle[],
  conditions: AlertCondition[],
  opts: { logic?: 'AND' | 'OR'; horizons?: number[]; cooldownDays?: number } = {},
): RuleTestResult {
  const logic = opts.logic ?? 'AND';
  const horizons = opts.horizons?.length ? opts.horizons : [1, 5, 20];
  const cooldown = opts.cooldownDays ?? 5;
  const unsupported = conditions.map((c) => c.field).filter((f) => !SUPPORTED.includes(f));
  const usable = conditions.filter((c) => SUPPORTED.includes(c.field));
  const metric = metricSeries(candles);

  const holds = (i: number) => {
    const res = usable.map((c) => {
      const v = metric(c.field, i);
      return v == null || !Number.isFinite(v) ? null : c.op === 'above' ? v >= c.value : v <= c.value;
    });
    return logic === 'OR' ? res.some((r) => r === true) : res.length > 0 && res.every((r) => r === true);
  };
  const fwd = (i: number, h: number) => (i + h < candles.length ? ((candles[i + h].c - candles[i].c) / candles[i].c) * 100 : null);

  const hits: RuleTestResult['hits'] = [];
  let lastHit = -Infinity;
  let prevTrue = false;
  for (let i = 1; i < candles.length; i++) {
    const now = usable.length ? holds(i) : false;
    if (now && !prevTrue && i - lastHit >= cooldown) {
      hits.push({ date: day(candles[i].t), close: candles[i].c, forward: Object.fromEntries(horizons.map((h) => [`${h}d`, r2(fwd(i, h))])) });
      lastHit = i;
    }
    prevTrue = now;
  }

  const horizonStats: RuleTestResult['horizons'] = {};
  const baseline: RuleTestResult['baseline'] = {};
  for (const h of horizons) {
    const key = `${h}d`;
    const xs = hits.map((x) => x.forward[key]).filter((v): v is number => v != null);
    horizonStats[key] = { count: xs.length, avgPct: r2(avg(xs)), medianPct: r2(median(xs)), upPct: xs.length ? Math.round((xs.filter((x) => x > 0).length / xs.length) * 100) : null };
    const all: number[] = [];
    for (let i = 1; i + h < candles.length; i++) all.push(fwd(i, h)!);
    baseline[key] = { avgPct: r2(avg(all)), upPct: all.length ? Math.round((all.filter((x) => x > 0).length / all.length) * 100) : null };
  }

  return {
    bars: candles.length,
    from: candles.length ? day(candles[0].t) : '',
    to: candles.length ? day(candles[candles.length - 1].t) : '',
    hits,
    horizons: horizonStats,
    baseline,
    unsupported,
    caveat:
      hits.length < 8
        ? `Only ${hits.length} past signal${hits.length === 1 ? '' : 's'}: too few to read much into. Past behaviour does not predict future returns.`
        : 'Based on about a year of daily closes. Past behaviour does not predict future returns.',
  };
}
