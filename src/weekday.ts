// Day-of-week returns: the average close-to-close move on Mondays, Tuesdays and so on, in Indian time,
// with t-statistics. Weekday effects in large markets are mostly folklore; the numbers show how much.
import type { Candle } from './api';

export const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'] as const;
export type WeekdayStat = { day: (typeof WEEKDAYS)[number]; sessions: number; avgPct: number; upShare: number; t: number };

const IST = 5.5 * 3600;

export function weekdayReturns(candles: Candle[]): { rows: WeekdayStat[]; sentence: string } | undefined {
  const cs = [...candles].filter((c) => c.c > 0).sort((a, b) => a.t - b.t);
  if (cs.length < 60) return undefined;
  const by: number[][] = WEEKDAYS.map(() => []);
  for (let i = 1; i < cs.length; i++) {
    const wd = new Date((cs[i].t + IST) * 1000).getUTCDay(); // 0 Sun .. 6 Sat
    if (wd < 1 || wd > 5) continue; // the odd special weekend session (Muhurat, budget day) is left out
    by[wd - 1].push((cs[i].c / cs[i - 1].c - 1) * 100);
  }
  const rows = WEEKDAYS.map((day, k) => {
    const xs = by[k];
    const n = xs.length;
    const m = n ? xs.reduce((a, b) => a + b, 0) / n : NaN;
    const sd = n > 1 ? Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / (n - 1)) : NaN;
    return { day, sessions: n, avgPct: m, upShare: n ? xs.filter((x) => x > 0).length / n : NaN, t: sd > 0 ? m / (sd / Math.sqrt(n)) : NaN };
  });
  const best = rows.reduce((a, b) => (b.avgPct > a.avgPct ? b : a));
  const worst = rows.reduce((a, b) => (b.avgPct < a.avgPct ? b : a));
  const anySig = rows.some((r) => Math.abs(r.t) >= 2);
  const f = (x: number) => `${x >= 0 ? '+' : ''}${x.toFixed(2)}%`;
  const sentence = `Best average day: ${best.day} (${f(best.avgPct)}); weakest: ${worst.day} (${f(worst.avgPct)}), over about ${Math.round(cs.length / 5)} weeks. ${anySig ? 'One day stands out from zero (|t| ≥ 2), but with five days tested that happens by chance about one time in four.' : 'None differs from zero by more than chance.'}`;
  return { rows, sentence };
}
