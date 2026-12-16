// Range calibration: replays the simulated 30-day range at past dates (using only the history up
// to each date) and counts how often the real price landed inside it. A well-calibrated range
// holds the real price about 90% of the time in its 5–95% band and 50% in its 25–75% band.
// Test windows overlap when the step is shorter than the horizon, so neighbouring tests are not
// independent; the count is reported with that caveat. Pure: no network, no clock.
import type { Candle } from '../api';
import { monteCarloRange } from './montecarlo';

export type RangeCalibration = {
  days: number;
  /** Past dates tested. */
  tests: number;
  /** % of tests where the real price ended inside the 5–95% band (90 is ideal). */
  inside90: number;
  /** % inside the 25–75% band (50 is ideal). */
  inside50: number;
  /** % of tests that ended below / above the 90% band. */
  below: number;
  above: number;
  /** Average simulated chance of ending higher, and how often it actually did, in %. */
  predictedUp: number;
  actualUp: number;
  sentence: string;
};

const r1 = (x: number) => Math.round(x * 10) / 10;

export function rangeCalibration(candles: Candle[], opts?: { days?: number; step?: number; paths?: number; lookbackDays?: number; volMatch?: boolean }): RangeCalibration | null {
  const days = opts?.days ?? 30;
  const step = Math.max(1, opts?.step ?? 5);
  const paths = opts?.paths ?? 1000;
  const lookback = opts?.lookbackDays ?? 250;
  const closes = candles.filter((c) => Number.isFinite(c.c) && c.c > 0);
  let tests = 0;
  let in90 = 0;
  let in50 = 0;
  let below = 0;
  let above = 0;
  let upPred = 0;
  let upReal = 0;
  for (let i = lookback; i + days < closes.length; i += step) {
    const sim = monteCarloRange(closes.slice(0, i + 1), { days, paths, lookbackDays: lookback, seed: i, volMatch: opts?.volMatch });
    if (!sim) continue;
    const real = closes[i + days].c;
    const { p5, p25, p75, p95 } = sim.percentiles;
    tests++;
    if (real >= p5 && real <= p95) in90++;
    else if (real < p5) below++;
    else above++;
    if (real >= p25 && real <= p75) in50++;
    upPred += sim.probAbove;
    if (real > closes[i].c) upReal++;
  }
  if (tests < 5) return null;
  const pc = (x: number) => r1((x / tests) * 100);
  const c: RangeCalibration = {
    days,
    tests,
    inside90: pc(in90),
    inside50: pc(in50),
    below: pc(below),
    above: pc(above),
    predictedUp: r1((upPred / tests) * 100),
    actualUp: pc(upReal),
    sentence: '',
  };
  const verdict = c.inside90 >= 85 && c.inside90 <= 95 ? 'about as often as it should' : c.inside90 < 85 ? 'less often than the 90% it claims, so treat it as too narrow' : 'more often than 90%, so it has been on the wide side';
  c.sentence = `Checked at ${tests} past dates: the real price ${days} sessions later landed inside the 90% range ${c.inside90}% of the time, ${verdict} (below it ${c.below}%, above it ${c.above}%; inside the middle 50% band ${c.inside50}%). Test windows overlap, so the dates are not independent.`;
  return c;
}
