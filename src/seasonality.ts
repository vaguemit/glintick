// Seasonality: how each calendar month has gone in the past, from daily or monthly bars. Each month's
// return runs from the previous month's last close to its own last close. With ten or so years per
// month, most of these averages are noise; the t-statistic and the "how often up" share say so.
import type { Candle } from './api';

export const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

export type MonthStat = { month: number; label: string; years: number; mean: number; median: number; upShare: number; t: number; best: number; worst: number };
export type Seasonality = {
  months: MonthStat[];
  /** Every complete month's return, oldest first, for a calendar heatmap. */
  history: { year: number; month: number; pct: number }[];
  from?: string;
  to?: string;
  sentence: string;
};

// India trades in IST (UTC+5:30): a 15:30 IST close on the last day of a month is still that month in UTC,
// but an index bar stamped at 00:00 IST would be the previous day in UTC. Shifting by 5.5 hours keeps both right.
const IST = 5.5 * 3600;
const ym = (t: number) => {
  const d = new Date((t + IST) * 1000);
  return { y: d.getUTCFullYear(), m: d.getUTCMonth() };
};

/** Return of every month whose start and end close are both in the data, oldest first. */
export function monthlyReturns(candles: Candle[]): { year: number; month: number; pct: number }[] {
  const cs = [...candles].sort((a, b) => a.t - b.t);
  const lastClose: { y: number; m: number; c: number }[] = [];
  for (const c of cs) {
    const { y, m } = ym(c.t);
    const top = lastClose[lastClose.length - 1];
    if (top && top.y === y && top.m === m) top.c = c.c;
    else lastClose.push({ y, m, c: c.c });
  }
  const out: { year: number; month: number; pct: number }[] = [];
  // The newest month may be unfinished, so it is left out; so is the oldest (no prior close).
  for (let i = 1; i < lastClose.length - 1; i++) {
    const prev = lastClose[i - 1], cur = lastClose[i];
    const gap = (cur.y - prev.y) * 12 + (cur.m - prev.m);
    if (gap !== 1 || !(prev.c > 0)) continue;
    out.push({ year: cur.y, month: cur.m, pct: (cur.c / prev.c - 1) * 100 });
  }
  return out;
}

const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
function median(xs: number[]) {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export function seasonality(candles: Candle[], now = Date.now() / 1000): Seasonality {
  const history = monthlyReturns(candles);
  const months: MonthStat[] = MONTHS.map((label, month) => {
    const xs = history.filter((h) => h.month === month).map((h) => h.pct);
    if (!xs.length) return { month, label, years: 0, mean: NaN, median: NaN, upShare: NaN, t: NaN, best: NaN, worst: NaN };
    const m = mean(xs);
    const sd = Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / Math.max(1, xs.length - 1));
    return {
      month, label, years: xs.length, mean: m, median: median(xs),
      upShare: xs.filter((x) => x > 0).length / xs.length,
      t: xs.length > 2 && sd > 0 ? m / (sd / Math.sqrt(xs.length)) : NaN,
      best: Math.max(...xs), worst: Math.min(...xs),
    };
  });
  const cur = months[ym(now).m];
  const all = history.map((h) => h.pct);
  const allMean = all.length ? mean(all) : NaN;
  let sentence = 'Not enough monthly history for seasonality.';
  if (cur.years >= 3) {
    const sig = Math.abs(cur.t) >= 2;
    sentence = `${cur.label} has averaged ${cur.mean >= 0 ? '+' : ''}${cur.mean.toFixed(2)}% over ${cur.years} years (up in ${Math.round(cur.upShare * 100)}% of them), against ${allMean >= 0 ? '+' : ''}${allMean.toFixed(2)}% for a typical month. ${sig ? `That looks consistent (t ${cur.t.toFixed(1)}), but with 12 months tested one or two will look this strong by chance alone, and seasonal patterns can fade.` : `With ${cur.years} years that is within normal chance (t ${Number.isFinite(cur.t) ? cur.t.toFixed(1) : '—'}).`}`;
  }
  const first = history[0], last = history[history.length - 1];
  return {
    months,
    history,
    from: first ? `${MONTHS[first.month]} ${first.year}` : undefined,
    to: last ? `${MONTHS[last.month]} ${last.year}` : undefined,
    sentence,
  };
}
