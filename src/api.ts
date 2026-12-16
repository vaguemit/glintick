// Market data layer.
//
// Sources (all free, no key):
//  - Yahoo Finance chart endpoint (no auth): intraday/historic OHLCV for NSE (.NS), BSE (.BO),
//    NYSE/Nasdaq, indices (^NSEI...), FX (USDINR=X), futures (GC=F), crypto (BTC-USD).
//  - Yahoo Finance quote / quoteSummary / options / screener / insights: need a session cookie
//    plus a "crumb" token, fetched once from fc.yahoo.com + /v1/test/getcrumb and cached.
//  - Google News RSS for headlines.
// Moneycontrol, Zerodha, Groww and NSE/BSE have no free public API; see README for licensed feeds.

// Browsers block Yahoo and Google News cross-origin (no CORS headers). In the web preview every
// request goes through the local dev proxy in the Glintick server (`npm run server`, port 8787).
// The phone app and Node scripts fetch directly.
const IS_BROWSER = typeof document !== 'undefined' && typeof window !== 'undefined';
const WEB_PROXY = 'http://localhost:8787/?url=';
const fetch: typeof globalThis.fetch = (input, init) => {
  if (!IS_BROWSER) return globalThis.fetch(input, init);
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  return globalThis.fetch(`${WEB_PROXY}${encodeURIComponent(url)}`);
};

/** True when running in a browser, where market data must go through the local proxy. */
export const needsWebProxy = IS_BROWSER;

/** Whether the browser-preview proxy (the Glintick server on port 8787) answers. Always true outside a browser. */
export async function webProxyReachable(timeoutMs = 4000): Promise<boolean> {
  if (!IS_BROWSER) return true;
  try {
    const r = await globalThis.fetch('http://localhost:8787/health', { signal: AbortSignal.timeout(timeoutMs) });
    return r.ok;
  } catch {
    return false;
  }
}

const UA = 'Mozilla/5.0 (Linux; Android 14) Glintick';
const HEADERS = { 'User-Agent': UA };
const Q1 = 'https://query1.finance.yahoo.com';
const Q2 = 'https://query2.finance.yahoo.com';

// ---------------------------------------------------------------- session
let crumb: string | null = null;
let crumbPromise: Promise<string> | null = null;

async function getCrumb(force = false): Promise<string> {
  if (crumb && !force) return crumb;
  if (crumbPromise && !force) return crumbPromise;
  crumbPromise = (async () => {
    // fc.yahoo.com answers 404 but sets the session cookie the crumb is tied to.
    await fetch('https://fc.yahoo.com', { headers: HEADERS, credentials: 'include' }).catch(() => undefined);
    const res = await fetch(`${Q1}/v1/test/getcrumb`, { headers: HEADERS, credentials: 'include' });
    const text = (await res.text()).trim();
    if (!res.ok || !text || text.length > 40 || text.includes('<')) throw new Error('crumb unavailable');
    crumb = text;
    return text;
  })();
  try {
    return await crumbPromise;
  } finally {
    crumbPromise = null;
  }
}

/** GET a Yahoo endpoint that needs the cookie + crumb; retries once with a fresh crumb on 401/403. */
async function authed(url: string): Promise<any> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const c = await getCrumb(attempt > 0);
    const sep = url.includes('?') ? '&' : '?';
    const res = await fetch(`${url}${sep}crumb=${encodeURIComponent(c)}`, { headers: HEADERS, credentials: 'include' });
    if (res.status === 401 || res.status === 403) continue;
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }
  throw new Error('Yahoo session refused');
}

async function getJson(url: string): Promise<any> {
  const res = await fetch(url, { headers: HEADERS });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

const raw = (v: any): number | undefined => (v == null ? undefined : typeof v === 'number' ? v : typeof v.raw === 'number' ? v.raw : undefined);

// ---------------------------------------------------------------- chart quote (watchlist, alerts)
export type Quote = {
  symbol: string;
  name: string;
  exchange: string;
  currency: string;
  last: number;
  open: number;
  high: number;
  low: number;
  prevClose: number;
  change: number;
  changePct: number;
  volume: number;
  wk52High: number;
  wk52Low: number;
  marketState: 'OPEN' | 'CLOSED';
  updatedAt: number;
  series: number[]; // intraday closes
  times: number[];
};

export type SearchHit = { symbol: string; name: string; exchange: string; type: string };

export async function fetchQuote(symbol: string, range: '1d' | '5d' | '1mo' | '1y' = '1d'): Promise<Quote> {
  const interval = range === '1d' ? '5m' : range === '5d' ? '30m' : range === '1mo' ? '1d' : '1wk';
  const json = await getJson(`${Q1}/v8/finance/chart/${encodeURIComponent(symbol)}?interval=${interval}&range=${range}`).catch((e) => {
    throw new Error(`${symbol}: ${e.message}`);
  });
  const r = json?.chart?.result?.[0];
  if (!r) throw new Error(`${symbol}: not found`);
  const m = r.meta;
  const q = r.indicators?.quote?.[0] ?? {};
  const ts: number[] = r.timestamp ?? [];
  const closes: (number | null)[] = q.close ?? [];
  const series: number[] = [];
  const times: number[] = [];
  closes.forEach((c, i) => {
    if (c != null) {
      series.push(c);
      times.push(ts[i]);
    }
  });
  const firstOpen = (q.open ?? []).find((v: number | null) => v != null);
  const last = m.regularMarketPrice ?? series[series.length - 1];
  const prevClose = range === '1d' ? m.chartPreviousClose ?? m.previousClose : m.previousClose ?? m.chartPreviousClose;
  const change = last - prevClose;
  const nowSec = Date.now() / 1000;
  const reg = m.currentTradingPeriod?.regular;
  const open = reg ? nowSec >= reg.start && nowSec <= reg.end : false;
  return {
    symbol: m.symbol,
    name: m.longName ?? m.shortName ?? m.symbol,
    exchange: m.fullExchangeName ?? m.exchangeName ?? '',
    currency: m.currency ?? '',
    last,
    open: firstOpen ?? last,
    high: m.regularMarketDayHigh ?? Math.max(...series),
    low: m.regularMarketDayLow ?? Math.min(...series),
    prevClose,
    change,
    changePct: prevClose ? (change / prevClose) * 100 : 0,
    volume: m.regularMarketVolume ?? 0,
    wk52High: m.fiftyTwoWeekHigh ?? NaN,
    wk52Low: m.fiftyTwoWeekLow ?? NaN,
    marketState: open ? 'OPEN' : 'CLOSED',
    updatedAt: (m.regularMarketTime ?? nowSec) * 1000,
    series,
    times,
  };
}

export async function fetchQuotes(symbols: string[]): Promise<Record<string, Quote | Error>> {
  const out: Record<string, Quote | Error> = {};
  await Promise.all(
    symbols.map(async (s) => {
      try {
        out[s] = await fetchQuote(s);
      } catch (e) {
        out[s] = e as Error;
      }
    }),
  );
  return out;
}

// ---------------------------------------------------------------- candles
export type Candle = { t: number; o: number; h: number; l: number; c: number; v: number };
export type Range = '1d' | '5d' | '1mo' | '6mo' | '1y' | '2y' | '5y' | 'max';
const INTERVAL: Record<Range, string> = { '1d': '5m', '5d': '15m', '1mo': '1h', '6mo': '1d', '1y': '1d', '2y': '1d', '5y': '1wk', max: '1mo' };

export async function fetchCandles(symbol: string, range: Range): Promise<{ candles: Candle[]; prevClose: number; currency: string }> {
  const json = await getJson(`${Q1}/v8/finance/chart/${encodeURIComponent(symbol)}?interval=${INTERVAL[range]}&range=${range}`);
  const r = json?.chart?.result?.[0];
  if (!r) throw new Error('No chart data');
  const q = r.indicators?.quote?.[0] ?? {};
  const ts: number[] = r.timestamp ?? [];
  const candles: Candle[] = [];
  ts.forEach((t, i) => {
    const c = q.close?.[i];
    if (c == null) return;
    const o = q.open?.[i] ?? c;
    candles.push({ t, o, h: q.high?.[i] ?? Math.max(o, c), l: q.low?.[i] ?? Math.min(o, c), c, v: q.volume?.[i] ?? 0 });
  });
  return { candles, prevClose: r.meta.chartPreviousClose ?? r.meta.previousClose, currency: r.meta.currency ?? '' };
}

// ---------------------------------------------------------------- batch snapshot (needs crumb)
export type Snapshot = {
  symbol: string;
  name: string;
  exchange: string;
  currency: string;
  type: string;
  price: number;
  change: number;
  changePct: number;
  open?: number;
  high?: number;
  low?: number;
  prevClose?: number;
  volume?: number;
  avgVolume?: number;
  marketCap?: number;
  pe?: number;
  forwardPe?: number;
  eps?: number;
  divYield?: number;
  bookValue?: number;
  priceToBook?: number;
  wk52High?: number;
  wk52Low?: number;
  sma50?: number;
  sma200?: number;
  bid?: number;
  ask?: number;
  marketState: string;
  /** set when the price came from the Glintick server's live feed */
  source?: 'angel' | 'yahoo';
  time: number;
};

function toSnapshot(q: any): Snapshot {
  return {
    symbol: q.symbol,
    name: q.shortName ?? q.longName ?? q.symbol,
    exchange: q.fullExchangeName ?? q.exchange ?? '',
    currency: q.currency ?? '',
    type: q.quoteType ?? '',
    price: q.regularMarketPrice,
    change: q.regularMarketChange ?? 0,
    changePct: q.regularMarketChangePercent ?? 0,
    open: q.regularMarketOpen,
    high: q.regularMarketDayHigh,
    low: q.regularMarketDayLow,
    prevClose: q.regularMarketPreviousClose,
    volume: q.regularMarketVolume,
    avgVolume: q.averageDailyVolume3Month,
    marketCap: q.marketCap,
    pe: q.trailingPE,
    forwardPe: q.forwardPE,
    eps: q.epsTrailingTwelveMonths,
    divYield: q.dividendYield ?? q.trailingAnnualDividendYield,
    bookValue: q.bookValue,
    priceToBook: q.priceToBook,
    wk52High: q.fiftyTwoWeekHigh,
    wk52Low: q.fiftyTwoWeekLow,
    sma50: q.fiftyDayAverage,
    sma200: q.twoHundredDayAverage,
    bid: q.bid || undefined,
    ask: q.ask || undefined,
    marketState: q.marketState ?? '',
    time: (q.regularMarketTime ?? 0) * 1000,
  };
}

function quoteToSnapshot(q: Quote): Snapshot {
  return {
    symbol: q.symbol, name: q.name, exchange: q.exchange, currency: q.currency, type: '',
    price: q.last, change: q.change, changePct: q.changePct, open: q.open, high: q.high, low: q.low,
    prevClose: q.prevClose, volume: q.volume, wk52High: q.wk52High, wk52Low: q.wk52Low,
    marketState: q.marketState === 'OPEN' ? 'REGULAR' : 'CLOSED', time: q.updatedAt,
  };
}

/** Many symbols, 50 per request and 4 requests at a time. Falls back to per-symbol chart calls for any batch that fails. */
export async function fetchSnapshots(symbols: string[]): Promise<Record<string, Snapshot>> {
  const out: Record<string, Snapshot> = {};
  const uniq = [...new Set(symbols)];
  const chunks: string[][] = [];
  for (let i = 0; i < uniq.length; i += 50) chunks.push(uniq.slice(i, i + 50));
  // Up to 4 batches of 50 at a time: 2,000 symbols take ~10 round trips instead of 40 in a row.
  // A failed batch falls back to per-symbol chart quotes for just those symbols.
  const failed: string[] = [];
  for (let i = 0; i < chunks.length; i += 4) {
    await Promise.all(
      chunks.slice(i, i + 4).map(async (chunk) => {
        try {
          const json = await authed(`${Q1}/v7/finance/quote?symbols=${chunk.map(encodeURIComponent).join(',')}`);
          for (const q of json?.quoteResponse?.result ?? []) if (q.regularMarketPrice != null) out[q.symbol] = toSnapshot(q);
        } catch {
          failed.push(...chunk);
        }
      }),
    );
  }
  if (failed.length) {
    const qs = await fetchQuotes(failed);
    for (const [k, v] of Object.entries(qs)) if (!(v instanceof Error)) out[k] = quoteToSnapshot(v);
  }
  return out;
}

// ---------------------------------------------------------------- fundamentals
export type Summary = {
  profile?: { sector?: string; industry?: string; employees?: number; website?: string; summary?: string; city?: string; country?: string; officers: { name: string; title: string }[] };
  stats: Record<string, number | undefined>;
  targets?: { low?: number; mean?: number; high?: number; median?: number; analysts?: number; key?: string; score?: number };
  trend: { period: string; strongBuy: number; buy: number; hold: number; sell: number; strongSell: number }[];
  earnings: { quarter: string; actual?: number; estimate?: number }[];
  annual: { year: string; revenue?: number; netIncome?: number }[];
  estimates: { period: string; endDate?: string; eps?: number; revenue?: number; growth?: number }[];
  holders?: { insiders?: number; institutions?: number; count?: number };
  nextEarnings?: number;
  exDividend?: number;
  currency?: string;
};

const MODULES = 'summaryDetail,defaultKeyStatistics,financialData,assetProfile,recommendationTrend,earnings,incomeStatementHistory,majorHoldersBreakdown,calendarEvents,earningsTrend,price';

export async function fetchSummary(symbol: string): Promise<Summary> {
  const json = await authed(`${Q2}/v10/finance/quoteSummary/${encodeURIComponent(symbol)}?modules=${MODULES}`);
  const r = json?.quoteSummary?.result?.[0];
  if (!r) throw new Error('No fundamentals');
  const sd = r.summaryDetail ?? {};
  const ks = r.defaultKeyStatistics ?? {};
  const fd = r.financialData ?? {};
  const ap = r.assetProfile;
  const stats: Record<string, number | undefined> = {
    marketCap: raw(sd.marketCap) ?? raw(r.price?.marketCap),
    enterpriseValue: raw(ks.enterpriseValue),
    pe: raw(sd.trailingPE),
    forwardPe: raw(sd.forwardPE) ?? raw(ks.forwardPE),
    peg: raw(ks.pegRatio),
    priceToBook: raw(ks.priceToBook),
    priceToSales: raw(sd.priceToSalesTrailing12Months),
    evToRevenue: raw(ks.enterpriseToRevenue),
    evToEbitda: raw(ks.enterpriseToEbitda),
    eps: raw(ks.trailingEps),
    forwardEps: raw(ks.forwardEps),
    beta: raw(sd.beta) ?? raw(ks.beta),
    divYield: raw(sd.dividendYield),
    divRate: raw(sd.dividendRate),
    payout: raw(sd.payoutRatio),
    avgVolume: raw(sd.averageVolume),
    avgVolume10d: raw(sd.averageVolume10days),
    wk52High: raw(sd.fiftyTwoWeekHigh),
    wk52Low: raw(sd.fiftyTwoWeekLow),
    allTimeHigh: raw(sd.allTimeHigh),
    allTimeLow: raw(sd.allTimeLow),
    sma50: raw(sd.fiftyDayAverage),
    sma200: raw(sd.twoHundredDayAverage),
    change52w: raw(ks['52WeekChange']),
    shares: raw(ks.sharesOutstanding),
    float: raw(ks.floatShares),
    bookValue: raw(ks.bookValue),
    revenue: raw(fd.totalRevenue),
    ebitda: raw(fd.ebitda),
    grossProfit: raw(fd.grossProfits),
    cash: raw(fd.totalCash),
    debt: raw(fd.totalDebt),
    debtToEquity: raw(fd.debtToEquity),
    currentRatio: raw(fd.currentRatio),
    quickRatio: raw(fd.quickRatio),
    roe: raw(fd.returnOnEquity),
    roa: raw(fd.returnOnAssets),
    grossMargin: raw(fd.grossMargins),
    operatingMargin: raw(fd.operatingMargins),
    ebitdaMargin: raw(fd.ebitdaMargins),
    profitMargin: raw(fd.profitMargins) ?? raw(ks.profitMargins),
    revenueGrowth: raw(fd.revenueGrowth),
    earningsGrowth: raw(fd.earningsGrowth) ?? raw(ks.earningsQuarterlyGrowth),
    fcf: raw(fd.freeCashflow),
    ocf: raw(fd.operatingCashflow),
    netIncome: raw(ks.netIncomeToCommon),
  };
  return {
    currency: fd.financialCurrency ?? r.earnings?.financialCurrency ?? r.price?.currency,
    profile: ap && {
      sector: ap.sectorDisp ?? ap.sector,
      industry: ap.industryDisp ?? ap.industry,
      employees: ap.fullTimeEmployees,
      website: ap.website,
      summary: ap.longBusinessSummary,
      city: ap.city,
      country: ap.country,
      officers: (ap.companyOfficers ?? []).slice(0, 8).map((o: any) => ({ name: o.name, title: o.title })),
    },
    stats,
    targets: {
      low: raw(fd.targetLowPrice),
      mean: raw(fd.targetMeanPrice),
      high: raw(fd.targetHighPrice),
      median: raw(fd.targetMedianPrice),
      analysts: raw(fd.numberOfAnalystOpinions),
      key: fd.recommendationKey,
      score: raw(fd.recommendationMean),
    },
    trend: (r.recommendationTrend?.trend ?? []).map((t: any) => ({
      period: t.period, strongBuy: t.strongBuy ?? 0, buy: t.buy ?? 0, hold: t.hold ?? 0, sell: t.sell ?? 0, strongSell: t.strongSell ?? 0,
    })),
    earnings: (r.earnings?.earningsChart?.quarterly ?? []).map((e: any) => ({ quarter: e.date, actual: raw(e.actual), estimate: raw(e.estimate) })),
    annual: (r.incomeStatementHistory?.incomeStatementHistory ?? [])
      .map((x: any) => ({ year: (x.endDate?.fmt ?? '').slice(0, 4), revenue: raw(x.totalRevenue), netIncome: raw(x.netIncome) }))
      .reverse(),
    estimates: (r.earningsTrend?.trend ?? []).map((t: any) => ({
      period: t.period, endDate: t.endDate, eps: raw(t.earningsEstimate?.avg), revenue: raw(t.revenueEstimate?.avg), growth: raw(t.growth),
    })),
    holders: r.majorHoldersBreakdown && {
      insiders: raw(r.majorHoldersBreakdown.insidersPercentHeld),
      institutions: raw(r.majorHoldersBreakdown.institutionsPercentHeld),
      count: raw(r.majorHoldersBreakdown.institutionsCount),
    },
    nextEarnings: raw(r.calendarEvents?.earnings?.earningsDate?.[0]),
    exDividend: raw(r.calendarEvents?.exDividendDate),
  };
}

// ---------------------------------------------------------------- technical outlook (Trading Central via Yahoo)
export type Outlook = { term: string; direction: string; score?: number; text: string };
export type Insights = { outlooks: Outlook[]; support?: number; resistance?: number; stop?: number; valuation?: string };

export async function fetchInsights(symbol: string): Promise<Insights> {
  const json = await authed(`${Q2}/ws/insights/v2/finance/insights?symbol=${encodeURIComponent(symbol)}`);
  const r = json?.finance?.result ?? {};
  const te = r.instrumentInfo?.technicalEvents ?? {};
  const kt = r.instrumentInfo?.keyTechnicals ?? {};
  const terms: [string, any][] = [['Short term', te.shortTermOutlook], ['Mid term', te.intermediateTermOutlook], ['Long term', te.longTermOutlook]];
  return {
    outlooks: terms
      .filter(([, o]) => o?.direction)
      .map(([term, o]) => ({ term, direction: o.direction, score: o.score, text: o.scoreDescription ?? o.stateDescription ?? '' })),
    support: kt.support,
    resistance: kt.resistance,
    stop: kt.stopLoss,
    valuation: r.instrumentInfo?.valuation?.description,
  };
}

// ---------------------------------------------------------------- options (US listings)
export type OptionRow = { strike: number; last: number; bid: number; ask: number; iv: number; oi: number; volume: number; itm: boolean };
export type OptionChain = { expiries: number[]; expiry: number; spot: number; calls: OptionRow[]; puts: OptionRow[] };

export async function fetchOptions(symbol: string, expiry?: number): Promise<OptionChain | null> {
  const json = await authed(`${Q2}/v7/finance/options/${encodeURIComponent(symbol)}${expiry ? `?date=${expiry}` : ''}`);
  const r = json?.optionChain?.result?.[0];
  if (!r?.expirationDates?.length || !r.options?.[0]) return null;
  const row = (o: any): OptionRow => ({
    strike: o.strike, last: o.lastPrice ?? 0, bid: o.bid ?? 0, ask: o.ask ?? 0, iv: o.impliedVolatility ?? 0,
    oi: o.openInterest ?? 0, volume: o.volume ?? 0, itm: !!o.inTheMoney,
  });
  return {
    expiries: r.expirationDates,
    expiry: r.options[0].expirationDate,
    spot: r.quote?.regularMarketPrice ?? 0,
    calls: (r.options[0].calls ?? []).map(row),
    puts: (r.options[0].puts ?? []).map(row),
  };
}

// ---------------------------------------------------------------- discovery
export async function fetchRelated(symbol: string): Promise<string[]> {
  try {
    const json = await getJson(`${Q2}/v6/finance/recommendationsbysymbol/${encodeURIComponent(symbol)}`);
    return (json?.finance?.result?.[0]?.recommendedSymbols ?? []).map((x: any) => x.symbol);
  } catch {
    return [];
  }
}

export async function fetchTrending(region: 'IN' | 'US'): Promise<string[]> {
  try {
    const json = await getJson(`${Q1}/v1/finance/trending/${region}?count=12`);
    return (json?.finance?.result?.[0]?.quotes ?? []).map((x: any) => x.symbol);
  } catch {
    return [];
  }
}

/** US predefined screeners: day_gainers, day_losers, most_actives. */
export async function fetchScreener(id: 'day_gainers' | 'day_losers' | 'most_actives', count = 10): Promise<Snapshot[]> {
  const json = await authed(`${Q1}/v1/finance/screener/predefined/saved?scrIds=${id}&count=${count}`);
  return (json?.finance?.result?.[0]?.quotes ?? []).filter((q: any) => q.regularMarketPrice != null).map(toSnapshot);
}

export async function searchSymbols(q: string): Promise<SearchHit[]> {
  if (!q.trim()) return [];
  const url = `${Q2}/v1/finance/search?q=${encodeURIComponent(q)}&quotesCount=12&newsCount=0`;
  const res = await fetch(url, { headers: HEADERS });
  if (!res.ok) return [];
  const json = await res.json();
  return (json.quotes ?? [])
    .filter((x: any) => ['EQUITY', 'ETF', 'INDEX', 'MUTUALFUND', 'CURRENCY', 'CRYPTOCURRENCY', 'FUTURE'].includes(x.quoteType))
    .map((x: any) => ({
      symbol: x.symbol,
      name: x.longname ?? x.shortname ?? x.symbol,
      exchange: x.exchDisp ?? x.exchange,
      type: x.quoteType,
    }));
}

// ---------------------------------------------------------------- news (Google News RSS)
export type NewsItem = { title: string; source: string; link: string; time: number };

const decode = (t: string) =>
  t
    .replace(/<!\[CDATA\[|\]\]>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .trim();

export async function fetchNews(query: string, region: 'IN' | 'US' = 'IN', limit = 15): Promise<NewsItem[]> {
  const loc = region === 'IN' ? 'hl=en-IN&gl=IN&ceid=IN:en' : 'hl=en-US&gl=US&ceid=US:en';
  const res = await fetch(`https://news.google.com/rss/search?q=${encodeURIComponent(query)}&${loc}`, { headers: HEADERS });
  if (!res.ok) return [];
  const xml = await res.text();
  const items: NewsItem[] = [];
  const re = /<item>([\s\S]*?)<\/item>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) && items.length < limit) {
    const body = m[1];
    const pick = (tag: string) => decode(body.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`))?.[1] ?? '');
    const source = pick('source');
    let title = pick('title');
    if (source && title.endsWith(` - ${source}`)) title = title.slice(0, -(source.length + 3));
    items.push({ title, source, link: pick('link'), time: Date.parse(pick('pubDate')) || 0 });
  }
  return items;
}

// ---------------------------------------------------------------- formatting
export const fmt = (n: number | undefined, d = 2) =>
  n != null && Number.isFinite(n) ? n.toLocaleString('en-IN', { minimumFractionDigits: d, maximumFractionDigits: d }) : '—';

export const currencySymbol = (c: string | undefined) =>
  ({ INR: '₹', USD: '$', EUR: '€', GBP: '£', JPY: '¥', HKD: 'HK$' } as Record<string, string>)[c ?? ''] ?? '';

/** 1.2K / 3.4M / 5.6B / 7.8T, or lakh-crore style for INR amounts. */
export function compact(n: number | undefined, currency?: string): string {
  if (n == null || !Number.isFinite(n)) return '—';
  const sign = n < 0 ? '-' : '';
  const a = Math.abs(n);
  const cur = currency ? currencySymbol(currency) : '';
  if (currency === 'INR') {
    if (a >= 1e12) return `${sign}${cur}${(a / 1e12).toFixed(2)}L Cr`;
    if (a >= 1e7) return `${sign}${cur}${(a / 1e7).toLocaleString('en-IN', { maximumFractionDigits: 0 })} Cr`;
    if (a >= 1e5) return `${sign}${cur}${(a / 1e5).toFixed(2)} L`;
  }
  const units: [number, string][] = [[1e12, 'T'], [1e9, 'B'], [1e6, 'M'], [1e3, 'K']];
  for (const [v, u] of units) if (a >= v) return `${sign}${cur}${(a / v).toFixed(2)}${u}`;
  return `${sign}${cur}${a.toFixed(2)}`;
}

export const pct = (n: number | undefined, d = 2) => (n == null || !Number.isFinite(n) ? '—' : `${n > 0 ? '+' : ''}${n.toFixed(d)}%`);
/** For ratios given as fractions (0.123 -> 12.30%). */
export const ratioPct = (n: number | undefined, d = 2) => (n == null || !Number.isFinite(n) ? '—' : `${(n * 100).toFixed(d)}%`);

export function ago(ms: number): string {
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
}
