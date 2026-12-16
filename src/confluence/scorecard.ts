// The Confluence score's track record, from `npm run confluence:eval` (server/confluence-eval.ts):
// the score replayed every 5 trading days over 10 years of today's Nifty 50 members, no lookahead,
// compared with what each stock did over the next 20 trading days. Re-run the script and update
// these numbers when the scoring rules or the data change. Last run: 16 Dec 2026.

export const SCORECARD = {
  universe: "today's Nifty 50 members",
  from: '2017-12-19',
  to: '2026-11-06',
  readings: 21_078,
  dates: 438,
  horizonDays: 20,
  /** Average per-date rank correlation between score and next-20-day return vs the other stocks. */
  rankCorrelation: -0.028,
  rankCorrelationT: -1.3,
  /** Top fifth of scores minus bottom fifth, average 20-day return in percentage points. */
  topMinusBottomPct: -0.53,
  /** Share of dates on which the top fifth beat the bottom fifth. */
  topWinsPct: 48,
  /** Rank correlation between the average score across stocks and the next-20-day market move. */
  marketTimingCorrelation: 0.006,
  streamsTested: 'trend, market regime, breadth & sector and global backdrop',
  notTested: 'News sentiment could not be tested: past headlines are not archived.',
  biases: "Survivorship (today's index members only) and price returns without dividends.",
  sources: 'Stock prices from Yahoo Finance (adjusted for splits and demergers), checked against EquityPandit and repaired on 60 bad days; index levels and India VIX from Investing.com.',
  /** The simulated 30-day range, replayed every 20 sessions for every stock. */
  range: { tests: 5293, inside90: 86.3, inside50: 46.9, below: 8.0, above: 5.7, volMatchedInside90: 84.2 },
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

/** The simulated range's 10-year record in one sentence. */
export function rangeScorecardSentence(): string {
  const r = SCORECARD.range;
  return `The simulated 30-day range, replayed ${r.tests.toLocaleString('en-IN')} times on the same 10 years, held the real price ${r.inside90}% of the time in its 90% band (a little narrow: below it ${r.below}%, above it ${r.above}%) and ${r.inside50}% in its middle 50% band. A version that matched today's volatility did worse (${r.volMatchedInside90}%), so the plain one is used.`;
}
