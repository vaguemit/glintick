import type { Candle, Quote, Snapshot } from './api';
import { trendStream } from './confluence/streams';
import { last, pulseScore, relVolume, rsi, sma } from './indicators';
import { stockReport } from './report';
import { volCone } from './volCone';
import { streaks } from './streaks';

export type SimpleField = 'last' | 'open' | 'high' | 'low' | 'prevClose' | 'change' | 'changePct' | 'volume';
export type TechField = 'relVolume' | 'rsi14' | 'pulseScore' | 'sma50Pct' | 'sma200Pct' | 'trendScore' | 'vol20Pct' | 'streak' | 'fromPeakPct';
export type Field = SimpleField | TechField;
export type Op = 'above' | 'below';

export type AlertCondition = {
  field: Field;
  op: Op;
  value: number;
};

export type Alert = {
  id: string;
  symbol: string;
  field: Field;
  op: Op;
  value: number;
  extra?: AlertCondition[];
  logic?: 'AND' | 'OR';
  repeatMinutes?: number;
  active: boolean;
  firedAt?: number;
  lastSummary?: string;
};

export type WatchlistGroup = {
  id: string;
  name: string;
  symbols: string[];
};

export const FIELDS: { key: Field; label: string; kind: 'price' | 'technical'; unit?: string }[] = [
  { key: 'last', label: 'Last price', kind: 'price' },
  { key: 'open', label: 'Open price', kind: 'price' },
  { key: 'high', label: 'Day high', kind: 'price' },
  { key: 'low', label: 'Day low', kind: 'price' },
  { key: 'prevClose', label: 'Prev. close', kind: 'price' },
  { key: 'change', label: 'Day change', kind: 'price' },
  { key: 'changePct', label: 'Day change %', kind: 'price', unit: '%' },
  { key: 'volume', label: 'Volume', kind: 'price' },
  { key: 'relVolume', label: 'Rel. volume (x)', kind: 'technical', unit: 'x' },
  { key: 'rsi14', label: 'RSI (14)', kind: 'technical' },
  { key: 'pulseScore', label: 'Pulse Score', kind: 'technical' },
  { key: 'sma50Pct', label: 'vs SMA 50 (%)', kind: 'technical', unit: '%' },
  { key: 'sma200Pct', label: 'vs SMA 200 (%)', kind: 'technical', unit: '%' },
  { key: 'trendScore', label: 'Trend reading (−100…100)', kind: 'technical' },
  { key: 'vol20Pct', label: 'Volatility percentile', kind: 'technical' },
  { key: 'streak', label: 'Days in a row (+ up, − down)', kind: 'technical' },
  { key: 'fromPeakPct', label: 'From 1-year peak', kind: 'technical', unit: '%' },
];

const TECH_FIELDS = new Set<Field>(['relVolume', 'rsi14', 'pulseScore', 'sma50Pct', 'sma200Pct', 'trendScore', 'vol20Pct', 'streak', 'fromPeakPct']);
const PRICE_LINE_FIELDS = new Set<Field>(['last', 'open', 'high', 'low']);
/** Fields that need about a year of daily candles. */
const CANDLE_FIELDS = new Set<Field>(['rsi14', 'pulseScore', 'sma50Pct', 'sma200Pct', 'trendScore', 'vol20Pct', 'streak', 'fromPeakPct']);

export const isTechnicalField = (f: Field) => TECH_FIELDS.has(f);
export const fieldMeta = (f: Field) => FIELDS.find((x) => x.key === f) ?? FIELDS[0];
export const fieldLabel = (f: Field) => fieldMeta(f).label;

export const conditionsOf = (a: Alert): AlertCondition[] => [
  { field: a.field, op: a.op, value: a.value },
  ...(a.extra ?? []),
];

export const alertNeedsCandles = (a: Alert) =>
  conditionsOf(a).some((c) => CANDLE_FIELDS.has(c.field));

export const describeCondition = (c: AlertCondition) => {
  const unit = fieldMeta(c.field).unit ?? '';
  return `${fieldLabel(c.field)} ${c.op === 'above' ? '≥' : '≤'} ${c.value}${unit}`;
};

export const describe = (a: Alert) => {
  const conds = conditionsOf(a);
  const joiner = a.logic === 'OR' ? ' OR ' : ' & ';
  return `${a.symbol} ${conds.map(describeCondition).join(joiner)}`;
};

export type EvalContext = {
  quote?: Quote;
  snapshot?: Snapshot;
  candles?: Candle[];
  targetMean?: number;
  recMean?: number;
};

export function resolveMetric(field: Field, ctx: EvalContext): number | undefined {
  const s = ctx.snapshot;
  const q = ctx.quote;
  const price = s?.price ?? q?.last;
  switch (field) {
    case 'last':
      return price;
    case 'open':
      return s?.open ?? q?.open;
    case 'high':
      return s?.high ?? q?.high;
    case 'low':
      return s?.low ?? q?.low;
    case 'prevClose':
      return s?.prevClose ?? q?.prevClose;
    case 'change':
      return s?.change ?? q?.change;
    case 'changePct':
      return s?.changePct ?? q?.changePct;
    case 'volume':
      return s?.volume ?? q?.volume;
    case 'relVolume':
      return relVolume(s?.volume ?? q?.volume, s?.avgVolume);
    case 'rsi14': {
      const closes = ctx.candles?.map((c) => c.c);
      return closes && closes.length > 15 ? last(rsi(closes, 14)) : undefined;
    }
    case 'sma50Pct': {
      if (price == null) return undefined;
      const s50 = s?.sma50 ?? (ctx.candles ? last(sma(ctx.candles.map((c) => c.c), 50)) : undefined);
      return s50 && s50 > 0 ? ((price - s50) / s50) * 100 : undefined;
    }
    case 'sma200Pct': {
      if (price == null) return undefined;
      const s200 = s?.sma200 ?? (ctx.candles ? last(sma(ctx.candles.map((c) => c.c), 200)) : undefined);
      return s200 && s200 > 0 ? ((price - s200) / s200) * 100 : undefined;
    }
    case 'trendScore': {
      // The Confluence trend stream: position vs averages, MACD, 1-month return, crosses.
      if (!s || !ctx.candles || ctx.candles.length < 60) return undefined;
      const t = trendStream(stockReport({ snapshot: s, daily: ctx.candles, now: s.time || Date.now() }));
      return t.available ? t.score : undefined;
    }
    case 'vol20Pct': {
      // Where today's 20-day volatility sits among the past year's, 0–100.
      if (!ctx.candles) return undefined;
      return volCone(ctx.candles, [20]).rows[0]?.percentile;
    }
    case 'streak': {
      // Consecutive higher (+) or lower (−) closes, counted on finished sessions.
      const st = ctx.candles ? streaks(ctx.candles) : undefined;
      if (!st) return undefined;
      return st.current.dir === 'up' ? st.current.length : st.current.dir === 'down' ? -st.current.length : 0;
    }
    case 'fromPeakPct': {
      // How far the live price is below the highest close of the past year (0 at a new high).
      if (price == null || !ctx.candles || ctx.candles.length < 20) return undefined;
      const peak = Math.max(price, ...ctx.candles.map((c) => c.c));
      return (price / peak - 1) * 100;
    }
    case 'pulseScore': {
      if (price == null || !ctx.candles || ctx.candles.length < 30) return undefined;
      return pulseScore({
        price,
        closes: ctx.candles.map((c) => c.c),
        sma50: s?.sma50,
        sma200: s?.sma200,
        targetMean: ctx.targetMean,
        recMean: ctx.recMean,
        wk52High: s?.wk52High ?? q?.wk52High,
        wk52Low: s?.wk52Low ?? q?.wk52Low,
      }).score;
    }
  }
}

export function evaluateAlert(
  a: Alert,
  ctx: EvalContext,
  now = Date.now(),
): { fired: boolean; nextAlert: Alert } {
  if (!a.active) return { fired: false, nextAlert: a };
  if (a.repeatMinutes && a.repeatMinutes > 0 && a.firedAt && now - a.firedAt < a.repeatMinutes * 60_000) {
    return { fired: false, nextAlert: a };
  }

  const conds = conditionsOf(a);
  const results = conds.map((c) => {
    const val = resolveMetric(c.field, ctx);
    if (val == null || !Number.isFinite(val)) return null;
    return c.op === 'above' ? val >= c.value : val <= c.value;
  });

  const logic = a.logic ?? 'AND';
  const hit =
    logic === 'OR'
      ? results.some((r) => r === true)
      : results.length > 0 && results.every((r) => r === true);

  if (!hit) return { fired: false, nextAlert: a };

  const repeating = Boolean(a.repeatMinutes && a.repeatMinutes > 0);
  const nextAlert: Alert = {
    ...a,
    active: repeating,
    firedAt: now,
    lastSummary: describe(a),
  };
  return { fired: true, nextAlert };
}

/** Backwards-compatible wrapper for simple Quote checks. */
export const isTriggered = (a: Alert, q: Quote) => evaluateAlert(a, { quote: q }).fired;

export function alertPriceTargets(alerts: Alert[], symbol: string): { price: number; label: string; op: Op }[] {
  const out: { price: number; label: string; op: Op }[] = [];
  for (const a of alerts) {
    if (!a.active || a.symbol !== symbol) continue;
    for (const c of conditionsOf(a)) {
      if (PRICE_LINE_FIELDS.has(c.field) && Number.isFinite(c.value)) {
        out.push({ price: c.value, label: `${c.op === 'above' ? '≥' : '≤'} ${c.value}`, op: c.op });
      }
    }
  }
  return out;
}
