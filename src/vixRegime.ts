// What the index did after different levels of fear: each day's India VIX is ranked against its own
// past year (no lookahead), split into fifths, and the index's next h-day return and realised swing
// are averaged per fifth. Day counts overlap, so the t-statistics use every h-th day only.
import type { Candle } from './api';
import { candleDate } from './ruleTest';

export type VixBucket = { label: string; from: number; to: number; days: number; avgFwdPct: number; upShare: number; fwdVolPct: number; t: number };
export type VixRegime = {
  horizon: number;
  buckets: VixBucket[];
  current?: { vix: number; percentile: number; bucket: number };
  sentence: string;
  from?: string;
  to?: string;
};

/** What the buckets say, worded from the numbers rather than assumed. */
export function sizeVsDirection(b: VixBucket[]): string {
  const wider = b[4].fwdVolPct > b[0].fwdVolPct * 1.3;
  const sig = b.filter((x) => Math.abs(x.t) >= 2).length;
  const size = wider ? 'Higher fear has been followed by bigger swings.' : 'Fear levels have not changed the size of the moves much.';
  const dir = sig ? `Average returns differ between the fifths, but with five groups one or two can pass a t-test by chance (${sig} did here).` : 'Average returns did not differ between the fifths beyond chance.';
  return `${size} ${dir}`;
}

/** Each day's VIX ranked against the `lookback` days strictly before it, by date. */
export function vixPercentiles(vix: Candle[], lookback = 252): Map<string, { v: number; pct: number }> {
  const vx = [...vix].filter((c) => c.c > 0).sort((a, b) => a.t - b.t);
  const out = new Map<string, { v: number; pct: number }>();
  for (let i = lookback; i < vx.length; i++) {
    const v = vx[i].c;
    let below = 0;
    for (let k = i - lookback; k < i; k++) if (vx[k].c < v) below++;
    out.set(candleDate(vx[i].t), { v, pct: (below / lookback) * 100 });
  }
  return out;
}

const LABELS = ['Calmest fifth', 'Calm', 'Middle', 'Nervous', 'Most fearful fifth'];

export function vixRegime(index: Candle[], vix: Candle[], horizon = 20, lookback = 252): VixRegime | undefined {
  const ix = [...index].sort((a, b) => a.t - b.t);
  const pcts = vixPercentiles(vix, lookback);
  const rows: { v: number; pct: number; fwd?: number; vol?: number; date: string }[] = [];
  for (let i = 0; i < ix.length; i++) {
    const date = candleDate(ix[i].t);
    const hit = pcts.get(date);
    if (!hit) continue;
    const { v, pct } = hit;
    let fwd: number | undefined, vol: number | undefined;
    if (i + horizon < ix.length) {
      fwd = (ix[i + horizon].c / ix[i].c - 1) * 100;
      const r: number[] = [];
      for (let k = i + 1; k <= i + horizon; k++) r.push(Math.log(ix[k].c / ix[k - 1].c));
      const m = r.reduce((a, b) => a + b, 0) / r.length;
      vol = Math.sqrt(r.reduce((a, b) => a + (b - m) ** 2, 0) / (r.length - 1)) * Math.sqrt(252) * 100;
    }
    rows.push({ v, pct, fwd, vol, date });
  }
  const known = rows.filter((r) => r.fwd != null);
  if (known.length < 100) return undefined;
  const buckets: VixBucket[] = LABELS.map((label, b) => {
    const lo = b * 20, hi = (b + 1) * 20;
    const xs = known.filter((r) => r.pct >= lo && (b === 4 ? r.pct <= hi : r.pct < hi));
    const f = xs.map((r) => r.fwd!);
    const m = f.length ? f.reduce((a, c) => a + c, 0) / f.length : NaN;
    const thin = f.filter((_, k) => k % horizon === 0);
    const tm = thin.length ? thin.reduce((a, c) => a + c, 0) / thin.length : NaN;
    const sd = thin.length > 1 ? Math.sqrt(thin.reduce((a, c) => a + (c - tm) ** 2, 0) / (thin.length - 1)) : NaN;
    return {
      label, from: lo, to: hi, days: f.length,
      avgFwdPct: m,
      upShare: f.length ? f.filter((x) => x > 0).length / f.length : NaN,
      fwdVolPct: xs.length ? xs.reduce((a, r) => a + r.vol!, 0) / xs.length : NaN,
      t: sd > 0 ? tm / (sd / Math.sqrt(thin.length)) : NaN,
    };
  });
  const lastRow = rows[rows.length - 1];
  const current = lastRow ? { vix: lastRow.v, percentile: lastRow.pct, bucket: Math.min(4, Math.floor(lastRow.pct / 20)) } : undefined;
  const f = (x: number) => `${x >= 0 ? '+' : ''}${x.toFixed(2)}%`;
  let sentence = '';
  if (current) {
    const b = buckets[current.bucket];
    sentence = `India VIX is ${current.vix.toFixed(2)}, higher than ${Math.round(current.percentile)}% of the past year (${b.label.toLowerCase()}). After days like that the Nifty's next ${horizon} sessions averaged ${f(b.avgFwdPct)} (up ${Math.round(b.upShare * 100)}% of the time) and swung about ${b.fwdVolPct.toFixed(0)}% a year, against ${buckets[0].fwdVolPct.toFixed(0)}% after the calmest days. ${sizeVsDirection(buckets)}`;
  }
  return { horizon, buckets, current, sentence, from: known[0]?.date, to: known[known.length - 1]?.date };
}
