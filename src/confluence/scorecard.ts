// The Confluence score's track record, from `npm run confluence:eval` (server/confluence-eval.ts):
// the score replayed every 5 trading days over 10 years of today's Nifty 50 members, no lookahead,
// compared with what each stock did over the next 20 trading days. Re-run the script and update
// these numbers when the scoring rules change.

export const SCORECARD = {
  universe: "today's Nifty 50 members",
  from: '2017-12-14',
  to: '2026-11-05',
  readings: 21_122,
  dates: 439,
  horizonDays: 20,
  /** Average per-date rank correlation between score and next-20-day return vs the other stocks. */
  rankCorrelation: -0.019,
  rankCorrelationT: -1.3,
  /** Top fifth of scores minus bottom fifth, average 20-day return in percentage points. */
  topMinusBottomPct: -0.32,
  /** Share of dates on which the top fifth beat the bottom fifth. */
  topWinsPct: 48,
  /** Rank correlation between the average score across stocks and the next-20-day market move. */
  marketTimingCorrelation: -0.118,
  streamsTested: 'trend, market regime, breadth & sector and global backdrop',
  notTested: 'News sentiment could not be tested: past headlines are not archived.',
  biases: "Survivorship (today's index members only) and price returns without dividends.",
  command: 'npm run confluence:eval',
} as const;

const fmtDate = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { month: 'short', year: 'numeric', timeZone: 'UTC' });

/** The one-paragraph verdict shown next to the score. */
export function scorecardSentence(): string {
  const s = SCORECARD;
  return `Tested on ${s.readings.toLocaleString('en-IN')} readings of ${s.universe}, ${fmtDate(s.from)} to ${fmtDate(s.to)}: higher scores did not lead to better ${s.horizonDays}-day returns (rank correlation ${s.rankCorrelation.toFixed(3).replace('-', '−')}; the top fifth of scores trailed the bottom fifth by ${Math.abs(s.topMinusBottomPct).toFixed(2)} percentage points per ${s.horizonDays} days). Read the score as a description of today, not a forecast.`;
}

/** Shorter form for tight spaces. */
export function scorecardShort(): string {
  const s = SCORECARD;
  return `10-year test, ${s.readings.toLocaleString('en-IN')} readings: the score did not predict ${s.horizonDays}-day returns.`;
}
