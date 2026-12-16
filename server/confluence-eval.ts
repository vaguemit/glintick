// Does the Confluence score mean anything? Replays it over years of Nifty 50 history and checks
// whether higher scores were followed by better returns.
//
//   npm run confluence:eval            (10 years, samples every 5 trading days)
//   npm run confluence:eval -- --years 6 --step 5
//   npm run confluence:eval -- --sources yahoo   (Yahoo only, as before the extra sources)
//
// No lookahead: every reading on day D uses only candles up to D's close. Global factors use the
// last close BEFORE D (the US, FX and crude trade after India closes); Asia uses D itself (it closes
// before India). Forward returns run from D's close to the close h trading days later.
// News sentiment cannot be replayed (there is no archive of past headlines), so the replayed score
// is built from the other four streams, exactly as combineStreams would with news unavailable.
// Known biases, reported with the results: the universe is TODAY's Nifty 50 (survivorship), and
// closes are split-adjusted but not dividend-adjusted.
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { installYahooCookieJar } from './yahoo.ts';

installYahooCookieJar();
const { fetchSummary } = await import('../src/api.ts');
const { NIFTY50 } = await import('../src/market.ts');
const { stockReport } = await import('../src/report.ts');
const { candleDate } = await import('../src/ruleTest.ts');
const { classifyRegime, regimeStream } = await import('../src/confluence/regime.ts');
const { breadthStream, combineStreams, globalStream, trendStream } = await import('../src/confluence/streams.ts');
const { SECTOR_INDEX, GLOBAL_SYMBOLS } = await import('../src/confluence/build.ts');
const { INVESTING_IDS, SourceBlocked, equityPanditHistory, investingHistory, repairWithReference } = await import('./history-sources.ts');
const { rangeCalibration } = await import('../src/confluence/calibration.ts');
const { timeframeAlignment } = await import('../src/confluence/timeframes.ts');
type Candle = import('../src/api.ts').Candle;
type StreamReading = import('../src/confluence/types.ts').StreamReading;

// ------------------------------------------------------------------ args
const arg = (name: string, def: number) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? Number(process.argv[i + 1]) : def;
};
const YEARS = arg('years', 10);
const STEP = arg('step', 5);
const HORIZONS = [5, 20, 60];
const MAIN_H = 20;
const LOOKBACK = 252; // the app reads one year of daily candles
const CACHE = process.env.GLINTICK_EVAL_CACHE ?? join(homedir(), '.glintick', 'eval-cache');
mkdirSync(CACHE, { recursive: true });

// ------------------------------------------------------------------ data (cached on disk)
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function candles(symbol: string): Promise<Candle[]> {
  const file = join(CACHE, `${symbol.replace(/[^A-Za-z0-9.&-]/g, '_')}-${YEARS}y.json`);
  if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8'));
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1d&range=${YEARS}y`;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const r = (await res.json())?.chart?.result?.[0];
      const q = r?.indicators?.quote?.[0] ?? {};
      const out: Candle[] = [];
      (r?.timestamp ?? []).forEach((t: number, i: number) => {
        const c = q.close?.[i];
        if (c == null || !(c > 0)) return;
        const o = q.open?.[i] ?? c;
        out.push({ t, o, h: q.high?.[i] ?? Math.max(o, c), l: q.low?.[i] ?? Math.min(o, c), c, v: q.volume?.[i] ?? 0 });
      });
      writeFileSync(file, JSON.stringify(out));
      return out;
    } catch (e) {
      if (attempt === 2) {
        console.error(`  ${symbol}: ${e instanceof Error ? e.message : e}`);
        return [];
      }
      await sleep(1500 * (attempt + 1));
    }
  }
  return [];
}

async function sectors(symbols: string[]): Promise<Record<string, string | undefined>> {
  const file = join(CACHE, 'sectors.json');
  const cached: Record<string, string | undefined> = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
  for (const s of symbols) {
    if (s in cached) continue;
    try {
      cached[s] = (await fetchSummary(s)).profile?.sector;
    } catch {
      cached[s] = undefined;
    }
  }
  writeFileSync(file, JSON.stringify(cached));
  return cached;
}

/** One close per calendar date (UTC), oldest first. */
type Series = { dates: string[]; candles: Candle[]; idx: Map<string, number> };
function series(cs: Candle[]): Series {
  const m = new Map<string, Candle>();
  for (const c of [...cs].sort((a, b) => a.t - b.t)) m.set(candleDate(c.t), c);
  const dates = [...m.keys()].sort();
  return { dates, candles: dates.map((d) => m.get(d)!), idx: new Map(dates.map((d, i) => [d, i])) };
}
/** Index of the last bar on or before (strict=false) / strictly before (strict=true) a date. */
function before(s: Series, date: string, strict: boolean): number {
  let lo = 0, hi = s.dates.length - 1, ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (strict ? s.dates[mid] < date : s.dates[mid] <= date) {
      ans = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return ans;
}
const dayPct = (s: Series, i: number) => (i >= 1 ? (s.candles[i].c / s.candles[i - 1].c - 1) * 100 : undefined);

// ------------------------------------------------------------------ stats
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);
const sd = (xs: number[]) => {
  const m = mean(xs);
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / Math.max(1, xs.length - 1));
};
function ranks(xs: number[]): number[] {
  const order = xs.map((x, i) => [x, i] as const).sort((a, b) => a[0] - b[0]);
  const r = new Array(xs.length);
  for (let i = 0; i < order.length; ) {
    let j = i;
    while (j + 1 < order.length && order[j + 1][0] === order[i][0]) j++;
    for (let k = i; k <= j; k++) r[order[k][1]] = (i + j) / 2;
    i = j + 1;
  }
  return r;
}
function pearson(a: number[], b: number[]) {
  const ma = mean(a), mb = mean(b);
  let num = 0, da = 0, db = 0;
  for (let i = 0; i < a.length; i++) {
    num += (a[i] - ma) * (b[i] - mb);
    da += (a[i] - ma) ** 2;
    db += (b[i] - mb) ** 2;
  }
  return da && db ? num / Math.sqrt(da * db) : NaN;
}
const spearman = (a: number[], b: number[]) => pearson(ranks(a), ranks(b));
const f = (x: number, d = 2) => (Number.isFinite(x) ? x.toFixed(d) : '—');
const pct = (x: number, d = 2) => (Number.isFinite(x) ? `${x >= 0 ? '+' : ''}${x.toFixed(d)}%` : '—');

// ------------------------------------------------------------------ main
console.log(`Glintick Confluence evaluation: Nifty 50, ${YEARS} years, every ${STEP} trading days. Cache: ${CACHE}`);
const sectorSyms = [...new Set(Object.values(SECTOR_INDEX).map((x) => x.symbol))];
const others = ['^NSEI', '^INDIAVIX', ...sectorSyms, ...GLOBAL_SYMBOLS];
const data: Record<string, Series> = {};
// Index history from Investing.com and stock prices repaired against EquityPandit (both used with
// the sites' permission, credited in the app), unless --sources yahoo. A refusal from either site
// switches that site off for the rest of the run; Yahoo is the fallback.
const useExtra = !process.argv.includes('yahoo');
let investingOn = useExtra;
let panditOn = useExtra;
const sourceOf: Record<string, string> = {};
const repairs: Record<string, string[]> = {};
const noPandit: string[] = [];
for (const s of [...others, ...NIFTY50]) {
  let cs = await candles(s);
  sourceOf[s] = 'Yahoo';
  if (investingOn && INVESTING_IDS[s]) {
    try {
      const inv = await investingHistory(s, YEARS);
      if (inv.length > 300 && inv.length >= cs.length * 0.9) {
        cs = inv;
        sourceOf[s] = 'Investing.com';
      }
    } catch (e) {
      console.error(`\n  ${s}: ${e instanceof Error ? e.message : e}`);
      if (e instanceof SourceBlocked) investingOn = false;
    }
  }
  if (panditOn && NIFTY50.includes(s)) {
    try {
      const ref = await equityPanditHistory(s);
      if (ref.length) {
        const fixed = repairWithReference(cs, ref);
        cs = fixed.candles;
        repairs[s] = fixed.repaired;
        sourceOf[s] = `Yahoo, checked against EquityPandit on ${fixed.overlap} days`;
      } else noPandit.push(s);
    } catch (e) {
      noPandit.push(s);
      console.error(`\n  ${s}: ${e instanceof Error ? e.message : e}`);
      if (e instanceof SourceBlocked) panditOn = false;
    }
  }
  data[s] = series(cs);
  process.stdout.write('.');
}
console.log();
const sectorOf = await sectors(NIFTY50);
const missing = [...others, ...NIFTY50].filter((s) => data[s].dates.length < 300);
if (missing.length) console.log(`Short or missing history (used where available): ${missing.join(', ')}`);

const nifty = data['^NSEI'];
const vix = data['^INDIAVIX'];
const universe = NIFTY50.filter((s) => data[s].dates.length > LOOKBACK + MAIN_H);

type Row = {
  date: string; sym: string; score: number; dir: string;
  streams: Record<string, number>; fwd: Record<number, number>; excess: Record<number, number>;
  /** Reference signals for checking the harness: past 20-day return, 12-month return skipping the last month. */
  past20: number; mom12_1?: number;
  /** Coherence 0..100 and the daily/weekly/monthly trend direction on this date. */
  coherence: number; tf: string;
};
const rows: Row[] = [];
const marketRows: { date: string; regime: number; global: number; avgScore: number; fwd: Record<number, number> }[] = [];

for (let di = LOOKBACK; di < nifty.dates.length; di += STEP) {
  const date = nifty.dates[di];
  // ---- market-wide inputs for this date
  const indexHist = nifty.candles.slice(Math.max(0, di + 1 - 260), di + 1);
  const vi = before(vix, date, false);
  const vixHist = vi >= 0 ? vix.candles.slice(Math.max(0, vi + 1 - 252), vi + 1).map((c) => c.c) : [];
  const vixNow = vi >= 0 && vix.dates[vi] === date ? vix.candles[vi].c : undefined;

  let adv = 0, dec = 0;
  for (const s of NIFTY50) {
    const i = data[s].idx.get(date);
    const p = i != null ? dayPct(data[s], i) : undefined;
    if (p != null && p > 0) adv++;
    else if (p != null && p < 0) dec++;
  }
  const breadth = adv + dec >= 10 ? { advancing: adv, declining: dec } : undefined;

  let regimeR: StreamReading;
  try {
    regimeR = regimeStream(classifyRegime({ index: indexHist, indexLabel: 'Nifty 50', vix: vixNow, vixHistory: vixHist.length ? vixHist : undefined, breadth }));
  } catch {
    continue;
  }
  const g = (sym: string, strict: boolean) => {
    const s = data[sym];
    const i = before(s, date, strict);
    return i >= 1 ? dayPct(s, i) : undefined;
  };
  const tnxI = before(data['^TNX'], date, true);
  const asia = [g('^N225', false), g('^HSI', false)].filter((x): x is number => x != null);
  const globalR = globalStream({
    isIndian: true,
    usIndexPct: g('^GSPC', true),
    asiaPct: asia.length ? mean(asia) : undefined,
    usdinrPct: g('USDINR=X', true),
    crudePct: g('CL=F', true),
    us10yChangeBp: tnxI >= 1 ? Math.round((data['^TNX'].candles[tnxI].c - data['^TNX'].candles[tnxI - 1].c) * 1000) / 10 : undefined,
    dollarIndexPct: g('DX-Y.NYB', true),
  });
  const niftyPct = dayPct(nifty, di);

  // ---- per stock
  const dayRows: Row[] = [];
  for (const sym of universe) {
    const s = data[sym];
    const i = s.idx.get(date);
    if (i == null || i < LOOKBACK) continue;
    const fwd: Record<number, number> = {};
    for (const h of HORIZONS) if (i + h < s.candles.length) fwd[h] = (s.candles[i + h].c / s.candles[i].c - 1) * 100;
    if (fwd[MAIN_H] == null) continue;
    const daily = s.candles.slice(i + 1 - LOOKBACK, i + 1);
    const c = s.candles[i];
    const changePct = dayPct(s, i) ?? 0;
    const trendR = trendStream(stockReport({
      snapshot: { symbol: sym, name: sym, exchange: 'NSE', currency: 'INR', type: 'EQUITY', price: c.c, change: 0, changePct, high: c.h, low: c.l, marketState: 'CLOSED', time: c.t * 1000 },
      daily,
      now: c.t * 1000,
    }));
    const sec = sectorOf[sym] ? SECTOR_INDEX[sectorOf[sym]!] : undefined;
    let sector: { label: string; changePct: number; vs50dPct?: number } | undefined;
    if (sec && data[sec.symbol]) {
      const ss = data[sec.symbol];
      const si = ss.idx.get(date);
      const sp = si != null ? dayPct(ss, si) : undefined;
      if (si != null && sp != null) {
        const s50 = si >= 49 ? mean(ss.candles.slice(si - 49, si + 1).map((x) => x.c)) : undefined;
        sector = { label: sec.label, changePct: sp, vs50dPct: s50 ? (ss.candles[si].c / s50 - 1) * 100 : undefined };
      }
    }
    const breadthR = breadthStream({ breadth, sector, stockChangePct: changePct, indexChangePct: niftyPct, indexLabel: 'Nifty 50' });
    const news: StreamReading = { key: 'news', label: 'News sentiment', direction: 'neutral', score: 0, reason: '', available: false };
    const summary = combineStreams([trendR, news, regimeR, breadthR, globalR]);
    const streams: Record<string, number> = {};
    for (const r of [trendR, regimeR, breadthR, globalR]) if (r.available) streams[r.key] = r.score;
    const past20 = (c.c / s.candles[i - 20].c - 1) * 100;
    const mom12_1 = i >= 252 ? (s.candles[i - 21].c / s.candles[i - 252].c - 1) * 100 : undefined;
    const tf = timeframeAlignment(s.candles.slice(Math.max(0, i + 1 - 520), i + 1)).direction;
    dayRows.push({ date, sym, score: summary.score, dir: summary.direction, streams, fwd, excess: {}, past20, mom12_1, coherence: summary.coherence.value, tf });
  }
  if (dayRows.length < 10) continue;
  // Excess = stock's forward return minus the average of the universe on the same date.
  for (const h of HORIZONS) {
    const have = dayRows.filter((r) => r.fwd[h] != null);
    const m = mean(have.map((r) => r.fwd[h]));
    for (const r of have) r.excess[h] = r.fwd[h] - m;
  }
  const mf: Record<number, number> = {};
  for (const h of HORIZONS) {
    const have = dayRows.filter((r) => r.fwd[h] != null);
    if (have.length >= 10) mf[h] = mean(have.map((r) => r.fwd[h]));
  }
  marketRows.push({ date, regime: regimeR.available ? regimeR.score : 0, global: globalR.available ? globalR.score : 0, avgScore: mean(dayRows.map((r) => r.score)), fwd: mf });
  rows.push(...dayRows);
}

// ------------------------------------------------------------------ report
const dates = [...new Set(rows.map((r) => r.date))].sort();
const H = MAIN_H;
const nonOverlap = Math.max(1, Math.round(H / STEP)); // every k-th sample date has no overlapping windows
console.log(`\n${rows.length} readings: ${universe.length} stocks on ${dates.length} dates, ${dates[0]} to ${dates[dates.length - 1]}.`);
console.log(`News sentiment is not replayed: scores below use trend, market regime, breadth & sector and global backdrop.\n`);

console.log('## Data sources');
for (const s of others) if (sourceOf[s]) console.log(`  ${s.padEnd(11)} ${sourceOf[s]}, ${data[s].dates.length} days from ${data[s].dates[0] ?? '-'}`);
const repairedList = Object.entries(repairs).filter(([, d]) => d.length);
const checked = Object.keys(repairs).length;
if (useExtra) {
  console.log(`  Stocks: Yahoo (adjusted for splits and demergers), ${checked} of ${NIFTY50.length} checked against EquityPandit's last ~5 years; ${repairedList.reduce((a, [, d]) => a + d.length, 0)} bad days repaired in ${repairedList.length} stocks.`);
  for (const [sym, d] of repairedList) console.log(`    ${sym}: ${d.slice(0, 6).join(', ')}${d.length > 6 ? ` and ${d.length - 6} more` : ''}`);
  if (noPandit.length) console.log(`  Not on EquityPandit (Yahoo only): ${noPandit.join(', ')}`);
} else console.log('  Yahoo only (--sources yahoo).');
console.log();

const allFwd = rows.map((r) => r.fwd[H]);
console.log(`Baseline: any stock, any date: ${H}-day return ${pct(mean(allFwd))}, up ${f((allFwd.filter((x) => x > 0).length / allFwd.length) * 100, 0)}% of the time.\n`);

const bands: [string, (s: number) => boolean][] = [
  ['score < 35', (s) => s < 35],
  ['35–44', (s) => s >= 35 && s < 45],
  ['45–54', (s) => s >= 45 && s < 55],
  ['55–64', (s) => s >= 55 && s < 65],
  ['65 and up', (s) => s >= 65],
];
console.log(`1. By score band (${H}-day forward return; "vs others" = minus the average of all 50 stocks that day)`);
console.log('   band         readings   avg return   up %   vs others   5-day vs others   60-day vs others');
for (const [name, test] of bands) {
  const g = rows.filter((r) => test(r.score));
  if (!g.length) continue;
  const e60 = g.filter((r) => r.excess[60] != null).map((r) => r.excess[60]);
  console.log(
    `   ${name.padEnd(12)} ${String(g.length).padStart(8)}   ${pct(mean(g.map((r) => r.fwd[H]))).padStart(10)}   ${f((g.filter((r) => r.fwd[H] > 0).length / g.length) * 100, 0).padStart(4)}   ${pct(mean(g.map((r) => r.excess[H]))).padStart(9)}   ${pct(mean(g.map((r) => r.excess[5]).filter(Number.isFinite))).padStart(15)}   ${pct(mean(e60)).padStart(16)}`,
  );
}

const big = rows.filter((r) => Math.abs(r.fwd[H]) > 60);
if (big.length) console.log(`   (${big.length} readings had a ${H}-day move over 60%, e.g. ${[...new Set(big.map((r) => r.sym))].slice(0, 6).join(', ')}: check for data glitches)`);

console.log(`\n2. By direction`);
for (const d of ['bullish', 'neutral', 'bearish']) {
  const g = rows.filter((r) => r.dir === d);
  if (!g.length) continue;
  console.log(`   ${d.padEnd(8)} ${String(g.length).padStart(7)} readings   ${H}-day ${pct(mean(g.map((r) => r.fwd[H])))}   up ${f((g.filter((r) => r.fwd[H] > 0).length / g.length) * 100, 0)}%   vs others ${pct(mean(g.map((r) => r.excess[H])))}`);
}

// Cross-sectional rank correlation per date: does a higher score pick the better stocks that day?
function icSeries(get: (r: Row) => number | undefined, h = H) {
  const out: { date: string; ic: number }[] = [];
  for (const d of dates) {
    const g = rows.filter((r) => r.date === d && get(r) != null && r.fwd[h] != null);
    if (g.length < 10) continue;
    const ic = spearman(g.map((r) => get(r)!), g.map((r) => r.fwd[h]));
    if (Number.isFinite(ic)) out.push({ date: d, ic });
  }
  return out;
}
function icLine(name: string, s: { date: string; ic: number }[]) {
  const no = s.filter((_, i) => i % nonOverlap === 0).map((x) => x.ic);
  const t = (mean(no) / sd(no)) * Math.sqrt(no.length);
  const pos = s.filter((x) => x.ic > 0).length / s.length;
  console.log(`   ${name.padEnd(26)} mean IC ${f(mean(s.map((x) => x.ic)), 3).padStart(6)}   t ${f(t, 1).padStart(5)} (n=${no.length})   positive on ${f(pos * 100, 0)}% of dates`);
}
console.log(`\n3. Picking stocks: rank correlation between score and ${H}-day return across the 50 stocks, per date`);
console.log(`   (IC 0 = no information; 0.03+ held steadily is useful; |t| above 2 means unlikely to be luck)`);
icLine('Confluence score', icSeries((r) => r.score));
icLine('  trend stream alone', icSeries((r) => r.streams.trend));
icLine('  breadth & sector alone', icSeries((r) => r.streams.breadth));
for (const h of [5, 60]) icLine(`Confluence score, ${h}-day`, icSeries((r) => r.score, h));
icLine('  trend stream, 60-day', icSeries((r) => r.streams.trend, 60));

// Top-fifth minus bottom-fifth by score, per date.
const spreads: number[] = [];
for (const d of dates) {
  const g = rows.filter((r) => r.date === d).sort((a, b) => a.score - b.score);
  if (g.length < 20) continue;
  const k = Math.floor(g.length / 5);
  spreads.push(mean(g.slice(-k).map((r) => r.fwd[H])) - mean(g.slice(0, k).map((r) => r.fwd[H])));
}
const sp = spreads.filter((_, i) => i % nonOverlap === 0);
console.log(`   Top fifth minus bottom fifth: ${pct(mean(spreads))} per ${H} days, t ${f((mean(sp) / sd(sp)) * Math.sqrt(sp.length), 1)}, top fifth won on ${f((spreads.filter((x) => x > 0).length / spreads.length) * 100, 0)}% of dates`);

// Market timing: regime and global are the same for every stock on a date, so they can only time the market.
console.log(`\n4. Timing the market: correlation with the next ${H} days of the 50 stocks' average return`);
const mk = marketRows.filter((m) => m.fwd[H] != null);
const mkNo = mk.filter((_, i) => i % nonOverlap === 0);
for (const [name, get] of [['average Confluence score', (m: (typeof mk)[0]) => m.avgScore], ['market regime stream', (m: (typeof mk)[0]) => m.regime], ['global backdrop stream', (m: (typeof mk)[0]) => m.global]] as const) {
  const c = spearman(mkNo.map(get), mkNo.map((m) => m.fwd[H]));
  const t = c * Math.sqrt((mkNo.length - 2) / (1 - c * c));
  console.log(`   ${name.padEnd(26)} rank corr ${f(c, 3).padStart(6)}   t ${f(t, 1).padStart(5)} (n=${mkNo.length} non-overlapping dates)`);
}
for (const [name, test] of [['regime bullish (≥15)', (m: (typeof mk)[0]) => m.regime >= 15], ['regime neutral', (m: (typeof mk)[0]) => m.regime > -15 && m.regime < 15], ['regime bearish (≤-15)', (m: (typeof mk)[0]) => m.regime <= -15]] as const) {
  const g = mk.filter(test);
  if (g.length) console.log(`   ${name.padEnd(22)} ${String(g.length).padStart(4)} dates   next ${H} days ${pct(mean(g.map((m) => m.fwd[H])))}`);
}

console.log(`\n5. Harness check (these should come out as expected, or the test itself is broken)`);
icLine('cheat: the future return', icSeries((r) => r.fwd[H]));
icLine('past 20-day return', icSeries((r) => r.past20));
icLine('12-month return, skip 1', icSeries((r) => r.mom12_1));
console.log(`\n6. Year by year (stock picking IC and top-minus-bottom fifth, ${H}-day)`);
const ic = icSeries((r) => r.score);
for (const y of [...new Set(dates.map((d) => d.slice(0, 4)))]) {
  const yi = ic.filter((x) => x.date.startsWith(y)).map((x) => x.ic);
  const ys: number[] = [];
  dates.forEach((d) => {
    if (!d.startsWith(y)) return;
    const g = rows.filter((r) => r.date === d).sort((a, b) => a.score - b.score);
    if (g.length < 20) return;
    const k = Math.floor(g.length / 5);
    ys.push(mean(g.slice(-k).map((r) => r.fwd[H])) - mean(g.slice(0, k).map((r) => r.fwd[H])));
  });
  if (yi.length) console.log(`   ${y}   IC ${f(mean(yi), 3).padStart(6)}   top−bottom ${pct(mean(ys)).padStart(7)}   (${yi.length} dates)`);
}
// ---- 7. do coherence and timeframe alignment add anything?
console.log(`\n7. Coherence and timeframes (${H}-day return vs the other stocks that day)`);
const groupLine = (label: string, rs: Row[]) => {
  const ex = rs.map((r) => r.excess[H]).filter((x): x is number => x != null);
  if (ex.length < 30) return console.log(`   ${label.padEnd(34)} ${String(ex.length).padStart(6)} readings   (too few)`);
  const m = mean(ex);
  const t = m / (sd(ex) / Math.sqrt(ex.length / Math.max(1, nonOverlap)));
  console.log(`   ${label.padEnd(34)} ${String(ex.length).padStart(6)} readings   vs others ${pct(m)}   t ${f(t, 1).padStart(5)} (overlap-adjusted)`);
};
for (const dir of ['bullish', 'bearish']) {
  groupLine(`${dir}, coherence 50+ (A/B)`, rows.filter((r) => r.dir === dir && r.coherence >= 50));
  groupLine(`${dir}, coherence under 50 (C/D)`, rows.filter((r) => r.dir === dir && r.coherence < 50));
}
for (const tf of ['up', 'mixed', 'down']) groupLine(`timeframes ${tf}`, rows.filter((r) => r.tf === tf));
groupLine('bullish and all timeframes up', rows.filter((r) => r.dir === 'bullish' && r.tf === 'up' && r.coherence >= 50));
groupLine('bearish and all timeframes down', rows.filter((r) => r.dir === 'bearish' && r.tf === 'down' && r.coherence >= 50));

// ---- 8. calibration of the simulated 30-day range, plain vs volatility-matched
console.log(`\n8. Simulated 30-day range: how often the real price landed inside it (every 20 sessions, all stocks)`);
console.log('   (a calibrated range holds it ~90% of the time in the 5–95% band and ~50% in the 25–75% band)');
for (const volMatch of [false, true]) {
  let tests = 0, in90 = 0, in50 = 0, below = 0, above = 0;
  for (const sym of universe) {
    const c = rangeCalibration(data[sym].candles, { days: 30, step: 20, paths: 1000, volMatch });
    if (!c) continue;
    tests += c.tests;
    in90 += (c.inside90 * c.tests) / 100;
    in50 += (c.inside50 * c.tests) / 100;
    below += (c.below * c.tests) / 100;
    above += (c.above * c.tests) / 100;
  }
  const p = (x: number) => `${((x / tests) * 100).toFixed(1)}%`;
  console.log(`   ${(volMatch ? 'volatility-matched' : 'plain bootstrap').padEnd(19)} ${String(tests).padStart(6)} tests   inside 90% band ${p(in90)}   inside 50% band ${p(in50)}   below ${p(below)}   above ${p(above)}`);
}

console.log(`\nBiases: today's Nifty 50 members only (survivorship), closes not dividend-adjusted, news stream not replayed.`);
