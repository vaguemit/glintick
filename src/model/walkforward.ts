// Walk-forward training: the model on any test date has been fitted only on rows whose forward
// return had fully played out BEFORE that date (a purge gap of h trading days), and it is refitted
// every few weeks as more history arrives. Every prediction it makes is out of sample.
import { RidgeAccumulator, predict, type RidgeModel } from './ridge';
import { everyKth, mean, spearman, tStat } from './stats';

export type PanelRow = { sym: string; x: number[]; y: number };
/** One entry per trading date, oldest first. y is the stock's forward return minus the universe's. */
export type Panel = { dates: string[]; rows: PanelRow[][] };

export type Prediction = { date: string; sym: string; pred: number; y: number };

export type WalkForwardOptions = {
  /** Forward horizon in trading days (also the purge gap). */
  horizon: number;
  /** Dates of history before the first test date. */
  minTrainDates: number;
  /** Refit every this many dates. */
  refitEvery: number;
  lambda: number;
};

export function walkForward(panel: Panel, o: WalkForwardOptions): { predictions: Prediction[]; fits: number; last?: RidgeModel } {
  const p = panel.rows.find((r) => r.length)?.[0]?.x.length ?? 0;
  const acc = new RidgeAccumulator(p);
  let added = 0; // rows of dates [0, added) are in the accumulator
  let model: RidgeModel | undefined;
  let fits = 0;
  const predictions: Prediction[] = [];
  for (let d = o.minTrainDates; d < panel.dates.length; d++) {
    if (model == null || (d - o.minTrainDates) % o.refitEvery === 0) {
      // A row dated t is usable once its label is known: t + horizon < d.
      const upto = d - o.horizon;
      for (; added < upto; added++) for (const r of panel.rows[added]) acc.add(r.x, r.y);
      if (acc.n < p * 20) continue;
      model = acc.fit(o.lambda);
      fits++;
    }
    for (const r of panel.rows[d]) predictions.push({ date: panel.dates[d], sym: r.sym, pred: predict(model, r.x), y: r.y });
  }
  return { predictions, fits, last: model };
}

export type Scorecard = {
  dates: number;
  predictions: number;
  /** Mean daily rank correlation between prediction and outcome, and its t-statistic on non-overlapping dates. */
  ic: number;
  icT: number;
  /** Top fifth minus bottom fifth, forward excess return in %, and its t-statistic. */
  spread: number;
  spreadT: number;
  /** Share of dates on which the top fifth beat the universe. */
  topHit: number;
  byYear: { year: string; ic: number; spread: number; dates: number }[];
};

/** Group predictions by date and score them; `horizon` thins the dates for the t-statistics. */
export function scorePredictions(preds: Prediction[], horizon: number): Scorecard {
  const byDate = new Map<string, Prediction[]>();
  for (const p of preds) {
    const a = byDate.get(p.date);
    if (a) a.push(p);
    else byDate.set(p.date, [p]);
  }
  const daily: { date: string; ic: number; spread: number; topY: number }[] = [];
  for (const [date, ps] of [...byDate].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    if (ps.length < 10) continue;
    const ic = spearman(ps.map((p) => p.pred), ps.map((p) => p.y));
    const sorted = [...ps].sort((a, b) => a.pred - b.pred);
    const q = Math.max(1, Math.floor(sorted.length / 5));
    const bottom = mean(sorted.slice(0, q).map((p) => p.y));
    const topY = mean(sorted.slice(-q).map((p) => p.y));
    if (Number.isFinite(ic)) daily.push({ date, ic, spread: topY - bottom, topY });
  }
  const thin = everyKth(daily, horizon);
  const years = new Map<string, typeof daily>();
  for (const d of daily) {
    const y = d.date.slice(0, 4);
    years.set(y, [...(years.get(y) ?? []), d]);
  }
  return {
    dates: daily.length,
    predictions: preds.length,
    ic: mean(daily.map((d) => d.ic)),
    icT: tStat(thin.map((d) => d.ic)),
    spread: mean(daily.map((d) => d.spread)),
    spreadT: tStat(thin.map((d) => d.spread)),
    topHit: daily.length ? daily.filter((d) => d.topY > 0).length / daily.length : NaN,
    byYear: [...years].map(([year, ds]) => ({ year, ic: mean(ds.map((d) => d.ic)), spread: mean(ds.map((d) => d.spread)), dates: ds.length })),
  };
}
