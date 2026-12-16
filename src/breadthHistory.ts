// Market breadth over time from the index members' own daily closes: the share above their 50-day
// and 200-day averages each session, and the advance/decline line (running total of rising minus
// falling members). Pure: no network, no clock.
import type { Candle } from './api';
import { candleDate } from './ruleTest';

export type BreadthPoint = {
  date: string;
  /** % of members with data that closed above their 50-day / 200-day average. */
  above50: number | null;
  above200: number | null;
  advancing: number;
  declining: number;
  /** Running total of advancing minus declining from the first session shown. */
  adLine: number;
  /** Members with a close that session. */
  members: number;
};

export type BreadthHistory = { points: BreadthPoint[]; members: number; sentence: string };

type Series = { closes: Map<string, number>; dates: string[] };

function series(cs: Candle[]): Series {
  const closes = new Map<string, number>();
  for (const c of [...cs].sort((a, b) => a.t - b.t)) if (Number.isFinite(c.c) && c.c > 0) closes.set(candleDate(c.t), c.c);
  return { closes, dates: [...closes.keys()].sort() };
}

/** Breadth for the last `sessions` dates of `index` (the calendar), from each member's candles. */
export function breadthHistory(members: Candle[][], index: Candle[], opts?: { sessions?: number }): BreadthHistory {
  const sessions = opts?.sessions ?? 250;
  const cal = series(index).dates;
  const ms = members.map(series).filter((m) => m.dates.length > 20);
  // Per member: position of each date and running sums for quick moving averages.
  const prepared = ms.map((m) => {
    const pos = new Map(m.dates.map((d, i) => [d, i]));
    const vals = m.dates.map((d) => m.closes.get(d)!);
    const sums = new Float64Array(vals.length + 1);
    vals.forEach((v, i) => (sums[i + 1] = sums[i] + v));
    return { pos, vals, sums };
  });
  const avg = (p: (typeof prepared)[number], i: number, k: number) => (i + 1 >= k ? (p.sums[i + 1] - p.sums[i + 1 - k]) / k : null);
  const points: BreadthPoint[] = [];
  let ad = 0;
  for (const date of cal.slice(-sessions)) {
    let n = 0;
    let a50 = 0;
    let n50 = 0;
    let a200 = 0;
    let n200 = 0;
    let adv = 0;
    let dec = 0;
    for (const p of prepared) {
      const i = p.pos.get(date);
      if (i == null) continue;
      n++;
      const c = p.vals[i];
      const m50 = avg(p, i, 50);
      const m200 = avg(p, i, 200);
      if (m50 != null) {
        n50++;
        if (c > m50) a50++;
      }
      if (m200 != null) {
        n200++;
        if (c > m200) a200++;
      }
      if (i >= 1) {
        if (c > p.vals[i - 1]) adv++;
        else if (c < p.vals[i - 1]) dec++;
      }
    }
    if (!n) continue;
    ad += adv - dec;
    points.push({
      date,
      above50: n50 >= 10 ? Math.round((a50 / n50) * 100) : null,
      above200: n200 >= 10 ? Math.round((a200 / n200) * 100) : null,
      advancing: adv,
      declining: dec,
      adLine: ad,
      members: n,
    });
  }
  const last = points[points.length - 1];
  const monthAgo = points[Math.max(0, points.length - 22)];
  let sentence = 'Not enough member history to read breadth.';
  if (last && last.above50 != null) {
    const change = monthAgo?.above50 != null ? last.above50 - monthAgo.above50 : null;
    sentence = `${last.above50}% of members are above their 50-day average${last.above200 != null ? ` and ${last.above200}% above their 200-day` : ''}${change != null ? `; a month ago it was ${monthAgo.above50}% (${change >= 0 ? 'up' : 'down'} ${Math.abs(change)} points)` : ''}. The advance/decline line is ${last.adLine >= 0 ? 'up' : 'down'} ${Math.abs(last.adLine)} over the period shown.`;
  }
  return { points, members: ms.length, sentence };
}
