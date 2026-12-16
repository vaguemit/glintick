// Features for the learned model. Every feature on bar i uses only bars 0..i of the stock (and of
// the index, aligned by date), so a model trained on them can be replayed with no lookahead.
// The same function runs in the trainer (on EquityPandit / Investing.com history) and in the app
// (on the year of daily candles it already loads), so the live reading matches what was trained.
import type { Candle } from '../api';

export const FEATURES = [
  'ret5',
  'ret21',
  'mom6_1',
  'vol21',
  'volRatio',
  'rsi14',
  'dist50',
  'dist200',
  'high52',
  'relStr21',
  'volumeSurge',
  'beta63',
  'atrPct',
] as const;
export type FeatureName = (typeof FEATURES)[number];
export type FeatureRow = Record<FeatureName, number>;

/** Plain words for each feature, for the app and the MCP tool. */
export const FEATURE_LABEL: Record<FeatureName, string> = {
  ret5: 'Last week\'s return',
  ret21: 'Last month\'s return',
  mom6_1: '6-month momentum (skipping the last month)',
  vol21: 'Volatility, last month',
  volRatio: 'Volatility now vs the last six months',
  rsi14: 'RSI (14 days)',
  dist50: 'Distance from the 50-day average',
  dist200: 'Distance from the 200-day average',
  high52: 'Distance below the 52-week high',
  relStr21: 'Last month vs the Nifty',
  volumeSurge: 'Volume this week vs the last three months',
  beta63: 'Beta to the Nifty (3 months)',
  atrPct: 'Average daily range',
};

/** Short labels that fit a phone row. */
export const FEATURE_SHORT: Record<FeatureName, string> = {
  ret5: '1-week return',
  ret21: '1-month return',
  mom6_1: '6-mo momentum',
  vol21: 'Volatility',
  volRatio: 'Vol vs 6 mo',
  rsi14: 'RSI 14',
  dist50: 'vs 50-day avg',
  dist200: 'vs 200-day avg',
  high52: 'vs 52-wk high',
  relStr21: 'vs Nifty, 1 mo',
  volumeSurge: 'Volume surge',
  beta63: 'Beta',
  atrPct: 'Daily range',
};

/** Bars a stock needs before its first feature row (dist200 and high52 need about a year). */
export const MIN_BARS = 252;

const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
function stdev(xs: number[]) {
  const m = mean(xs);
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / Math.max(1, xs.length - 1));
}
const ret = (cs: Candle[], i: number, n: number) => (cs[i].c / cs[i - n].c - 1) * 100;
function dailyReturns(cs: Candle[], end: number, n: number): number[] {
  const out: number[] = [];
  for (let k = end - n + 1; k <= end; k++) out.push(cs[k].c / cs[k - 1].c - 1);
  return out;
}

function rsiAt(cs: Candle[], i: number, n = 14): number {
  // Wilder's RSI over a 3n warm-up window ending at i: close enough to the full-history value and
  // cheap enough to run on every row of the training panel.
  const start = Math.max(1, i - n * 3);
  let gain = 0, loss = 0;
  for (let k = start; k < start + n && k <= i; k++) {
    const d = cs[k].c - cs[k - 1].c;
    if (d > 0) gain += d;
    else loss -= d;
  }
  gain /= n;
  loss /= n;
  for (let k = start + n; k <= i; k++) {
    const d = cs[k].c - cs[k - 1].c;
    gain = (gain * (n - 1) + Math.max(0, d)) / n;
    loss = (loss * (n - 1) + Math.max(0, -d)) / n;
  }
  if (loss === 0) return gain === 0 ? 50 : 100;
  return 100 - 100 / (1 + gain / loss);
}

/**
 * Features for stock bar i. `index` holds the index bar on the same date for each stock bar
 * (undefined where the index has no bar), so relative strength and beta line up by date.
 * Returns undefined when there is not enough history yet.
 */
export function featuresAt(cs: Candle[], i: number, index: (Candle | undefined)[]): FeatureRow | undefined {
  if (i < MIN_BARS - 1 || i >= cs.length) return undefined;
  const c = cs[i].c;
  const closes = (n: number) => cs.slice(i - n + 1, i + 1).map((x) => x.c);
  const r21 = dailyReturns(cs, i, 21);
  const r126 = dailyReturns(cs, i, 126);
  const vol21 = stdev(r21) * Math.sqrt(252) * 100;
  const vol126 = stdev(r126) * Math.sqrt(252) * 100;
  const hi = Math.max(...cs.slice(i - 251, i + 1).map((x) => x.h));

  // Index returns over the same bars; skipped where the index is missing on either end.
  const ix = index[i], ix21 = index[i - 21];
  const idxRet21 = ix && ix21 ? (ix.c / ix21.c - 1) * 100 : 0;
  const pairs: [number, number][] = [];
  for (let k = i - 62; k <= i; k++) {
    const a = index[k], b = index[k - 1];
    if (a && b) pairs.push([cs[k].c / cs[k - 1].c - 1, a.c / b.c - 1]);
  }
  let beta = 1;
  if (pairs.length >= 40) {
    const ms = mean(pairs.map((p) => p[0])), mi = mean(pairs.map((p) => p[1]));
    let cov = 0, vari = 0;
    for (const [s, x] of pairs) {
      cov += (s - ms) * (x - mi);
      vari += (x - mi) ** 2;
    }
    beta = vari > 0 ? cov / vari : 1;
  }

  const vol5 = mean(cs.slice(i - 4, i + 1).map((x) => x.v));
  const vol63 = mean(cs.slice(i - 62, i + 1).map((x) => x.v));
  let range = 0;
  for (let k = i - 13; k <= i; k++) {
    const tr = Math.max(cs[k].h - cs[k].l, Math.abs(cs[k].h - cs[k - 1].c), Math.abs(cs[k].l - cs[k - 1].c));
    range += tr / cs[k].c;
  }

  const row: FeatureRow = {
    ret5: ret(cs, i, 5),
    ret21: ret(cs, i, 21),
    mom6_1: (cs[i - 21].c / cs[i - 126].c - 1) * 100,
    vol21,
    volRatio: vol126 > 0 ? vol21 / vol126 : 1,
    rsi14: rsiAt(cs, i),
    dist50: (c / mean(closes(50)) - 1) * 100,
    dist200: (c / mean(closes(200)) - 1) * 100,
    high52: (c / hi - 1) * 100,
    relStr21: ret(cs, i, 21) - idxRet21,
    // Volume is missing (0) on some sources: a neutral 0 keeps those rows usable.
    volumeSurge: vol5 > 0 && vol63 > 0 ? Math.log(vol5 / vol63) : 0,
    beta63: beta,
    atrPct: (range / 14) * 100,
  };
  for (const k of FEATURES) if (!Number.isFinite(row[k])) return undefined;
  return row;
}

/**
 * Cross-sectional z-scores: each feature is centred and scaled across the stocks on one date, then
 * clipped to ±3 so one wild stock cannot dominate. The model learns from where a stock stands
 * against the others that day, not from levels that drift over the years.
 */
export function zScoreCross(rows: FeatureRow[]): FeatureRow[] {
  if (!rows.length) return [];
  const out = rows.map(() => ({}) as FeatureRow);
  for (const k of FEATURES) {
    const xs = rows.map((r) => r[k]);
    const m = mean(xs);
    const s = stdev(xs);
    rows.forEach((r, j) => {
      out[j][k] = s > 0 ? Math.max(-3, Math.min(3, (r[k] - m) / s)) : 0;
    });
  }
  return out;
}

/** The z-score of one stock against reference means and standard deviations (for the live app). */
export function zScoreAgainst(row: FeatureRow, ref: Record<FeatureName, { mean: number; sd: number }>): FeatureRow {
  const out = {} as FeatureRow;
  for (const k of FEATURES) {
    const { mean: m, sd } = ref[k];
    out[k] = sd > 0 ? Math.max(-3, Math.min(3, (row[k] - m) / sd)) : 0;
  }
  return out;
}
