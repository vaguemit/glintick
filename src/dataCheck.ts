// Cross-source price check: compares the recent daily closes from two sources (Yahoo, which the app
// shows, and EquityPandit) date by date and says plainly whether they agree. A steady gap on every
// day usually means one source has adjusted for a corporate action; single-day gaps are data errors.
// Pure: no network, no clock.
import type { Candle } from './api';
import { candleDate } from './ruleTest';

export type CloseDiff = { date: string; primary: number; reference: number; pct: number };
export type DataCheck = {
  /** Dates both sources have. */
  overlap: number;
  /** Dates within the tolerance. */
  matched: number;
  differing: CloseDiff[];
  /** 'match' (all within tolerance), 'offset' (every day off by about the same factor), 'mismatch' (some days off), 'no-overlap'. */
  verdict: 'match' | 'offset' | 'mismatch' | 'no-overlap';
  sentence: string;
};

export function compareCloses(primary: Candle[], reference: Candle[], opts?: { days?: number; tolerancePct?: number; primaryName?: string; referenceName?: string }): DataCheck {
  const days = opts?.days ?? 20;
  const tol = opts?.tolerancePct ?? 0.25;
  const pn = opts?.primaryName ?? 'Yahoo';
  const rn = opts?.referenceName ?? 'EquityPandit';
  const ref = new Map(reference.map((c) => [candleDate(c.t), c.c]));
  // One bar per date (the last one), so intraday bars can't be mistaken for daily closes.
  const byDate = new Map<string, Candle>();
  for (const c of [...primary].sort((a, b) => a.t - b.t)) byDate.set(candleDate(c.t), c);
  const recent = [...byDate.values()].slice(-days);
  const pairs = recent.map((c) => ({ date: candleDate(c.t), primary: c.c, reference: ref.get(candleDate(c.t)) })).filter((p): p is { date: string; primary: number; reference: number } => p.reference != null && p.reference > 0 && p.primary > 0);
  if (!pairs.length) return { overlap: 0, matched: 0, differing: [], verdict: 'no-overlap', sentence: `No recent dates in common between ${pn} and ${rn}.` };
  const diffs = pairs.map((p) => ({ ...p, pct: Math.round((p.primary / p.reference - 1) * 10000) / 100 }));
  const differing = diffs.filter((d) => Math.abs(d.pct) > tol);
  const matched = diffs.length - differing.length;
  let verdict: DataCheck['verdict'] = differing.length === 0 ? 'match' : 'mismatch';
  if (differing.length === diffs.length && diffs.length >= 3) {
    const pcts = diffs.map((d) => d.pct);
    if (Math.max(...pcts) - Math.min(...pcts) <= tol) verdict = 'offset';
  }
  const sentence =
    verdict === 'match'
      ? `The last ${diffs.length} closes match ${rn} within ${tol}%.`
      : verdict === 'offset'
        ? `${pn} and ${rn} differ by a steady ${Math.abs(diffs[0].pct).toFixed(2)}% on every one of the last ${diffs.length} days, which usually means one of them has adjusted for a corporate action.`
        : `${matched} of the last ${diffs.length} closes match ${rn}; ${differing.length} differ by more than ${tol}% (${differing
            .slice(-3)
            .map((d) => `${d.date}: ${d.pct > 0 ? '+' : ''}${d.pct}%`)
            .join(', ')}).`;
  return { overlap: diffs.length, matched, differing, verdict, sentence };
}
