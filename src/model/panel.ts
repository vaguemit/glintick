// Turns per-stock daily history into the training panel: one row per stock per trading date, with
// cross-sectional feature z-scores and the forward return in excess of the universe's average.
import type { Candle } from '../api';
import { candleDate } from '../ruleTest';
import { FEATURES, type FeatureName, type FeatureRow, featuresAt, zScoreCross } from './features';
import { mean, sd, winsorize } from './stats';
import type { Panel } from './walkforward';

export type RefStats = Record<FeatureName, { mean: number; sd: number }>;

export type BuiltPanel = {
  panel: Panel;
  /** Raw (not z-scored) feature rows on the newest date that has them, by symbol. */
  latest: { date: string; rows: Record<string, FeatureRow> };
  /** Cross-sectional mean and sd of each raw feature on the newest date, for scoring one stock live. */
  ref: RefStats;
};

/** The index bar on each stock bar's date (undefined where the index did not trade). */
export function alignIndex(cs: Candle[], index: Candle[]): (Candle | undefined)[] {
  const by = new Map(index.map((c) => [candleDate(c.t), c]));
  return cs.map((c) => by.get(candleDate(c.t)));
}

export function refStatsOf(rows: FeatureRow[]): RefStats {
  return Object.fromEntries(FEATURES.map((k) => [k, { mean: mean(rows.map((r) => r[k])), sd: sd(rows.map((r) => r[k])) }])) as RefStats;
}

export function buildPanel(stocks: Record<string, Candle[]>, index: Candle[], horizon: number, minStocks = 10): BuiltPanel {
  // date -> rows with features (and the forward return when it is already known)
  const byDate = new Map<string, { sym: string; f: FeatureRow; fwd?: number }[]>();
  for (const [sym, raw] of Object.entries(stocks)) {
    const cs = [...raw].sort((a, b) => a.t - b.t);
    const ix = alignIndex(cs, index);
    for (let i = 0; i < cs.length; i++) {
      const f = featuresAt(cs, i, ix);
      if (!f) continue;
      const date = candleDate(cs[i].t);
      const fwd = i + horizon < cs.length ? (cs[i + horizon].c / cs[i].c - 1) * 100 : undefined;
      const list = byDate.get(date);
      if (list) list.push({ sym, f, fwd });
      else byDate.set(date, [{ sym, f, fwd }]);
    }
  }
  const dates = [...byDate.keys()].filter((d) => byDate.get(d)!.length >= minStocks).sort();

  const panel: Panel = { dates: [], rows: [] };
  const ys: number[] = [];
  for (const date of dates) {
    const list = byDate.get(date)!.filter((r) => r.fwd != null && Number.isFinite(r.fwd));
    if (list.length < minStocks) continue;
    const z = zScoreCross(list.map((r) => r.f));
    const m = mean(list.map((r) => r.fwd!));
    panel.dates.push(date);
    panel.rows.push(list.map((r, j) => ({ sym: r.sym, x: FEATURES.map((k) => z[j][k]), y: r.fwd! - m })));
    for (const r of panel.rows[panel.rows.length - 1]) ys.push(r.y);
  }
  // Winsorize the target across the whole panel so a few takeover jumps cannot steer the fit.
  const w = winsorize(ys, 0.01);
  let k = 0;
  for (const day of panel.rows) for (const r of day) r.y = w[k++];

  const lastDate = dates[dates.length - 1];
  const lastRows = lastDate ? byDate.get(lastDate)! : [];
  return {
    panel,
    latest: { date: lastDate ?? '', rows: Object.fromEntries(lastRows.map((r) => [r.sym, r.f])) },
    ref: refStatsOf(lastRows.map((r) => r.f)),
  };
}
