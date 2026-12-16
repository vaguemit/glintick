// Small statistics helpers for the model's honest scorecard.

export const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);

export function sd(xs: number[]) {
  const m = mean(xs);
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / Math.max(1, xs.length - 1));
}

/** Average ranks (ties share the mean rank), 0-based. */
export function ranks(xs: number[]): number[] {
  const order = xs.map((x, i) => [x, i] as const).sort((a, b) => a[0] - b[0]);
  const r = new Array<number>(xs.length);
  for (let i = 0; i < order.length; ) {
    let j = i;
    while (j + 1 < order.length && order[j + 1][0] === order[i][0]) j++;
    for (let k = i; k <= j; k++) r[order[k][1]] = (i + j) / 2;
    i = j + 1;
  }
  return r;
}

export function pearson(a: number[], b: number[]) {
  const ma = mean(a), mb = mean(b);
  let num = 0, da = 0, db = 0;
  for (let i = 0; i < a.length; i++) {
    num += (a[i] - ma) * (b[i] - mb);
    da += (a[i] - ma) ** 2;
    db += (b[i] - mb) ** 2;
  }
  return da && db ? num / Math.sqrt(da * db) : NaN;
}

export const spearman = (a: number[], b: number[]) => pearson(ranks(a), ranks(b));

/** t-statistic of a mean against zero. */
export function tStat(xs: number[]) {
  const s = sd(xs);
  return xs.length > 1 && s > 0 ? mean(xs) / (s / Math.sqrt(xs.length)) : NaN;
}

/** Every k-th item, so 20-day returns measured every day are not counted twenty times over. */
export const everyKth = <T>(xs: T[], k: number) => xs.filter((_, i) => i % Math.max(1, k) === 0);

/** Clip to the [lo, hi] quantiles, so a handful of extreme returns cannot steer the fit. */
export function winsorize(xs: number[], q = 0.01): number[] {
  if (xs.length < 3) return [...xs];
  const s = [...xs].sort((a, b) => a - b);
  const lo = s[Math.floor(q * (s.length - 1))];
  const hi = s[Math.ceil((1 - q) * (s.length - 1))];
  return xs.map((x) => Math.max(lo, Math.min(hi, x)));
}
