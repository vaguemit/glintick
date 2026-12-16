// Trains Glintick's learned model on EquityPandit stock history and the Investing.com Nifty 50, and
// tests it walk-forward so every number in its record is out of sample.
//
//   npm run model:train                (20-day horizon, writes src/model/trained.ts)
//   npm run model:train -- --dry       (report only, write nothing)
//
// Data (both used with the sites' permission, credited in the app):
//   - stocks: EquityPandit daily OHLC and volume (~5 years), put on a split-adjusted basis using
//     Yahoo's adjusted closes; stocks EquityPandit doesn't carry use Yahoo's 5 years instead.
//   - index: Investing.com's Nifty 50 (10 years), for relative strength and beta.
// Known biases, reported with the results: the universe is TODAY's Nifty 50 (survivorship), and
// prices are not dividend-adjusted.
import { writeFileSync } from 'node:fs';
import { installYahooCookieJar } from './yahoo.ts';

installYahooCookieJar();
const { NIFTY50 } = await import('../src/market.ts');
const { SourceBlocked, adjustForSplits, equityPanditHistory, investingHistory } = await import('./history-sources.ts');
const { yahooDaily } = await import('./eval-data.ts');
const { FEATURES, FEATURE_LABEL } = await import('../src/model/features.ts');
const { buildPanel } = await import('../src/model/panel.ts');
const { scorePredictions, walkForward } = await import('../src/model/walkforward.ts');
const { fitRidge } = await import('../src/model/ridge.ts');
type Candle = import('../src/api.ts').Candle;
type Prediction = import('../src/model/walkforward.ts').Prediction;

const arg = (name: string, def: number) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? Number(process.argv[i + 1]) : def;
};
const H = arg('horizon', 20);
const LAMBDA = arg('lambda', 0.05); // fixed in advance, not tuned on the test results
const MIN_TRAIN = 252;
const REFIT = 21;
const DRY = process.argv.includes('--dry');

const f = (x: number, d = 3) => (Number.isFinite(x) ? x.toFixed(d) : '—');
const pct = (x: number, d = 2) => (Number.isFinite(x) ? `${x >= 0 ? '+' : ''}${x.toFixed(d)}%` : '—');

console.log(`Glintick model: ${H}-day forward excess return, ridge λ=${LAMBDA}, refit every ${REFIT} days.`);
let index: Candle[] = [];
try {
  index = await investingHistory('^NSEI', 10);
} catch (e) {
  console.error(`  Investing.com: ${e instanceof Error ? e.message : e}`);
}
const indexSource = index.length > 300 ? 'Investing.com' : 'Yahoo';
if (index.length <= 300) index = await yahooDaily('^NSEI', 10);

const stocks: Record<string, Candle[]> = {};
const source: Record<string, string> = {};
const actions: Record<string, string[]> = {};
let panditOn = true;
for (const sym of NIFTY50) {
  const yahoo = await yahooDaily(sym, 10);
  let cs: Candle[] = [];
  if (panditOn) {
    try {
      const raw = await equityPanditHistory(sym);
      if (raw.length > 300) {
        const adj = adjustForSplits(raw, yahoo);
        cs = adj.candles;
        actions[sym] = adj.actions;
        source[sym] = 'EquityPandit';
      }
    } catch (e) {
      if (e instanceof SourceBlocked) panditOn = false;
    }
  }
  if (!cs.length) {
    // Same five-year window as EquityPandit, so every stock is trained on the same period.
    const cut = Date.now() / 1000 - 5 * 365.25 * 86400;
    cs = yahoo.filter((c) => c.t >= cut);
    source[sym] = 'Yahoo';
  }
  if (cs.length > 300) stocks[sym] = cs;
  process.stdout.write('.');
}
console.log();

const built = buildPanel(stocks, index, H);
const { panel } = built;
const nRows = panel.rows.reduce((a, r) => a + r.length, 0);
console.log(`${Object.keys(stocks).length} stocks, ${panel.dates.length} dates (${panel.dates[0]} to ${panel.dates.at(-1)}), ${nRows} rows.`);
const fromPandit = Object.values(source).filter((s) => s === 'EquityPandit').length;
console.log(`Stocks from EquityPandit: ${fromPandit}; Yahoo: ${Object.keys(source).length - fromPandit}. Index: ${indexSource}.`);
const withActions = Object.entries(actions).filter(([, a]) => a.length);
if (withActions.length) console.log(`Corporate actions adjusted: ${withActions.map(([s, a]) => `${s.replace('.NS', '')} ${a.join(' ')}`).join('; ')}`);

// ---- the model, walk-forward
const wf = walkForward(panel, { horizon: H, minTrainDates: MIN_TRAIN, refitEvery: REFIT, lambda: LAMBDA });
const card = scorePredictions(wf.predictions, H);
console.log(`\n## Out of sample (${card.dates} dates, ${wf.fits} refits)`);
console.log(`  Rank correlation (IC): ${f(card.ic)}  t ${f(card.icT, 1)}`);
console.log(`  Top fifth minus bottom fifth: ${pct(card.spread)} over ${H} days  t ${f(card.spreadT, 1)}`);
console.log(`  Top fifth beat the average on ${f(card.topHit * 100, 1)}% of dates`);
for (const y of card.byYear) console.log(`    ${y.year}: IC ${f(y.ic)}, spread ${pct(y.spread)} (${y.dates} dates)`);

// ---- baselines: each feature on its own, on exactly the same test dates
const testDates = new Set(wf.predictions.map((p) => p.date));
const baselines: { feature: string; ic: number; icT: number; spread: number }[] = [];
for (let k = 0; k < FEATURES.length; k++) {
  const preds: Prediction[] = [];
  panel.dates.forEach((date, d) => {
    if (testDates.has(date)) for (const r of panel.rows[d]) preds.push({ date, sym: r.sym, pred: r.x[k], y: r.y });
  });
  const s = scorePredictions(preds, H);
  baselines.push({ feature: FEATURES[k], ic: s.ic, icT: s.icT, spread: s.spread });
}
console.log('\n## Each feature alone (same dates; a negative IC means the opposite worked)');
for (const b of [...baselines].sort((a, z) => Math.abs(z.ic) - Math.abs(a.ic))) {
  console.log(`  ${b.feature.padEnd(12)} IC ${f(b.ic).padStart(6)}  t ${f(b.icT, 1).padStart(5)}  spread ${pct(b.spread)}`);
}

// ---- other horizons, same method, so the record is not only about one holding period
const otherHorizons: { horizon: number; dates: number; ic: number; icT: number; spread: number }[] = [];
for (const h of [5, 60].filter((x) => x !== H)) {
  const p = buildPanel(stocks, index, h).panel;
  const c = scorePredictions(walkForward(p, { horizon: h, minTrainDates: MIN_TRAIN, refitEvery: REFIT, lambda: LAMBDA }).predictions, h);
  otherHorizons.push({ horizon: h, dates: c.dates, ic: c.ic, icT: c.icT, spread: c.spread });
}
console.log('\n## Other horizons (out of sample)');
for (const o of otherHorizons) console.log(`  ${String(o.horizon).padStart(2)} days: IC ${f(o.ic)}  t ${f(o.icT, 1)}  spread ${pct(o.spread)} (${o.dates} dates)`);

// ---- the final model, fitted on everything, for live readings
const X: number[][] = [];
const y: number[] = [];
for (const day of panel.rows) for (const r of day) {
  X.push(r.x);
  y.push(r.y);
}
const final = fitRidge(X, y, LAMBDA);
console.log('\n## Final weights (per 1 standard deviation, in % of 20-day excess return)');
FEATURES.map((k, i) => [k, final.weights[i]] as const)
  .sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]))
  .forEach(([k, w]) => console.log(`  ${k.padEnd(12)} ${w >= 0 ? '+' : ''}${w.toFixed(3)}  ${FEATURE_LABEL[k]}`));

const round = (x: number, d = 4) => Math.round(x * 10 ** d) / 10 ** d;
const trained = {
  trainedAt: new Date().toISOString().slice(0, 10),
  horizon: H,
  lambda: LAMBDA,
  sources: { stocks: `EquityPandit (${fromPandit} stocks, split-adjusted using Yahoo)`, yahooStocks: Object.keys(source).length - fromPandit, index: indexSource },
  period: { from: panel.dates[0], to: panel.dates.at(-1)!, dates: panel.dates.length, rows: nRows, stocks: Object.keys(stocks).length },
  features: [...FEATURES],
  intercept: round(final.intercept),
  weights: final.weights.map((w) => round(w)),
  ref: { date: built.latest.date, stats: Object.fromEntries(FEATURES.map((k) => [k, { mean: round(built.ref[k].mean), sd: round(built.ref[k].sd) }])) },
  outOfSample: {
    from: wf.predictions[0]?.date, to: wf.predictions.at(-1)?.date,
    dates: card.dates, predictions: card.predictions,
    ic: round(card.ic), icT: round(card.icT, 2), spread: round(card.spread, 3), spreadT: round(card.spreadT, 2), topHit: round(card.topHit, 3),
    byYear: card.byYear.map((b) => ({ year: b.year, ic: round(b.ic), spread: round(b.spread, 3), dates: b.dates })),
  },
  baselines: baselines.map((b) => ({ feature: b.feature, ic: round(b.ic), icT: round(b.icT, 2) })),
  otherHorizons: otherHorizons.map((o) => ({ horizon: o.horizon, dates: o.dates, ic: round(o.ic), icT: round(o.icT, 2), spread: round(o.spread, 3) })),
};
if (DRY) {
  console.log('\n--dry: nothing written.');
} else {
  const file = new URL('../src/model/trained.ts', import.meta.url);
  writeFileSync(
    file,
    `// Written by \`npm run model:train\` (server/model-train.ts). Do not edit by hand: rerun the trainer.\n` +
      `// Every figure under outOfSample comes from walk-forward predictions on dates the model had not seen.\n` +
      `export const TRAINED = ${JSON.stringify(trained, null, 2)} as const;\n`,
  );
  console.log(`\nWrote src/model/trained.ts`);
}
