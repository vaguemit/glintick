// Assembles a full Confluence result for one symbol from injected data access (ConfluenceIO),
// so the MCP server and the app share one implementation.
// OWNER: integration agent. Contract in ./types.ts.
// Every source is fetched with its own catch and every stream is read inside its own try/catch:
// a missing feed makes that one stream "unavailable" instead of failing the whole result.
import type { Candle, Snapshot } from '../api';
import { NIFTY50, isIndianListing, ticker } from '../market';
import { stockReport } from '../report';
import { rangeCalibration, type RangeCalibration } from './calibration';
import { monteCarloRange } from './montecarlo';
import { timeframeAlignment, type TimeframeAlignment } from './timeframes';
import { classifyRegime, regimeStream } from './regime';
import { lexiconSentiment, sentimentStream } from './sentiment';
import { backtestConfluence, breadthStream, combineStreams, globalStream, trendStream } from './streams';
import { CONFLUENCE_DISCLAIMER } from './types';
import type { ConfluenceBacktest, ConfluenceIO, ConfluenceResult, GlobalInput, Headline, MonteCarloResult, Regime, StreamKey, StreamReading } from './types';

/**
 * Yahoo sector name -> NSE sector index. Banks are "Financial Services" in Yahoo, so they map to
 * NIFTY FIN SERVICE. `quoteOk: false` marks an index whose Yahoo quote is a different index (Yahoo's
 * ^CNXFIN is "NIFTY FINSRV25 50"), so its day move is read from daily history instead.
 */
export const SECTOR_INDEX: Record<string, { symbol: string; label: string; quoteOk?: false }> = {
  Technology: { symbol: '^CNXIT', label: 'NIFTY IT' },
  'Financial Services': { symbol: '^CNXFIN', label: 'NIFTY FIN SERVICE', quoteOk: false },
  Healthcare: { symbol: '^CNXPHARMA', label: 'NIFTY PHARMA' },
  'Consumer Defensive': { symbol: '^CNXFMCG', label: 'NIFTY FMCG' },
  'Consumer Cyclical': { symbol: '^CNXAUTO', label: 'NIFTY AUTO' },
  'Basic Materials': { symbol: '^CNXMETAL', label: 'NIFTY METAL' },
  Energy: { symbol: '^CNXENERGY', label: 'NIFTY ENERGY' },
  'Real Estate': { symbol: '^CNXREALTY', label: 'NIFTY REALTY' },
};

export const GLOBAL_SYMBOLS = ['^GSPC', '^N225', '^HSI', 'USDINR=X', 'CL=F', '^TNX', 'DX-Y.NYB'] as const;

const LABELS: Record<StreamKey, string> = {
  trend: 'Trend',
  news: 'News sentiment',
  regime: 'Market regime',
  breadth: 'Breadth & sector',
  global: 'Global backdrop',
};

/** The reading shown when a stream could not be computed at all. */
export function unavailableStream(key: StreamKey): StreamReading {
  return { key, label: LABELS[key], direction: 'neutral', score: 0, reason: `Could not read ${LABELS[key].toLowerCase()} right now.`, available: false };
}

function safeStream(key: StreamKey, read: () => StreamReading): StreamReading {
  try {
    const r = read();
    return r ? { ...r, key } : unavailableStream(key);
  } catch {
    return unavailableStream(key);
  }
}

/** Company name without legal suffixes, for news searches: "Infosys Limited" -> "Infosys". */
export const companyName = (name: string) => name.replace(/\b(Ltd|Limited|LT|Inc|Corp|Corporation)\.?$/i, '').replace(/[\s,.]+$/, '').trim();

export const isIndianSymbol = (sym: string) => isIndianListing(sym) || sym.startsWith('^NSE') || sym.startsWith('^CNX') || sym.startsWith('^BSE');

function orElse<T>(fallback: T): () => T {
  return () => fallback;
}

const finite = (n: number | undefined | null): n is number => n != null && Number.isFinite(n);

export async function buildConfluence(symbol: string, io: ConfluenceIO, opts?: { now?: number; simulate?: boolean; backtest?: boolean }): Promise<ConfluenceResult> {
  const sym = symbol.trim().toUpperCase();
  const now = opts?.now ?? Date.now();
  const simulate = opts?.simulate ?? true;
  const wantBacktest = opts?.backtest ?? true;
  const india = isIndianSymbol(sym);
  const bench = india ? '^NSEI' : '^GSPC';
  const indexLabel = india ? 'Nifty 50' : 'S&P 500';
  const vixSym = india ? '^INDIAVIX' : '^VIX';
  // The sector is only known after io.sector answers, so for Indian listings every NSE sector index
  // rides along in the one quotes call (a handful of symbols) and the right one is picked afterwards.
  const sectorSyms = india ? Object.values(SECTOR_INDEX).map((x) => x.symbol) : [];
  const want = [...new Set([sym, bench, vixSym, ...sectorSyms, ...GLOBAL_SYMBOLS, ...(india ? NIFTY50 : [])])];

  const [quotesRes, stockDaily, indexDaily, vixDaily, sectorName] = await Promise.all([
    io.quotes(want).then(
      (q) => ({ ok: true as const, q }),
      (e: unknown) => ({ ok: false as const, error: e instanceof Error ? e.message : String(e) }),
    ),
    io.daily(sym).catch(orElse<Candle[]>([])),
    bench === sym ? Promise.resolve<Candle[] | null>(null) : io.daily(bench).catch(orElse<Candle[]>([])),
    io.daily(vixSym).catch(orElse<Candle[]>([])),
    india && io.sector ? io.sector(sym).catch(orElse<string | undefined>(undefined)) : Promise.resolve<string | undefined>(undefined),
  ]);
  if (!quotesRes.ok) throw new Error(`Could not fetch market data for "${sym}" right now (${quotesRes.error}). Try again in a moment.`);
  const q: Record<string, Snapshot> = quotesRes.q;
  const snap = q[sym];
  if (!snap || !finite(snap.price))
    throw new Error(`No market data for "${sym}". Check the symbol: NSE stocks end in .NS (RELIANCE.NS), BSE stocks in .BO (500325.BO), US stocks have no suffix (AAPL), indices start with ^ (^NSEI).`);
  const indexCandles = indexDaily ?? stockDaily; // the stock is the benchmark itself

  const company = companyName(snap.name || sym) || sym;
  const query = sym.startsWith('^') ? company : `${company} stock`;
  const headlines: Headline[] | null = await io.news(query, india ? 'IN' : 'US').catch(() => null);

  // ---- trend
  const trend = safeStream('trend', () => trendStream(stockReport({ snapshot: snap, daily: stockDaily, now })));

  // ---- news sentiment (LLM when supplied, lexicon otherwise)
  let news: StreamReading;
  if (!headlines || !headlines.length) {
    news = safeStream('news', () => sentimentStream(null));
  } else {
    const llm = io.llmSentiment ? await io.llmSentiment(headlines, company).catch(() => null) : null;
    news = safeStream('news', () => sentimentStream(llm ?? lexiconSentiment(headlines, { company, aliases: [ticker(sym)], now })));
  }

  // ---- breadth of the Nifty 50 (India only)
  let breadth: { advancing: number; declining: number } | undefined;
  if (india) {
    const members = NIFTY50.map((s) => q[s]).filter((x): x is Snapshot => Boolean(x) && finite(x.changePct));
    if (members.length >= 10) breadth = { advancing: members.filter((m) => m.changePct > 0).length, declining: members.filter((m) => m.changePct < 0).length };
  }

  // ---- market regime
  let regime: Regime | undefined;
  try {
    const vixQuote = q[vixSym];
    regime = indexCandles.length
      ? classifyRegime({
          index: indexCandles,
          indexLabel,
          vix: vixQuote && finite(vixQuote.price) ? vixQuote.price : undefined,
          vixHistory: vixDaily.length ? vixDaily.map((c) => c.c) : undefined,
          breadth,
        })
      : undefined;
  } catch {
    regime = undefined;
  }
  const regimeFound = regime ?? null;
  const regimeReading = safeStream('regime', () => regimeStream(regimeFound));

  // ---- breadth & sector
  const sectorMap = sectorName ? SECTOR_INDEX[sectorName] : undefined;
  const sectorQuote = sectorMap && sectorMap.quoteOk !== false ? q[sectorMap.symbol] : undefined;
  // Daily history of the sector index: its 50-day average, and the day move when the quote can't be used.
  const sectorDaily = sectorMap ? await io.daily(sectorMap.symbol).catch(orElse<Candle[]>([])) : [];
  const benchQuote = q[bench];
  let sector: { label: string; changePct: number; vs50dPct?: number; lastClose?: boolean } | undefined;
  if (sectorMap) {
    const closes = sectorDaily.map((c) => c.c).filter((c) => finite(c) && c > 0);
    const n = closes.length;
    const avg50 = n >= 50 ? closes.slice(-50).reduce((a, b) => a + b, 0) / 50 : undefined;
    if (sectorQuote && finite(sectorQuote.changePct)) {
      const ref = sectorQuote.sma50 ?? avg50;
      sector = { label: sectorMap.label, changePct: sectorQuote.changePct, vs50dPct: ref ? ((sectorQuote.price - ref) / ref) * 100 : undefined };
    } else if (n >= 2) {
      sector = { label: sectorMap.label, changePct: (closes[n - 1] / closes[n - 2] - 1) * 100, vs50dPct: avg50 ? (closes[n - 1] / avg50 - 1) * 100 : undefined, lastClose: true };
    }
  }
  const breadthReading = safeStream('breadth', () =>
    breadthStream({
      breadth,
      sector,
      // The benchmark against itself says nothing, so an index reading skips the relative part.
      stockChangePct: sym !== bench && finite(snap.changePct) ? snap.changePct : undefined,
      indexChangePct: benchQuote && finite(benchQuote.changePct) ? benchQuote.changePct : undefined,
      indexLabel,
    }),
  );

  // ---- global backdrop
  const chg = (s: string) => (q[s] && finite(q[s].changePct) ? q[s].changePct : undefined);
  const asia = [chg('^N225'), chg('^HSI')].filter(finite);
  const tnx = q['^TNX'];
  const globalInput: GlobalInput = {
    isIndian: india,
    usIndexPct: chg('^GSPC'),
    asiaPct: asia.length ? asia.reduce((a, b) => a + b, 0) / asia.length : undefined,
    usdinrPct: chg('USDINR=X'),
    crudePct: chg('CL=F'),
    // ^TNX is quoted as the yield in percent, so its change is in percentage points: x100 = basis points.
    us10yChangeBp: tnx && finite(tnx.change) ? Math.round(tnx.change * 100 * 10) / 10 : undefined,
    dollarIndexPct: chg('DX-Y.NYB'),
  };
  const anyGlobal = Object.entries(globalInput).some(([k, v]) => k !== 'isIndian' && v != null);
  const global = safeStream('global', () => globalStream(anyGlobal ? globalInput : null));

  const streams = [trend, news, regimeReading, breadthReading, global];
  const summary = combineStreams(streams);

  let range: MonteCarloResult | undefined;
  if (simulate) {
    try {
      range = monteCarloRange(stockDaily, { days: 30 }) ?? undefined;
    } catch {
      range = undefined;
    }
  }

  // About two years of history when offered: the historical check needs it after the 200-day
  // warm-up, and the monthly timeframe needs 12 months of averages.
  const longer = async (s: string, fallback: Candle[]) => (io.history ? await io.history(s).catch(() => fallback) : fallback);
  const stockLong = await longer(sym, stockDaily);
  const stockBest = stockLong.length > stockDaily.length ? stockLong : stockDaily;

  let calibration: RangeCalibration | undefined;
  if (simulate && range) {
    try {
      calibration = rangeCalibration(stockBest, { days: 30, step: 5, paths: 1000 }) ?? undefined;
    } catch {
      calibration = undefined;
    }
  }

  let timeframes: TimeframeAlignment | undefined;
  try {
    timeframes = stockBest.length ? timeframeAlignment(stockBest) : undefined;
  } catch {
    timeframes = undefined;
  }

  let backtest: ConfluenceBacktest | undefined;
  if (wantBacktest && stockDaily.length && indexCandles.length) {
    try {
      // One year minus the 200-day warm-up leaves only ~50 testable days; use longer history when offered.
      const indexLong = bench === sym ? stockLong : await longer(bench, indexCandles);
      backtest = backtestConfluence(stockBest, indexLong.length > indexCandles.length ? indexLong : indexCandles);
    } catch {
      backtest = undefined;
    }
  }

  return {
    symbol: snap.symbol || sym,
    name: snap.name || sym,
    currency: snap.currency,
    price: snap.price,
    changePct: Math.round(snap.changePct * 100) / 100,
    asOf: new Date(now).toISOString(),
    streams,
    summary,
    regime,
    range,
    calibration,
    backtest,
    timeframes,
    disclaimer: CONFLUENCE_DISCLAIMER,
  };
}
