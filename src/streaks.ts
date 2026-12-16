// Streaks: runs of consecutive up or down closes. Reports the current run, the longest of each kind,
// and, for runs as long as today's, how the next session went in the past (with how many cases,
// because long runs are rare and a handful of cases says little).
import type { Candle } from './api';
import { candleDate } from './ruleTest';

export type StreakStats = {
  current: { dir: 'up' | 'down' | 'flat'; length: number };
  longestUp: { length: number; endDate: string };
  longestDown: { length: number; endDate: string };
  /** After past runs at least as long as the current one, in the same direction. */
  after?: { cases: number; nextUpShare: number; nextAvgPct: number };
  sentence: string;
};

export function streaks(candles: Candle[]): StreakStats | undefined {
  const cs = [...candles].filter((c) => c.c > 0).sort((a, b) => a.t - b.t);
  if (cs.length < 30) return undefined;
  // run[i]: signed length of the run ending at bar i (+ up, - down, 0 unchanged).
  const run = new Array<number>(cs.length).fill(0);
  for (let i = 1; i < cs.length; i++) {
    const d = cs[i].c - cs[i - 1].c;
    if (d > 0) run[i] = run[i - 1] > 0 ? run[i - 1] + 1 : 1;
    else if (d < 0) run[i] = run[i - 1] < 0 ? run[i - 1] - 1 : -1;
  }
  let maxUp = 0, maxUpAt = 0, maxDown = 0, maxDownAt = 0;
  run.forEach((r, i) => {
    if (r > maxUp) [maxUp, maxUpAt] = [r, i];
    if (-r > maxDown) [maxDown, maxDownAt] = [-r, i];
  });
  const last = run[cs.length - 1];
  const dir: StreakStats['current']['dir'] = last > 0 ? 'up' : last < 0 ? 'down' : 'flat';
  const len = Math.abs(last);

  let after: StreakStats['after'];
  if (len >= 2) {
    const next: number[] = [];
    // Count each past run once: at the bar where it first reached the current length.
    for (let i = 1; i < cs.length - 1; i++) {
      if (dir === 'up' ? run[i] === len : run[i] === -len) next.push((cs[i + 1].c / cs[i].c - 1) * 100);
    }
    if (next.length) after = { cases: next.length, nextUpShare: next.filter((x) => x > 0).length / next.length, nextAvgPct: next.reduce((a, b) => a + b, 0) / next.length };
  }

  const word = dir === 'up' ? 'higher' : 'lower';
  let sentence = dir === 'flat' || len < 2
    ? `No run going: the last close ${dir === 'flat' ? 'was unchanged' : `was ${word} after a move the other way`}.`
    : `It has closed ${word} ${len} sessions in a row.`;
  if (after) {
    sentence += ` In this history that happened ${after.cases} time${after.cases === 1 ? '' : 's'} before; the next session was up ${Math.round(after.nextUpShare * 100)}% of the time (average ${after.nextAvgPct >= 0 ? '+' : ''}${after.nextAvgPct.toFixed(2)}%)${after.cases < 20 ? ', too few cases to lean on' : ''}.`;
  }
  sentence += ` Longest runs: ${maxUp} up (to ${candleDate(cs[maxUpAt].t)}), ${maxDown} down (to ${candleDate(cs[maxDownAt].t)}).`;
  return {
    current: { dir, length: len },
    longestUp: { length: maxUp, endDate: candleDate(cs[maxUpAt].t) },
    longestDown: { length: maxDown, endDate: candleDate(cs[maxDownAt].t) },
    after,
    sentence,
  };
}
