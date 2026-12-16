#!/usr/bin/env node
// Glintick MCP server (stdio): market insight, rule backtests, trade planning and paper trading
// for Claude. It never places real orders. Run: npm run mcp
// Optional env: GLINTICK_SERVER_URL / GLINTICK_SERVER_KEY (real-time NSE quotes through your
// Glintick server), GLINTICK_PAPER_FILE (paper account file; default ~/.glintick/paper.json).
import { McpServer } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import * as z from 'zod/v4';
import { installYahooCookieJar } from './yahoo.ts';
import { PaperBook } from './paper.ts';
import { groqSentiment } from './sentimentGroq.ts';
import type { Candle, Snapshot, Summary } from '../src/api.ts';
import type { ConfluenceIO, ConfluenceResult } from '../src/confluence/types.ts';

// stdout carries the protocol: anything the shared code logs goes to stderr instead.
console.log = (...a: unknown[]) => console.error(...a);
installYahooCookieJar();

const { fetchCandles, fetchInsights, fetchNews, fetchScreener, fetchSnapshots, fetchSummary, searchSymbols } = await import('../src/api.ts');
const { GLOBAL_INDICES, INDIA_INDICES, INDIA_SECTORS, MACRO, NIFTY50, isIndianListing } = await import('../src/market.ts');
const { stockReport } = await import('../src/report.ts');
const { candleDate, testRule } = await import('../src/ruleTest.ts');
const { positionSize, checkPlan } = await import('../src/tradeMath.ts');
const { briefingFacts } = await import('../src/briefing.ts');
const { last, pulseScore, rsi, sma } = await import('../src/indicators.ts');
const { buildConfluence } = await import('../src/confluence/build.ts');
const { rangeSentence } = await import('../src/confluence/montecarlo.ts');
const { loadConfluenceHistory } = await import('../src/confluence/history.ts');
const { ruleNarrative } = await import('../src/confluence/narrative.ts');
const { scorecardSentence } = await import('../src/confluence/scorecard.ts');
const { sectorRotation, rotationSentence } = await import('../src/rotation.ts');
const { scanConfluence } = await import('../src/confluence/scan.ts');
const { breadthHistory } = await import('../src/breadthHistory.ts');
const { INVESTING_IDS, equityPanditHistory, investingHistory } = await import('./history-sources.ts');
const { compareCloses } = await import('../src/dataCheck.ts');
const { volCone } = await import('../src/volCone.ts');
const { correlationMatrix } = await import('../src/correlation.ts');
const { marketBrief } = await import('../src/marketBrief.ts');
const { MODEL_RECORD, modelReading, modelRecordSentence, tiltWords } = await import('../src/model/reading.ts');
const { rankByModel } = await import('../src/model/rank.ts');
const { seasonality } = await import('../src/seasonality.ts');
const { drawdowns } = await import('../src/drawdown.ts');
const { gapStats } = await import('../src/gaps.ts');
const { streaks } = await import('../src/streaks.ts');
const { weekdayReturns } = await import('../src/weekday.ts');
const { vixRegime } = await import('../src/vixRegime.ts');
const { returnDistribution } = await import('../src/distribution.ts');
const { offHighs } = await import('../src/offHighs.ts');
const { TRAINED } = await import('../src/model/trained.ts');
type ConfluenceHistory = import('../src/confluence/history.ts').ConfluenceHistory;

const SERVER_URL = (process.env.GLINTICK_SERVER_URL ?? '').trim().replace(/\/+$/, '');
const SERVER_KEY = process.env.GLINTICK_SERVER_KEY ?? '';
const NOT_ADVICE = 'Data and calculations only, not investment advice.';

// ------------------------------------------------------------------ data access (module scope, shared)
type Quote = Snapshot & { source?: 'angel' | 'yahoo' };

function timeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  return Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error(`${what} took longer than ${ms / 1000}s. Try again in a moment.`)), ms))]);
}

/** Quotes: your Glintick server first when configured (real-time NSE with Angel One), else Yahoo. */
async function quotes(symbols: string[]): Promise<Record<string, Quote>> {
  const uniq = [...new Set(symbols.map(norm))];
  if (SERVER_URL) {
    try {
      const res = await fetch(`${SERVER_URL}/quotes?symbols=${uniq.map(encodeURIComponent).join(',')}`, {
        headers: SERVER_KEY ? { 'X-Glintick-Key': SERVER_KEY } : {},
        signal: AbortSignal.timeout(10_000),
      });
      if (res.ok) {
        const data = (await res.json()) as Record<string, Quote>;
        if (Object.keys(data).length) return data;
      }
    } catch {
      // fall back to Yahoo below
    }
  }
  return timeout(fetchSnapshots(uniq), 20_000, 'Fetching quotes');
}

const candleCache = new Map<string, { at: number; candles: Candle[] }>();
async function daily(symbol: string): Promise<Candle[]> {
  const hit = candleCache.get(symbol);
  if (hit && Date.now() - hit.at < 30 * 60_000) return hit.candles;
  const { candles } = await timeout(fetchCandles(symbol, '1y'), 20_000, `Fetching ${symbol} history`);
  candleCache.set(symbol, { at: Date.now(), candles });
  return candles;
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (i < items.length) {
        const k = i++;
        out[k] = await fn(items[k]);
      }
    }),
  );
  return out;
}

const norm = (s: string) => s.trim().toUpperCase();
const unknownSymbol = (s: string) =>
  new Error(`No market data for "${s}". Check the symbol with glintick_search_symbols: NSE stocks end in .NS (RELIANCE.NS), BSE in .BO, US stocks have none (AAPL), indices start with ^ (^NSEI).`);

async function quoteOf(symbol: string): Promise<Quote> {
  const q = (await quotes([symbol]))[norm(symbol)];
  if (!q) throw unknownSymbol(symbol);
  return q;
}

// ------------------------------------------------------------------ formatting
const FORMAT = z.enum(['markdown', 'json']).default('markdown').describe("'markdown' for readable text (default), 'json' for structured data");
type Fmt = 'markdown' | 'json';

function reply(format: Fmt, data: Record<string, unknown>, md: () => string) {
  if (format === 'json') return { content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }], structuredContent: data };
  return { content: [{ type: 'text' as const, text: md() }] };
}

const n2 = (x: number | null | undefined, d = 2) => (x == null || !Number.isFinite(x) ? '—' : x.toLocaleString('en-IN', { maximumFractionDigits: d, minimumFractionDigits: d }));
const pctS = (x: number | null | undefined) => (x == null || !Number.isFinite(x) ? '—' : `${x >= 0 ? '+' : ''}${x.toFixed(2)}%`);
const money = (x: number | null | undefined, cur?: string) => (x == null ? '—' : `${cur === 'INR' ? '₹' : cur === 'USD' ? '$' : ''}${n2(x)}${cur && cur !== 'INR' && cur !== 'USD' ? ` ${cur}` : ''}`);
const big = (x?: number) => (x == null ? '—' : x >= 1e12 ? `${(x / 1e12).toFixed(2)}T` : x >= 1e9 ? `${(x / 1e9).toFixed(2)}B` : x >= 1e7 ? `${(x / 1e7).toFixed(2)} Cr` : x >= 1e5 ? `${(x / 1e5).toFixed(2)} L` : x.toLocaleString('en-IN'));
const delayNote = (q: Quote) =>
  isIndianListing(q.symbol) && q.source !== 'angel' ? ' (NSE/BSE prices from Yahoo can be up to 15 minutes delayed)' : '';
const quoteLine = (q: Quote) => `**${q.name || q.symbol}** (${q.symbol}): ${money(q.price, q.currency)} ${pctS(q.changePct)}${q.source === 'angel' ? ' · real-time' : ''} · ${q.marketState || 'market state unknown'}`;

// ------------------------------------------------------------------ schemas shared by tools
const SYMBOL = z.string().min(1).max(30).describe('Market symbol: RELIANCE.NS (NSE), 500325.BO (BSE), AAPL (US), ^NSEI (Nifty 50), USDINR=X, BTC-USD');
const FIELD = z
  .enum(['last', 'open', 'high', 'low', 'prevClose', 'change', 'changePct', 'volume', 'relVolume', 'rsi14', 'sma50Pct', 'sma200Pct'])
  .describe('last = price; changePct = % change on the day; relVolume = volume ÷ 20-day average; rsi14 = 14-day RSI; sma50Pct / sma200Pct = % above (+) or below (−) that moving average');
const CONDITION = z.strictObject({ field: FIELD, op: z.enum(['above', 'below']).describe('above means ≥, below means ≤'), value: z.number().describe('Threshold, e.g. 30 for RSI, -3 for a 3% fall, 2 for double volume') });

// ------------------------------------------------------------------ confluence formatting
const cell = (t: string) => t.replace(/\|/g, '/').replace(/\s+/g, ' ').trim();
const signed = (n: number) => `${n > 0 ? '+' : ''}${Math.round(n)}`;

function confluenceMarkdown(r: ConfluenceResult, hist?: ConfluenceHistory | null): string {
  const c = r.currency;
  const newsStream = r.streams.find((x) => x.key === 'news');
  const evidence = newsStream?.available ? (newsStream.evidence ?? []).slice(0, 3) : [];
  let range = '';
  if (r.range) {
    try {
      range = rangeSentence(r.range, c);
    } catch {
      range = '';
    }
  }
  const narrative = ruleNarrative(r, hist ?? null);
  const bt = r.backtest;
  const pctOf = (x: number | null) => (x == null ? '—' : `${x.toFixed(0)}%`);
  const btLine = bt
    ? bt.signals
      ? `**Historical check** (${bt.rule}, ${bt.horizonDays}-day horizon): ${bt.signals} past signals averaged ${pctS(bt.avgReturnPct)} and rose ${pctOf(bt.upPct)} of the time, vs ${pctS(bt.baselineAvgPct)} and ${pctOf(bt.baselineUpPct)} on all days. ${bt.caveat}`
      : `**Historical check** (${bt.rule}): ${bt.caveat} For reference, the stock's ordinary ${bt.horizonDays}-day return over the period averaged ${pctS(bt.baselineAvgPct)} and was positive ${pctOf(bt.baselineUpPct)} of the time.`
    : '';
  return [
    `## Confluence: ${r.name} (${r.symbol})`,
    `${money(r.price, c)} ${pctS(r.changePct)} today · as of ${r.asOf.slice(0, 16).replace('T', ' ')} UTC`,
    `\n**${r.summary.headline}** Confluence score **${r.summary.score}/100** (${r.summary.aligned} of ${r.summary.of} available streams aligned; 50 = no edge).`,
    `**Coherence ${r.summary.coherence.grade}** (${r.summary.coherence.value}/100): ${r.summary.coherence.sentence}`,
    r.timeframes?.readings.length ? `**Timeframes:** ${r.timeframes.sentence} ${r.timeframes.readings.map((t) => `${t.timeframe}: ${t.detail}.`).join(' ')}` : '',
    '\n| stream | reading | score | why |',
    '|---|---|---|---|',
    ...r.streams.map((x) => `| ${x.label} | ${x.available ? x.direction : 'no data'} | ${x.available ? signed(x.score) : '—'} | ${cell(x.reason)} |`),
    r.regime ? `\n**Market regime:** ${r.regime.description}` : '',
    range ? `\n**Simulated range:** ${range}${r.calibration ? ` ${r.calibration.sentence}` : ''}` : '',
    btLine ? `\n${btLine}` : '',
    evidence.length ? `\n**Headlines behind the news reading:**\n${evidence.map((e) => `- ${e.text}${e.source ? ` (${e.source})` : ''}`).join('\n')}` : '',
    hist && hist.points.length >= 2 ? historyMarkdown(hist) : '',
    `\n**Cited summary (rules):** ${narrative.sentences.map((x) => `${x.text} [${x.cites.join('][')}]`).join(' ')}`,
    `\n**Facts cited:**\n${narrative.facts.filter((f) => narrative.sentences.some((x) => x.cites.includes(f.id))).map((f) => `[${f.id}] ${f.text}${f.link ? ` (${f.link})` : ''}`).join('\n')}`,
    `\n**Track record:** ${scorecardSentence()}`,
    `\n_${r.disclaimer}_`,
  ].filter(Boolean).join('\n');
}

function historyMarkdown(h: ConfluenceHistory): string {
  const pts = h.points;
  const scores = pts.map((p) => p.score);
  // One sampled row every ~10 sessions keeps the table short.
  const every = Math.max(1, Math.round(pts.length / 18));
  const rows = pts.filter((_, i) => i % every === 0 || i === pts.length - 1);
  return [
    `\n**Score history** (${pts.length} sessions, ${pts[0].date} to ${pts[pts.length - 1].date}): price-based score ranged ${Math.min(...scores)}–${Math.max(...scores)}. ${h.stabilitySentence}`,
    '\n| date | close | score | reading |',
    '|---|---|---|---|',
    ...rows.map((p) => `| ${p.date} | ${n2(p.close)} | ${p.score} | ${p.direction} (${p.aligned}/${p.of}) |`),
    `\n_${h.note}_`,
  ].join('\n');
}

/** Data access for the Confluence tools: Yahoo prices, Google News, Groq headline scoring when keyed. */
/** NSE index history from Investing.com (used with permission) when it has the index, else null. */
async function indexHistory(sym: string, years: number): Promise<Candle[] | null> {
  if (!INVESTING_IDS[sym]) return null;
  try {
    const c = await timeout(investingHistory(sym, years), 60_000, `Fetching ${sym} history`);
    return c.length > 60 ? c : null;
  } catch {
    return null;
  }
}

function confluenceIO(): ConfluenceIO {
  return {
    quotes,
    daily: async (sym) => (await indexHistory(sym, 1)) ?? daily(sym),
    history: async (sym) => (await indexHistory(sym, 2)) ?? (await timeout(fetchCandles(sym, '2y'), 20_000, `Fetching ${sym} history`)).candles,
    news: async (query, region) =>
      (await timeout(fetchNews(query, region, 15), 15_000, 'News')).map((x) => ({ title: x.title, source: x.source, link: x.link, time: x.time })),
    sector: async (sym) => {
      try {
        return (await timeout(fetchSummary(sym), 20_000, 'Company data')).profile?.sector;
      } catch {
        return undefined;
      }
    },
    llmSentiment: process.env.GROQ_API_KEY ? (headlines, company) => groqSentiment(headlines, company, { apiKey: process.env.GROQ_API_KEY }) : undefined,
  };
}

const paper = new PaperBook();

// ------------------------------------------------------------------ server
function createServer(): McpServer {
  const server = new McpServer(
    { name: 'glintick-mcp-server', version: '1.0.0' },
    {
      instructions: `Glintick: market data and analysis for Indian (NSE/BSE) and US stocks, indices, FX, commodities and crypto.
Use it to look up prices, explain moves, study a stock, screen the Nifty 50, test trigger rules on past data, size and sanity-check trades, and practise with a paper account.
Confluence (glintick_confluence) reads five independent streams for one stock (trend, news sentiment, market regime, breadth & sector, global backdrop), says how many agree, simulates a 30-day price range from the stock's own history and checks how similar agreement played out in the past.
It cannot place real orders: real trades happen in the user's broker app. Everything it returns is data and rule-based calculation, not investment advice; present it that way and don't tell the user to buy or sell.
Symbols: NSE stocks end in .NS (RELIANCE.NS), BSE in .BO, US have no suffix (AAPL), indices start with ^ (^NSEI = Nifty 50, ^BSESN = Sensex). Use glintick_search_symbols when unsure.`,
    },
  );

  server.registerTool(
    'glintick_search_symbols',
    {
      title: 'Search symbols',
      description: `Find the market symbol for a company, index, currency or crypto by name.
Returns symbol, name, exchange and type for each match. Use this before other tools when you only have a name.
Examples: "HDFC Bank" -> HDFCBANK.NS; "apple" -> AAPL; "nifty bank" -> ^NSEBANK.`,
      inputSchema: z.strictObject({ query: z.string().min(1).max(80).describe('Company, index or asset name'), limit: z.number().int().min(1).max(12).default(8), response_format: FORMAT }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async ({ query, limit, response_format }) => {
      const hits = (await timeout(searchSymbols(query), 15_000, 'Search')).slice(0, limit);
      if (!hits.length) throw new Error(`Nothing found for "${query}". Try a shorter or different name (e.g. "Reliance" instead of "Reliance Industries Ltd").`);
      return reply(response_format, { query, results: hits }, () => `Matches for "${query}":\n${hits.map((h) => `- **${h.symbol}**: ${h.name} (${h.exchange}, ${h.type})`).join('\n')}`);
    },
  );

  server.registerTool(
    'glintick_get_quotes',
    {
      title: 'Get quotes',
      description: `Current price, day change, day range, volume and 52-week range for up to 25 symbols.
Use for "what's X trading at", comparing a few stocks, or checking indices. For a full analysis of one stock use glintick_stock_report.`,
      inputSchema: z.strictObject({ symbols: z.array(SYMBOL).min(1).max(25), response_format: FORMAT }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async ({ symbols, response_format }) => {
      const q = await quotes(symbols);
      const rows = symbols.map(norm).map((s) => q[s]).filter(Boolean);
      const missing = symbols.map(norm).filter((s) => !q[s]);
      if (!rows.length) throw unknownSymbol(symbols.join(', '));
      const data = {
        quotes: rows.map((r) => ({
          symbol: r.symbol, name: r.name, currency: r.currency, price: r.price, change: r.change, changePct: r.changePct,
          dayLow: r.low, dayHigh: r.high, prevClose: r.prevClose, volume: r.volume, avgVolume: r.avgVolume,
          wk52Low: r.wk52Low, wk52High: r.wk52High, marketState: r.marketState, realTime: r.source === 'angel',
        })),
        notFound: missing,
      };
      return reply(response_format, data, () =>
        [
          ...rows.map((r) => `${quoteLine(r)}\n  day ${money(r.low, r.currency)}–${money(r.high, r.currency)} · vol ${big(r.volume)} · 52w ${money(r.wk52Low, r.currency)}–${money(r.wk52High, r.currency)}${delayNote(r)}`),
          missing.length ? `\nNot found: ${missing.join(', ')} (check with glintick_search_symbols).` : '',
        ].join('\n'),
      );
    },
  );

  server.registerTool(
    'glintick_market_overview',
    {
      title: 'Market overview',
      description: `Snapshot of a whole market.
- india: Nifty, Sensex, Bank Nifty, IT, India VIX, sector indices, Nifty 50 breadth (advancing vs declining) and its top gainers and losers
- us: S&P 500, Nasdaq, Dow, plus top US gainers, losers and most active
- global: world indices, currencies, commodities, crypto and bond yields
Use for "how's the market today?"`,
      inputSchema: z.strictObject({ market: z.enum(['india', 'us', 'global']).default('india'), response_format: FORMAT }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async ({ market, response_format }) => {
      const pick = (q: Record<string, Quote>, list: { symbol: string; label: string }[]) =>
        list.map((x) => q[x.symbol] && { label: x.label, symbol: x.symbol, price: q[x.symbol].price, changePct: q[x.symbol].changePct }).filter(Boolean) as { label: string; symbol: string; price: number; changePct: number }[];
      const line = (r: { label: string; price: number; changePct: number }) => `- ${r.label}: ${n2(r.price)} ${pctS(r.changePct)}`;

      if (market === 'india') {
        const niftySyms = NIFTY50; // already NSE symbols (RELIANCE.NS …)
        const q = await quotes([...INDIA_INDICES, ...INDIA_SECTORS].map((x) => x.symbol).concat(niftySyms));
        const stocks = niftySyms.map((s) => q[s]).filter(Boolean).sort((a, b) => b.changePct - a.changePct);
        const brief = (r: Quote) => ({ symbol: r.symbol, name: r.name, price: r.price, changePct: r.changePct });
        const data = {
          indices: pick(q, INDIA_INDICES),
          sectors: pick(q, INDIA_SECTORS).sort((a, b) => b.changePct - a.changePct),
          breadth: { advancing: stocks.filter((s) => s.changePct > 0).length, declining: stocks.filter((s) => s.changePct < 0).length, of: stocks.length },
          topGainers: stocks.slice(0, 5).map(brief),
          topLosers: stocks.slice(-5).reverse().map(brief),
          marketState: q['^NSEI']?.marketState,
        };
        return reply(response_format, data, () =>
          [
            `## Indian market (${data.marketState ?? 'state unknown'})`,
            ...data.indices.map(line),
            `\n**Nifty 50 breadth:** ${data.breadth.advancing} up, ${data.breadth.declining} down (of ${data.breadth.of})`,
            '\n**Sectors (best to worst):**',
            ...data.sectors.map(line),
            '\n**Top Nifty 50 gainers:**',
            ...data.topGainers.map((r) => `- ${r.symbol}: ${n2(r.price)} ${pctS(r.changePct)}`),
            '\n**Top Nifty 50 losers:**',
            ...data.topLosers.map((r) => `- ${r.symbol}: ${n2(r.price)} ${pctS(r.changePct)}`),
            '\nYahoo NSE prices can be up to 15 minutes delayed.',
          ].join('\n'),
        );
      }
      if (market === 'us') {
        const idx = [{ symbol: '^GSPC', label: 'S&P 500' }, { symbol: '^IXIC', label: 'Nasdaq' }, { symbol: '^DJI', label: 'Dow Jones' }, { symbol: '^VIX', label: 'VIX' }];
        const [q, gainers, losers, actives] = await Promise.all([
          quotes(idx.map((x) => x.symbol)),
          fetchScreener('day_gainers', 5).catch(() => []),
          fetchScreener('day_losers', 5).catch(() => []),
          fetchScreener('most_actives', 5).catch(() => []),
        ]);
        const brief = (r: Snapshot) => ({ symbol: r.symbol, name: r.name, price: r.price, changePct: r.changePct });
        const data = { indices: pick(q, idx), topGainers: gainers.map(brief), topLosers: losers.map(brief), mostActive: actives.map(brief), marketState: q['^GSPC']?.marketState };
        const list = (rs: ReturnType<typeof brief>[]) => rs.map((r) => `- ${r.symbol} (${r.name}): $${n2(r.price)} ${pctS(r.changePct)}`);
        return reply(response_format, data, () =>
          [`## US market (${data.marketState ?? 'state unknown'})`, ...data.indices.map(line), '\n**Top gainers:**', ...list(data.topGainers), '\n**Top losers:**', ...list(data.topLosers), '\n**Most active:**', ...list(data.mostActive)].join('\n'),
        );
      }
      const groups = [{ group: 'World indices', items: GLOBAL_INDICES }, ...MACRO];
      const q = await quotes(groups.flatMap((g) => g.items.map((i) => i.symbol)));
      const data = { groups: groups.map((g) => ({ group: g.group, items: pick(q, g.items) })) };
      return reply(response_format, data, () => data.groups.map((g) => `**${g.group}**\n${g.items.map(line).join('\n')}`).join('\n\n'));
    },
  );

  server.registerTool(
    'glintick_stock_report',
    {
      title: 'Stock report',
      description: `Full data report on one stock or index: price and day move, why it's moving (vs its index, volume, headlines), trend (vs 20/50/200-day averages, golden/death cross), momentum (RSI, MACD), volatility (ATR, annual), volume, 52-week range, returns (1w to 1y), support/resistance levels, valuation (P/E, P/B, yield), analyst targets, next results date, a 0–100 rules-based signal score, and plain-language notes.
Use for "analyse TCS", "what's going on with Reliance", or before planning a trade. ${NOT_ADVICE}`,
      inputSchema: z.strictObject({ symbol: SYMBOL, include_news: z.boolean().default(true).describe('Add up to 5 recent headlines'), response_format: FORMAT }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async ({ symbol, include_news, response_format }) => {
      const sym = norm(symbol);
      const india = isIndianListing(sym) || sym.startsWith('^NSE') || sym.startsWith('^CNX');
      const bench = india ? '^NSEI' : '^GSPC';
      const [q, candles, summary, levels] = await Promise.all([
        quotes([sym, bench]),
        daily(sym).catch(() => [] as Candle[]),
        timeout(fetchSummary(sym), 20_000, 'Company data').catch(() => null as Summary | null),
        timeout(fetchInsights(sym), 15_000, 'Technical levels').catch(() => null),
      ]);
      const snap = q[sym];
      if (!snap) throw unknownSymbol(symbol);
      const news = include_news ? await timeout(fetchNews(`${(snap.name || sym).replace(/\b(Ltd|Limited|Inc|Corp|Corporation)\.?$/i, '').trim()} stock`, india ? 'IN' : 'US', 5), 15_000, 'News').catch(() => []) : [];
      const report = stockReport({ snapshot: snap, daily: candles, summary, levels });
      const why = briefingFacts({
        symbol: sym, name: snap.name, snap, news,
        index: q[bench] && bench !== sym ? { label: india ? 'Nifty 50' : 'S&P 500', changePct: q[bench].changePct } : undefined,
        avgVolume: snap.avgVolume ?? summary?.stats.avgVolume, nextEarnings: summary?.nextEarnings,
      }).filter((f) => f.kind !== 'news').map((f) => f.text);
      const data = { ...report, whyMoving: why, headlines: news.map((x) => ({ title: x.title, source: x.source, link: x.link, time: new Date(x.time).toISOString() })), realTime: snap.source === 'angel', disclaimer: NOT_ADVICE };
      const c = report.currency;
      return reply(response_format, data, () =>
        [
          `## ${report.name} (${report.symbol})`,
          `${money(report.price, c)} ${pctS(report.changePct)} today${data.realTime ? ' · real-time' : delayNote(snap)}`,
          why.length ? `\n**Why it's moving:** ${why.join(' ')}` : '',
          `\n**Trend:** ${report.trend.label}. vs 20-day ${pctS(report.trend.vsSma20Pct)}, 50-day ${pctS(report.trend.vsSma50Pct)}, 200-day ${pctS(report.trend.vsSma200Pct)}${report.trend.recentCross !== 'none' ? `; recent ${report.trend.recentCross} cross` : ''}`,
          `**Momentum:** RSI(14) ${report.momentum.rsi14 ?? '—'}${report.momentum.rsiZone ? ` (${report.momentum.rsiZone})` : ''}; MACD ${report.momentum.macd ?? '—'}`,
          `**Volatility:** ATR(14) ${money(report.volatility.atr14, c)} (${report.volatility.atrPct ?? '—'}% a day); annualised ${report.volatility.annualVolPct ?? '—'}%`,
          `**Volume:** ${big(report.volume.today)} vs avg ${big(report.volume.average)}${report.volume.relative ? ` (${report.volume.relative}×)` : ''}`,
          `**52-week range:** ${money(report.range52w.low, c)}–${money(report.range52w.high, c)}; at ${report.range52w.positionPct ?? '—'}% of range, ${pctS(report.range52w.fromHighPct)} from high`,
          `**Returns:** 1w ${pctS(report.returns.w1)} · 1m ${pctS(report.returns.m1)} · 3m ${pctS(report.returns.m3)} · 6m ${pctS(report.returns.m6)} · 1y ${pctS(report.returns.y1)}`,
          `**Levels** (${report.levels.source === 'technical-research' ? 'technical research' : '20-day swing low/high'}): support ${money(report.levels.support, c)}, resistance ${money(report.levels.resistance, c)}${report.levels.stop ? `, suggested stop in that research ${money(report.levels.stop, c)}` : ''}`,
          `**Valuation:** P/E ${report.valuation.pe ?? '—'} · fwd P/E ${report.valuation.forwardPe ?? '—'} · P/B ${report.valuation.priceToBook ?? '—'} · yield ${report.valuation.dividendYieldPct ?? '—'}% · mkt cap ${big(report.valuation.marketCap)}`,
          report.analysts.targetMean ? `**Analysts:** mean target ${money(report.analysts.targetMean, c)} (${pctS(report.analysts.upsidePct)}), ${report.analysts.count ?? '?'} analysts, consensus "${report.analysts.consensus ?? '—'}"` : '',
          report.events.nextEarnings ? `**Next results:** ${report.events.nextEarnings} (in ${report.events.daysToEarnings} days)` : '',
          `**Signal score:** ${report.score.value}/100 (rules-based: ${report.score.signals.map((s) => `${s.name} ${s.value} ${s.verdict.toLowerCase()}`).join('; ')})`,
          report.notes.length ? `\n**What stands out:**\n${report.notes.map((x) => `- ${x}`).join('\n')}` : '',
          data.headlines.length ? `\n**Headlines:**\n${data.headlines.map((h) => `- ${h.title}${h.source ? ` (${h.source})` : ''}`).join('\n')}` : '',
          `\n_${NOT_ADVICE}_`,
        ].filter(Boolean).join('\n'),
      );
    },
  );

  server.registerTool(
    'glintick_confluence',
    {
      title: 'Confluence: how many signals agree',
      description: `Five independent readings of one stock's situation and how many of them agree, as a 0–100 Confluence score (50 = no edge; higher = the streams lean bullish together, lower = bearish together).
Streams:
- Trend: the stock's own price vs its 20/50/200-day averages, momentum (RSI, MACD) and recent returns
- News sentiment: recent headlines about the company scored positive/negative (an open model when the server has a Groq key, otherwise a transparent word list), with the headlines that drove it
- Market regime: is the benchmark (Nifty 50 for Indian stocks, S&P 500 for US) trending up/down or range-bound, and is volatility (India VIX / VIX) calm or stressed
- Breadth & sector: how many Nifty 50 stocks are rising, how the stock's sector index (e.g. NIFTY IT) is doing, and the stock vs its index today
- Global backdrop: S&P 500, Asian markets, crude oil, US 10-year yield, dollar index and (for India) the rupee
Also returns coherence (how strongly the streams agree, graded A–D, not just how many), the trend on the daily, weekly and monthly charts and whether they agree, a short summary in which every sentence cites numbered facts, a simulated 30-trading-day price range (resampling the stock's own past daily moves, when simulate is true), a small historical check, optionally the price-based score over the last 180 sessions (history: true), and the score's 10-year track record: in that test it did NOT predict returns, so present it as a description of today, never a forecast.
Streams with missing data are shown as "no data" and not counted.
Use for "is everything lining up for Infosys?", "do the signals agree on TCS?", "what's the overall picture for AAPL?". It reports agreement, not a prediction. ${NOT_ADVICE}`,
      inputSchema: z.strictObject({
        symbol: SYMBOL,
        simulate: z.boolean().default(true).describe('Add the simulated 30-day price range (bootstrap of past daily moves)'),
        history: z.boolean().default(false).describe('Add the price-based score for each of the last 180 sessions (about 10 more data requests)'),
        response_format: FORMAT,
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async ({ symbol, simulate, history, response_format }) => {
      const io = confluenceIO();
      const r: ConfluenceResult = await buildConfluence(symbol, io, { simulate, backtest: true });
      const hist = history ? await loadConfluenceHistory(r.symbol, io, { sessions: 180 }).catch(() => null) : null;
      const narrative = ruleNarrative(r, hist);
      const data = { ...r, ...(hist ? { history: hist } : {}), narrative, trackRecord: scorecardSentence() };
      return reply(response_format, data as unknown as Record<string, unknown>, () => confluenceMarkdown(r, hist));
    },
  );

  server.registerTool(
    'glintick_confluence_scan',
    {
      title: 'Confluence scan',
      description: `Confluence readings for every Nifty 50 stock (or a list you give), sorted by score: direction, how many streams agree, coherence grade and the daily/weekly/monthly trend.
Use for "which Nifty stocks have the most signals lining up?", "rank my watchlist by Confluence". News is not included in the scan (one search per stock is too many); use glintick_confluence on a single stock for the full five-stream reading.
In a 10-year test the score did NOT predict returns: present the ranking as a description of today, never as picks. ${NOT_ADVICE}`,
      inputSchema: z.strictObject({
        symbols: z.array(SYMBOL).min(1).max(60).optional().describe('Stocks to scan; default: the Nifty 50'),
        limit: z.number().int().min(1).max(60).default(15).describe('How many rows to show, highest score first'),
        response_format: FORMAT,
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async ({ symbols, limit, response_format }) => {
      const list = (symbols?.length ? symbols.map(norm) : [...NIFTY50]).slice(0, 60);
      const res = await scanConfluence(list, confluenceIO(), { concurrency: 4 });
      if (!res.rows.length) throw new Error('Could not read any of those stocks right now. Check the symbols or try again in a moment.');
      const shown = res.rows.slice(0, limit);
      const bottom = res.rows.length > limit ? res.rows.slice(-Math.min(5, res.rows.length - limit)) : [];
      const line = (r: (typeof res.rows)[number], i: number) => `| ${i} | ${r.symbol} | ${r.score} | ${r.direction} (${r.aligned}/${r.of}) | ${r.grade} | ${r.timeframes ?? '—'} | ${pctS(r.changePct)} |`;
      return reply(response_format, { rows: res.rows, failed: res.failed, note: res.note, trackRecord: scorecardSentence() }, () =>
        [
          `## Confluence scan: ${res.rows.length} stocks`,
          '\n| # | symbol | score | reading | coherence | timeframes | today |',
          '|---|---|---|---|---|---|---|',
          ...shown.map((r, i) => line(r, i + 1)),
          bottom.length ? `\nLowest:\n\n| # | symbol | score | reading | coherence | timeframes | today |\n|---|---|---|---|---|---|---|\n${bottom.map((r) => line(r, res.rows.indexOf(r) + 1)).join('\n')}` : '',
          res.failed.length ? `\nNot read: ${res.failed.join(', ')}.` : '',
          `\n${res.note}`,
          `\n**Track record:** ${scorecardSentence()}`,
          `\n_${NOT_ADVICE}_`,
        ].filter(Boolean).join('\n'),
      );
    },
  );

  server.registerTool(
    'glintick_breadth_history',
    {
      title: 'Nifty 50 breadth history',
      description: `How broad the Nifty 50's moves have been: the share of its stocks above their 50-day and 200-day averages, and the advance/decline line (running total of rising minus falling stocks), over recent sessions, from each member's daily closes.
Use for "is the rally broad?", "how many Nifty stocks are above their 200-day average?", "is participation improving?". ${NOT_ADVICE}`,
      inputSchema: z.strictObject({
        sessions: z.number().int().min(20).max(250).default(120).describe('How many recent sessions to cover'),
        response_format: FORMAT,
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async ({ sessions, response_format }) => {
      const io = confluenceIO();
      const index = await io.history!('^NSEI').catch(() => [] as Candle[]);
      if (!index.length) throw new Error('Could not load the Nifty 50 history right now. Try again in a moment.');
      const members: Candle[][] = [];
      for (let i = 0; i < NIFTY50.length; i += 6) members.push(...(await Promise.all(NIFTY50.slice(i, i + 6).map((m) => io.history!(m).catch(() => [] as Candle[])))));
      const h = breadthHistory(members, index, { sessions });
      const every = Math.max(1, Math.round(h.points.length / 12));
      const rows = h.points.filter((_, i) => i % every === 0 || i === h.points.length - 1);
      const pc = (x: number | null) => (x == null ? '—' : `${x}%`);
      return reply(response_format, h as unknown as Record<string, unknown>, () =>
        [
          `## Nifty 50 breadth, last ${h.points.length} sessions (${h.members} stocks)`,
          `\n${h.sentence}`,
          '\n| date | above 50-day | above 200-day | rising | falling | A/D line |',
          '|---|---|---|---|---|---|',
          ...rows.map((p) => `| ${p.date} | ${pc(p.above50)} | ${pc(p.above200)} | ${p.advancing} | ${p.declining} | ${p.adLine} |`),
          `\n_${NOT_ADVICE}_`,
        ].join('\n'),
      );
    },
  );

  server.registerTool(
    'glintick_volatility',
    {
      title: 'Volatility cone',
      description: `How volatile a stock is now compared with its own past: annualised realised volatility over 10, 20, 60 and 120 sessions, each against its range (lowest, middle half, median, highest) and percentile over the last two years.
Use for "is INFY unusually volatile?", "how calm is the market?", or before sizing a position. ${NOT_ADVICE}`,
      inputSchema: z.strictObject({ symbol: SYMBOL, response_format: FORMAT }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async ({ symbol, response_format }) => {
      const sym = norm(symbol);
      const candles = (await indexHistory(sym, 2)) ?? (await timeout(fetchCandles(sym, '2y'), 20_000, `Fetching ${sym}`)).candles;
      if (!candles.length) throw unknownSymbol(sym);
      const cone = volCone(candles);
      return reply(response_format, { symbol: sym, ...cone }, () =>
        [
          `## Volatility cone: ${sym}`,
          `\n${cone.sentence}`,
          '\n| window | now | percentile | lowest | middle half | median | highest |',
          '|---|---|---|---|---|---|---|',
          ...cone.rows.map((r) => `| ${r.window} days | ${r.now}% | ${r.percentile}th | ${r.min}% | ${r.p25}–${r.p75}% | ${r.median}% | ${r.max}% |`),
          '\nAnnualised realised volatility of daily closes.',
        ].join('\n'),
      );
    },
  );

  server.registerTool(
    'glintick_correlation',
    {
      title: 'Correlation of stocks',
      description: `How closely 2 to 12 stocks have moved together: the correlation of their daily returns over the last 120 shared sessions (−1 opposite, 0 unrelated, 1 in lockstep), the average across pairs, and the most and least related pairs.
Use for "how diversified are TCS, INFY and HDFCBANK?", "does gold move against the Nifty?". Past correlation can change. ${NOT_ADVICE}`,
      inputSchema: z.strictObject({ symbols: z.array(SYMBOL).min(2).max(12), sessions: z.number().int().min(30).max(240).default(120), response_format: FORMAT }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async ({ symbols, sessions, response_format }) => {
      const list = [...new Set(symbols.map(norm))];
      const series = Object.fromEntries(await Promise.all(list.map(async (sym) => [sym, await daily(sym).catch(() => [] as Candle[])] as const)));
      const m = correlationMatrix(series, { sessions });
      if (m.average == null) throw new Error('Need at least two of those symbols with enough shared daily history.');
      return reply(response_format, m as unknown as Record<string, unknown>, () =>
        [
          `## Correlation of daily returns (${m.sessions} sessions)`,
          `\n${m.sentence}`,
          `\n| | ${m.symbols.join(' | ')} |`,
          `|---|${m.symbols.map(() => '---').join('|')}|`,
          ...m.symbols.map((row, i) => `| ${row} | ${m.matrix[i].map((v) => v.toFixed(2)).join(' | ')} |`),
          `\n_Past correlation can change. ${NOT_ADVICE}_`,
        ].join('\n'),
      );
    },
  );

  server.registerTool(
    'glintick_data_check',
    {
      title: 'Price data check',
      description: `Checks recent daily closes from Yahoo (the source Glintick shows) against a second source, date by date: EquityPandit for NSE stocks, Investing.com for the Indian indices Glintick reads from it (${Object.keys(INVESTING_IDS).join(', ')}). Says whether they match, differ by a steady factor (usually a corporate-action adjustment, or a different index under the same name), or differ on particular days (a data error in one of them).
Use before relying on a recent price move, or when a move looks wrong.`,
      inputSchema: z.strictObject({
        symbol: z.string().regex(/^([A-Za-z0-9&-]{1,20}\.NS|\^[A-Za-z]{2,12})$/i, 'An NSE symbol such as TCS.NS, or an index such as ^NSEI').describe('NSE stock (TCS.NS) or Indian index (^NSEI)'),
        days: z.number().int().min(5).max(120).default(20).describe('How many recent sessions to compare'),
        response_format: FORMAT,
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async ({ symbol, days, response_format }) => {
      const sym = norm(symbol);
      const isIndex = sym.startsWith('^');
      if (isIndex && !INVESTING_IDS[sym]) throw new Error(`No second source for ${sym}. Indices checked: ${Object.keys(INVESTING_IDS).join(', ')}.`);
      const refName = isIndex ? 'Investing.com' : 'EquityPandit';
      const [yahoo, ref] = await Promise.all([
        timeout(fetchCandles(sym, '1y'), 20_000, `Fetching ${sym}`).then((r) => r.candles),
        timeout(isIndex ? investingHistory(sym, 1) : equityPanditHistory(sym), 60_000, refName),
      ]);
      if (!ref.length) throw new Error(`${refName} has no history for ${sym}.`);
      const c = compareCloses(yahoo, ref, { days, referenceName: refName });
      return reply(response_format, { symbol: sym, primary: 'Yahoo', reference: refName, ...c }, () =>
        [
          `## Price check: ${sym}`,
          `\n**${c.verdict}**: ${c.sentence}`,
          c.differing.length ? `\n| date | Yahoo | ${refName} | difference |\n|---|---|---|---|\n${c.differing.map((d) => `| ${d.date} | ${n2(d.primary)} | ${n2(d.reference)} | ${d.pct > 0 ? '+' : ''}${d.pct}% |`).join('\n')}` : '',
          `\n${refName} data is used with permission.`,
        ].filter(Boolean).join('\n'),
      );
    },
  );

  server.registerTool(
    'glintick_market_brief',
    {
      title: 'Market brief (cited)',
      description: `A short cited brief on the Indian market: the Nifty 50's move, regime, daily/weekly/monthly trend, breadth today and over time, the global backdrop and the leading and lagging sectors. Every sentence lists the numbered facts it uses, and the facts are returned too.
Use for "how is the market looking?", "give me the big picture". It describes where the market stands, not where it is going. ${NOT_ADVICE}`,
      inputSchema: z.strictObject({ include_breadth_history: z.boolean().default(false).describe('Add breadth over the last 120 sessions (about 50 more data requests)'), response_format: FORMAT }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async ({ include_breadth_history, response_format }) => {
      const io = confluenceIO();
      const nifty = await buildConfluence('^NSEI', { ...io, news: async () => [] }, { simulate: false, backtest: false });
      const bench = (await indexHistory('^NSEI', 1)) ?? (await daily('^NSEI').catch(() => [] as Candle[]));
      const rotation: import('../src/rotation.ts').SectorRotation[] = [];
      for (const s of INDIA_SECTORS) {
        const c = (await indexHistory(s.symbol, 1)) ?? (await daily(s.symbol).catch(() => [] as Candle[]));
        const r = sectorRotation(s.symbol, s.label, c, bench);
        if (r) rotation.push(r);
      }
      let breadth: import('../src/breadthHistory.ts').BreadthHistory | null = null;
      if (include_breadth_history) {
        const members: Candle[][] = [];
        for (let i = 0; i < NIFTY50.length; i += 6) members.push(...(await Promise.all(NIFTY50.slice(i, i + 6).map((m) => io.history!(m).catch(() => [] as Candle[])))));
        breadth = breadthHistory(members, (await io.history!('^NSEI').catch(() => [] as Candle[])), { sessions: 120 });
      }
      const b = marketBrief(nifty, rotation, breadth);
      return reply(response_format, b as unknown as Record<string, unknown>, () =>
        [
          '## Market brief: India',
          `\n${b.sentences.map((x) => `${x.text} [${x.cites.join('][')}]`).join(' ')}`,
          `\n**Facts:**\n${b.facts.map((f) => `[${f.id}] ${f.text}`).join('\n')}`,
          `\n_${NOT_ADVICE}_`,
        ].join('\n'),
      );
    },
  );

  server.registerTool(
    'glintick_sector_rotation',
    {
      title: 'Sector rotation',
      description: `Where each NSE sector index stands against the Nifty 50: relative strength vs its 50-day average (trend) and its change over 10 sessions (momentum), sorted into leading (both up), weakening (trend up, momentum down), lagging (both down) and improving (trend down, momentum up), with each sector's and the Nifty's 20-session return.
Use for "which sectors are leading?", "is IT gaining on the market?", "where is money rotating?". Index history comes from Investing.com (used with permission). It describes the past few weeks, not a forecast. ${NOT_ADVICE}`,
      inputSchema: z.strictObject({ response_format: FORMAT }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async ({ response_format }) => {
      const hist = async (sym: string): Promise<Candle[]> => (await indexHistory(sym, 1)) ?? daily(sym).catch(() => []);
      const bench = await hist('^NSEI');
      if (!bench.length) throw new Error('Could not load the Nifty 50 history right now. Try again in a moment.');
      const rows: import('../src/rotation.ts').SectorRotation[] = [];
      for (const s of INDIA_SECTORS) {
        const r = sectorRotation(s.symbol, s.label, await hist(s.symbol), bench);
        if (r) rows.push(r);
      }
      rows.sort((a, b) => b.trend + b.momentum - (a.trend + a.momentum));
      const sg = (x: number) => `${x >= 0 ? '+' : ''}${x.toFixed(1)}`;
      return reply(response_format, { benchmark: 'Nifty 50', sectors: rows }, () =>
        [
          `## Sector rotation vs the Nifty 50 (as of ${rows[0]?.asOf ?? '—'})`,
          '\n| sector | quadrant | trend % | momentum % | 20-session return | Nifty 20-session |',
          '|---|---|---|---|---|---|',
          ...rows.map((r) => `| ${r.label} | ${r.quadrant} | ${sg(r.trend)} | ${sg(r.momentum)} | ${sg(r.return20)}% | ${sg(r.benchReturn20)}% |`),
          `\n${rows.map((r) => `- ${rotationSentence(r, 'Nifty 50')}`).join('\n')}`,
          '\nTrend: relative strength vs its 50-day average. Momentum: its change over 10 sessions. Index history from Investing.com, used with permission.',
          `\n_A description of the past few weeks, not a forecast. ${NOT_ADVICE}_`,
        ].join('\n'),
      );
    },
  );

  server.registerTool(
    'glintick_price_history',
    {
      title: 'Price history',
      description: `Daily (or weekly for 5y) OHLCV candles for one symbol, newest last, with period high/low/return.
Use when you need the raw numbers (e.g. "how did INFY trade over the last month"). For indicators and a summary, glintick_stock_report is better.`,
      inputSchema: z.strictObject({
        symbol: SYMBOL,
        range: z.enum(['6mo', '1y', '5y']).default('6mo').describe('6mo and 1y give daily candles, 5y weekly'),
        limit: z.number().int().min(5).max(200).default(30).describe('How many of the most recent candles to return (up to 200)'),
        response_format: FORMAT,
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async ({ symbol, range, limit, response_format }) => {
      const sym = norm(symbol);
      const { candles, currency } = await timeout(fetchCandles(sym, range), 20_000, 'Price history');
      if (!candles.length) throw unknownSymbol(symbol);
      const rows = candles.slice(-limit).map((c) => ({ date: candleDate(c.t), open: c.o, high: c.h, low: c.l, close: c.c, volume: c.v }));
      const all = candles;
      const data = {
        symbol: sym, currency, range, interval: range === '5y' ? '1wk' : '1d',
        periodHigh: Math.max(...all.map((c) => c.h)), periodLow: Math.min(...all.map((c) => c.l)),
        periodReturnPct: Math.round(((all[all.length - 1].c - all[0].c) / all[0].c) * 10000) / 100,
        candles: rows,
      };
      return reply(response_format, data, () =>
        [`## ${sym} · ${range} (${data.interval}) · ${currency}`, `Period: high ${n2(data.periodHigh)}, low ${n2(data.periodLow)}, return ${pctS(data.periodReturnPct)}`, '', '| date | open | high | low | close | volume |', '|---|---|---|---|---|---|', ...rows.map((r) => `| ${r.date} | ${n2(r.open)} | ${n2(r.high)} | ${n2(r.low)} | ${n2(r.close)} | ${big(r.volume)} |`)].join('\n'),
      );
    },
  );

  server.registerTool(
    'glintick_screen',
    {
      title: 'Screen stocks',
      description: `Screen the Nifty 50 (or your own list of up to 60 symbols) on technicals and sort the results.
Per stock: price, day change, RSI(14), relative volume, distance from 52-week high, trend (uptrend/downtrend/mixed) and a 0–100 rules-based score.
Examples: oversold Nifty stocks -> rsi_max=30; volume spikes -> min_rel_volume=2, sort_by="rel_volume"; strongest trends -> trend="uptrend", sort_by="score".
Takes up to ~20 s the first time (it loads a year of prices per stock), then results are cached for 30 minutes. ${NOT_ADVICE}`,
      inputSchema: z.strictObject({
        universe: z.enum(['nifty50', 'custom']).default('nifty50'),
        symbols: z.array(SYMBOL).max(60).optional().describe('Required when universe is "custom"'),
        rsi_min: z.number().min(0).max(100).optional(),
        rsi_max: z.number().min(0).max(100).optional(),
        min_rel_volume: z.number().min(0).optional().describe('e.g. 1.5 = at least 1.5× the average volume'),
        max_from_52w_high_pct: z.number().min(0).max(100).optional().describe('Only stocks within this % of their 52-week high'),
        trend: z.enum(['uptrend', 'downtrend', 'mixed']).optional(),
        sort_by: z.enum(['change_pct', 'rsi14', 'rel_volume', 'from_52w_high', 'score']).default('change_pct'),
        order: z.enum(['desc', 'asc']).default('desc'),
        limit: z.number().int().min(1).max(50).default(15),
        response_format: FORMAT,
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async (a) => {
      const syms = a.universe === 'custom' ? (a.symbols ?? []).map(norm) : NIFTY50;
      if (!syms.length) throw new Error('For universe "custom", pass the symbols to screen in `symbols`.');
      const q = await quotes(syms);
      const rows = (
        await mapLimit(syms.filter((s) => q[s]), 6, async (s) => {
          const snap = q[s];
          const candles = await daily(s).catch(() => [] as Candle[]);
          const closes = candles.map((c) => c.c);
          const s50 = snap.sma50 ?? last(sma(closes, 50));
          const s200 = snap.sma200 ?? last(sma(closes, 200));
          const r = last(rsi(closes));
          const hi = snap.wk52High ?? (candles.length ? Math.max(...candles.map((c) => c.h)) : undefined);
          return {
            symbol: s,
            name: snap.name,
            price: snap.price,
            changePct: Math.round(snap.changePct * 100) / 100,
            rsi14: r != null ? Math.round(r * 10) / 10 : null,
            relVolume: snap.volume && snap.avgVolume ? Math.round((snap.volume / snap.avgVolume) * 100) / 100 : null,
            fromHighPct: hi ? Math.round(((snap.price - hi) / hi) * 10000) / 100 : null,
            trend: (s50 && s200 && snap.price > s50 && s50 > s200 ? 'uptrend' : s50 && s200 && snap.price < s50 && s50 < s200 ? 'downtrend' : 'mixed') as 'uptrend' | 'downtrend' | 'mixed',
            score: closes.length ? pulseScore({ price: snap.price, closes, sma50: s50, sma200: s200, wk52High: hi, wk52Low: snap.wk52Low }).score : null,
          };
        })
      ).filter((r) =>
        (a.rsi_min == null || (r.rsi14 != null && r.rsi14 >= a.rsi_min)) &&
        (a.rsi_max == null || (r.rsi14 != null && r.rsi14 <= a.rsi_max)) &&
        (a.min_rel_volume == null || (r.relVolume != null && r.relVolume >= a.min_rel_volume)) &&
        (a.max_from_52w_high_pct == null || (r.fromHighPct != null && r.fromHighPct >= -a.max_from_52w_high_pct)) &&
        (a.trend == null || r.trend === a.trend),
      );
      const key = { change_pct: 'changePct', rsi14: 'rsi14', rel_volume: 'relVolume', from_52w_high: 'fromHighPct', score: 'score' }[a.sort_by] as 'changePct' | 'rsi14' | 'relVolume' | 'fromHighPct' | 'score';
      rows.sort((x, y) => ((x[key] ?? -Infinity) - (y[key] ?? -Infinity)) * (a.order === 'desc' ? -1 : 1));
      const shown = rows.slice(0, a.limit);
      const data = { universe: a.universe, matched: rows.length, results: shown, disclaimer: NOT_ADVICE };
      return reply(a.response_format, data, () =>
        shown.length
          ? [`${rows.length} match${rows.length === 1 ? '' : 'es'}${rows.length > shown.length ? `, showing ${shown.length}` : ''} (sorted by ${a.sort_by}, ${a.order}):`, '', '| symbol | price | day | RSI | rel vol | from 52w high | trend | score |', '|---|---|---|---|---|---|---|---|', ...shown.map((r) => `| ${r.symbol} | ${n2(r.price)} | ${pctS(r.changePct)} | ${r.rsi14 ?? '—'} | ${r.relVolume ?? '—'} | ${pctS(r.fromHighPct)} | ${r.trend} | ${r.score ?? '—'} |`), '', `_${NOT_ADVICE}_`].join('\n')
          : 'No stocks match those filters. Loosen one (e.g. a higher rsi_max or lower min_rel_volume) and try again.',
      );
    },
  );

  server.registerTool(
    'glintick_news',
    {
      title: 'News',
      description: 'Recent headlines (Google News) for a company, sector or topic, India or US edition. Example: query="Tata Motors", region="IN".',
      inputSchema: z.strictObject({ query: z.string().min(2).max(100), region: z.enum(['IN', 'US']).default('IN'), limit: z.number().int().min(1).max(20).default(8), response_format: FORMAT }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async ({ query, region, limit, response_format }) => {
      const items = await timeout(fetchNews(query, region, limit), 15_000, 'News');
      if (!items.length) throw new Error(`No recent headlines for "${query}". Try the company's common name.`);
      const data = { query, region, headlines: items.map((x) => ({ title: x.title, source: x.source, link: x.link, time: new Date(x.time).toISOString() })) };
      // Links stay in the JSON form: Google News links are long and crowd a readable reply.
      return reply(response_format, data, () => data.headlines.map((h) => `- ${h.title}${h.source ? ` (${h.source})` : ''}, ${h.time.slice(0, 10)}`).join('\n'));
    },
  );

  server.registerTool(
    'glintick_test_rule',
    {
      title: 'Test a trigger rule on past data',
      description: `Replays a trigger rule over about a year of daily prices: how often it fired and what the stock did 1, 5 and 20 trading days later, next to the stock's ordinary returns over the same span.
A rule fires on the day its conditions become true (after being false), at most once per cooldown.
Examples:
- "How did HDFC Bank do after RSI dropped below 30?" -> conditions=[{field:"rsi14", op:"below", value:30}]
- "TCS falling 3% on double volume" -> [{field:"changePct", op:"below", value:-3}, {field:"relVolume", op:"above", value:2}]
Past results don't predict the future; small samples say little. ${NOT_ADVICE}`,
      inputSchema: z.strictObject({
        symbol: SYMBOL,
        conditions: z.array(CONDITION).min(1).max(5),
        logic: z.enum(['AND', 'OR']).default('AND'),
        horizons: z.array(z.number().int().min(1).max(60)).max(4).default([1, 5, 20]).describe('Trading days after the signal to measure'),
        cooldown_days: z.number().int().min(1).max(60).default(5),
        response_format: FORMAT,
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async ({ symbol, conditions, logic, horizons, cooldown_days, response_format }) => {
      const sym = norm(symbol);
      const candles = await daily(sym);
      if (candles.length < 30) throw unknownSymbol(symbol);
      const res = testRule(candles, conditions, { logic, horizons, cooldownDays: cooldown_days });
      const rule = conditions.map((c) => `${c.field} ${c.op} ${c.value}`).join(` ${logic} `);
      const data = { symbol: sym, rule, ...res, hits: res.hits.slice(-15), totalHits: res.hits.length, disclaimer: NOT_ADVICE };
      return reply(response_format, data, () =>
        [
          `## ${sym}: "${rule}" (${res.from} to ${res.to})`,
          `Fired **${res.hits.length}** time${res.hits.length === 1 ? '' : 's'}.`,
          '',
          '| after | signals | avg | median | rose | normal avg | normal rose |',
          '|---|---|---|---|---|---|---|',
          ...Object.keys(res.horizons).map((k) => {
            const h = res.horizons[k];
            const b = res.baseline[k];
            return `| ${k} | ${h.count} | ${pctS(h.avgPct)} | ${pctS(h.medianPct)} | ${h.upPct ?? '—'}% | ${pctS(b.avgPct)} | ${b.upPct ?? '—'}% |`;
          }),
          res.hits.length ? `\nMost recent signals: ${res.hits.slice(-5).map((h) => `${h.date} @ ${n2(h.close)}`).join(', ')}` : '',
          res.unsupported.length ? `\nIgnored (not testable on history): ${res.unsupported.join(', ')}` : '',
          `\n_${res.caveat} ${NOT_ADVICE}_`,
        ].filter(Boolean).join('\n'),
      );
    },
  );

  server.registerTool(
    'glintick_position_size',
    {
      title: 'Position size calculator',
      description: `How many shares to buy (or sell short) so that hitting your stop loses only the % of capital you choose. Also returns the position's value, its share of capital, and the 1R/2R/3R price levels.
Example: capital 500000, risk_pct 1, entry 1280, stop 1240 -> quantity, ₹ at risk, targets.
Pure maths: no market data is fetched. Use glintick_trade_plan to also check the stop against the stock's volatility and calendar.`,
      inputSchema: z.strictObject({
        capital: z.number().positive().describe('Account size in the stock’s currency'),
        risk_pct: z.number().positive().max(100).describe('% of capital you accept losing if the stop is hit, e.g. 1'),
        entry: z.number().positive(),
        stop: z.number().positive(),
        side: z.enum(['long', 'short']).optional().describe('Defaults from where the stop is: below entry = long'),
        lot_size: z.number().int().min(1).optional().describe('For F&O lots; quantity is rounded down to whole lots'),
        response_format: FORMAT,
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ capital, risk_pct, entry, stop, side, lot_size, response_format }) => {
      const p = positionSize({ capital, riskPct: risk_pct, entry, stop, side, lotSize: lot_size });
      return reply(response_format, { ...p, capital, riskPct: risk_pct, entry, stop }, () =>
        [
          `**${p.side === 'long' ? 'Buy' : 'Sell short'} ${p.quantity}** (entry ${n2(entry)}, stop ${n2(stop)}, ${n2(p.riskPerShare)} risk per share)`,
          `At risk if the stop is hit: ${n2(p.riskAmount)} (${risk_pct}% of ${n2(capital, 0)})`,
          `Position value: ${n2(p.positionValue)} (${p.pctOfCapital}% of capital)`,
          `1R ${n2(p.targets.r1)} · 2R ${n2(p.targets.r2)} · 3R ${n2(p.targets.r3)}`,
          p.quantity === 0 ? '\nThe risk budget is smaller than one share’s risk: widen the budget or tighten the stop.' : '',
          'Brokerage, taxes and slippage are not included.',
        ].filter(Boolean).join('\n'),
      );
    },
  );

  server.registerTool(
    'glintick_trade_plan',
    {
      title: 'Plan and check a trade',
      description: `Checks a trade idea against the stock's own data before you place it in your broker app.
Uses the live price as entry if none is given. Returns reference levels from the data (support/resistance, 1.5× and 2× ATR from entry), reward-to-risk, the stop's distance in typical daily ranges, results-date and concentration warnings, and position size when capital and risk_pct are given.
It does not choose levels for you or place orders. ${NOT_ADVICE}`,
      inputSchema: z.strictObject({
        symbol: SYMBOL,
        side: z.enum(['long', 'short']),
        entry: z.number().positive().optional(),
        stop: z.number().positive().optional(),
        target: z.number().positive().optional(),
        capital: z.number().positive().optional(),
        risk_pct: z.number().positive().max(100).optional(),
        response_format: FORMAT,
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async (a) => {
      const sym = norm(a.symbol);
      const [snap, candles, summary, research] = await Promise.all([
        quoteOf(sym),
        daily(sym).catch(() => [] as Candle[]),
        timeout(fetchSummary(sym), 20_000, 'Company data').catch(() => null as Summary | null),
        timeout(fetchInsights(sym), 15_000, 'Technical levels').catch(() => null),
      ]);
      const rep = stockReport({ snapshot: snap, daily: candles, summary, levels: research });
      const entry = a.entry ?? snap.price;
      const dir = a.side === 'long' ? -1 : 1;
      const atr = rep.volatility.atr14;
      const reference = {
        support: rep.levels.support,
        resistance: rep.levels.resistance,
        levelsSource: rep.levels.source,
        atr14: atr,
        stopAt1_5Atr: atr ? Math.round((entry + dir * 1.5 * atr) * 100) / 100 : undefined,
        stopAt2Atr: atr ? Math.round((entry + dir * 2 * atr) * 100) / 100 : undefined,
      };
      const size = a.stop && a.capital && a.risk_pct ? positionSize({ capital: a.capital, riskPct: a.risk_pct, entry, stop: a.stop, side: a.side }) : undefined;
      const check = a.stop
        ? checkPlan({ side: a.side, entry, stop: a.stop, target: a.target, atr, daysToEarnings: rep.events.daysToEarnings, support: rep.levels.support, resistance: rep.levels.resistance, pctOfCapital: size?.pctOfCapital, avgVolume: rep.volume.average, quantity: size?.quantity })
        : undefined;
      const c = rep.currency;
      const data = { symbol: sym, side: a.side, entry, stop: a.stop, target: a.target, price: snap.price, currency: c, reference, check, size, daysToEarnings: rep.events.daysToEarnings, trend: rep.trend.label, rsi14: rep.momentum.rsi14, disclaimer: NOT_ADVICE };
      return reply(a.response_format, data, () =>
        [
          `## ${a.side === 'long' ? 'Long' : 'Short'} ${sym} · entry ${money(entry, c)}${a.entry ? '' : ' (live price)'}`,
          `Trend ${rep.trend.label}, RSI ${rep.momentum.rsi14 ?? '—'}, typical daily range ${money(atr, c)}${rep.events.daysToEarnings != null ? `, results in ${rep.events.daysToEarnings} days` : ''}.`,
          `\n**Reference levels from the data** (${rep.levels.source === 'technical-research' ? 'technical research' : '20-day swings'}): support ${money(reference.support, c)}, resistance ${money(reference.resistance, c)}; 1.5× ATR from entry ${money(reference.stopAt1_5Atr, c)}, 2× ATR ${money(reference.stopAt2Atr, c)}.`,
          !a.stop ? '\nGive a stop (and optionally a target, capital and risk_pct) to get reward-to-risk, checks and position size.' : '',
          check ? `\n**Your plan:** stop ${money(a.stop, c)}${a.target ? `, target ${money(a.target, c)}` : ''}${check.rewardToRisk != null ? `, reward-to-risk ${check.rewardToRisk}` : ''}${check.stopInAtr != null ? `, stop ${check.stopInAtr}× ATR away` : ''}` : '',
          check?.checks.length ? check.checks.map((x) => `- ${x.level === 'warning' ? '⚠️' : 'ℹ️'} ${x.text}`).join('\n') : check ? '- No issues found by the checks.' : '',
          size ? `\n**Size:** ${size.quantity} shares, ${money(size.riskAmount, c)} at risk, position ${money(size.positionValue, c)} (${size.pctOfCapital}% of capital). 2R ${money(size.targets.r2, c)}.` : '',
          `\nPlace real orders in your broker app. _${NOT_ADVICE}_`,
        ].filter(Boolean).join('\n'),
      );
    },
  );

  server.registerTool(
    'glintick_paper_order',
    {
      title: 'Paper trade (practice)',
      description: `Places a PRACTICE order in the local paper account, filled at the current market price. No real money or broker is involved.
The account starts with ₹10,00,000 and $10,000 (Indian stocks use rupees, US stocks dollars). Buys need enough cash; sells need shares held (no short selling). Brokerage and taxes are not modelled.
Use glintick_paper_portfolio to see holdings and P&L.`,
      inputSchema: z.strictObject({ symbol: SYMBOL, side: z.enum(['buy', 'sell']), quantity: z.number().int().positive(), response_format: FORMAT }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async ({ symbol, side, quantity, response_format }) => {
      const q = await quoteOf(symbol);
      const trade = paper.order({ symbol: q.symbol, side, qty: quantity, price: q.price, currency: q.currency });
      const s = paper.summary({ [q.symbol]: q.price });
      const acct = s.accounts.find((x) => x.currency === trade.currency);
      return reply(response_format, { trade, account: acct, paper: true }, () =>
        [
          `**Paper ${side}: ${quantity} ${q.symbol} @ ${money(trade.price, trade.currency)}** (${money(quantity * trade.price, trade.currency)})${trade.realized != null ? `, realised P&L ${money(trade.realized, trade.currency)}` : ''}${delayNote(q)}`,
          acct ? `Cash left: ${money(acct.cash, acct.currency)} · account equity ${money(acct.equity, acct.currency)} (${pctS(acct.returnPct)})` : '',
          'Practice only: no real order was placed.',
        ].filter(Boolean).join('\n'),
      );
    },
  );

  server.registerTool(
    'glintick_paper_portfolio',
    {
      title: 'Paper portfolio',
      description: 'The practice account: cash, holdings marked to live prices, unrealised and realised P&L, return since the start, and the last 10 trades.',
      inputSchema: z.strictObject({ response_format: FORMAT }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async ({ response_format }) => {
      const syms = paper.symbols();
      const q = syms.length ? await quotes(syms) : {};
      const s = paper.summary(Object.fromEntries(syms.map((x) => [x, q[x]?.price])));
      return reply(response_format, { ...s, paper: true }, () =>
        [
          `## Paper account (since ${s.since.slice(0, 10)}, ${s.tradeCount} trades)`,
          ...s.accounts.map((a) => `- **${a.currency}:** equity ${money(a.equity, a.currency)} (${pctS(a.returnPct)} vs ${money(a.start, a.currency)} start) · cash ${money(a.cash, a.currency)} · realised ${money(a.realized, a.currency)}`),
          s.positions.length ? '\n| symbol | qty | avg | price | value | unrealised |\n|---|---|---|---|---|---|' : '\nNo open positions.',
          ...s.positions.map((p) => `| ${p.symbol} | ${p.qty} | ${n2(p.avgPrice)} | ${n2(p.price)} | ${n2(p.value)} | ${n2(p.unrealized)} (${pctS(p.unrealizedPct)}) |`),
          s.recentTrades.length ? `\nRecent: ${s.recentTrades.slice(0, 5).map((t) => `${t.at.slice(0, 10)} ${t.side} ${t.qty} ${t.symbol} @ ${n2(t.price)}`).join('; ')}` : '',
        ].filter(Boolean).join('\n'),
      );
    },
  );

  server.registerTool(
    'glintick_paper_reset',
    {
      title: 'Reset paper account',
      description: 'Erases the practice account (all paper positions and trade history) and starts again with the given cash. Only call this when the user asks to reset.',
      inputSchema: z.strictObject({
        inr_cash: z.number().min(0).default(1_000_000).describe('Starting rupee cash'),
        usd_cash: z.number().min(0).default(10_000).describe('Starting dollar cash'),
      }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ inr_cash, usd_cash }) => {
      paper.reset({ INR: inr_cash, USD: usd_cash });
      return { content: [{ type: 'text' as const, text: `Paper account reset: ${money(inr_cash, 'INR')} and ${money(usd_cash, 'USD')}, no positions.` }] };
    },
  );

  server.registerTool(
    'glintick_model',
    {
      title: 'Learned model (trained on EquityPandit and Investing.com history)',
      description: `Glintick's trained model: a ridge regression on 13 price and volume features, trained on EquityPandit's daily history for the Nifty 50 and Investing.com's Nifty 50 index, that ranks stocks by expected 20-day return relative to the Nifty 50 average.
With a symbol: that stock's reading and the four features that drove it. Without: the whole Nifty 50 ranked (top and bottom).
Every answer carries the model's walk-forward out-of-sample record, which so far shows no reliable edge: present readings as descriptions, not forecasts. ${NOT_ADVICE}`,
      inputSchema: z.strictObject({ symbol: SYMBOL.optional(), limit: z.number().int().min(3).max(25).default(10).describe('How many at each end of the ranking'), response_format: FORMAT }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async ({ symbol, limit, response_format }) => {
      const record = modelRecordSentence(MODEL_RECORD);
      const credit = `Trained ${TRAINED.trainedAt} on ${TRAINED.period.rows} stock-days (${TRAINED.period.from} to ${TRAINED.period.to}); stock history from EquityPandit, Nifty 50 from Investing.com.`;
      const index = (await indexHistory('^NSEI', 2)) ?? (await timeout(fetchCandles('^NSEI', '2y'), 20_000, 'Fetching the Nifty 50')).candles;
      if (symbol) {
        const sym = norm(symbol);
        const { candles } = await timeout(fetchCandles(sym, '2y'), 20_000, `Fetching ${sym}`);
        if (!candles.length) throw unknownSymbol(sym);
        const r = modelReading(candles, index);
        if (!r) throw new Error(`${sym} needs about a year of daily history for the model.`);
        return reply(response_format, { symbol: sym, ...r, record: MODEL_RECORD, recordSentence: record }, () =>
          [
            `## Learned model: ${sym}`,
            `\nThe model ${tiltWords(r.tilt)}: ${pctS(r.excessPct)} vs the Nifty 50 average over ${r.horizon} days, as it sees it.`,
            '\n| feature | vs Nifty 50 | adds |',
            '|---|---|---|',
            ...r.drivers.slice(0, 4).map((d) => `| ${d.label} | ${d.z >= 0 ? '+' : ''}${d.z.toFixed(1)} sd | ${pctS(d.contribution)} |`),
            `\n${record}`,
            `\n${credit} ${NOT_ADVICE}`,
          ].join('\n'),
        );
      }
      const series = Object.fromEntries(
        await Promise.all(NIFTY50.map(async (s) => [s, await timeout(fetchCandles(s, '2y'), 20_000, `Fetching ${s}`).then((x) => x.candles).catch(() => [] as Candle[])] as const)),
      );
      const ranked = rankByModel(series, index);
      if (!ranked.length) throw new Error('Could not load enough Nifty 50 history to rank.');
      const row = (x: (typeof ranked)[number]) => `| ${x.rank} | ${x.symbol} | ${pctS(x.excessPct)} | ${x.topDriver} |`;
      return reply(response_format, { ranked, record: MODEL_RECORD, recordSentence: record }, () =>
        [
          `## Learned model: Nifty 50 ranked (${ranked.length} stocks)`,
          '\n| # | symbol | model vs average, 20 days | main driver |',
          '|---|---|---|---|',
          ...ranked.slice(0, limit).map(row),
          ranked.length > 2 * limit ? '| … | | | |' : '',
          ...ranked.slice(Math.max(limit, ranked.length - limit)).map(row),
          `\n${record}`,
          `\n${credit} ${NOT_ADVICE}`,
        ].filter(Boolean).join('\n'),
      );
    },
  );

  server.registerTool(
    'glintick_seasonality',
    {
      title: 'Seasonality by calendar month',
      description: `How each calendar month has gone for a stock or index: average and median return, share of years up, best and worst, and a t-statistic, measured last close to last close. Indian indices use Investing.com's ten years; others use Yahoo's full monthly history.
Use for "is December usually good for TCS?", "how has the Nifty done in each month?". With about ten years per month most patterns are chance, and the answer says so. ${NOT_ADVICE}`,
      inputSchema: z.strictObject({ symbol: SYMBOL, response_format: FORMAT }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async ({ symbol, response_format }) => {
      const sym = norm(symbol);
      const inv = await indexHistory(sym, 10);
      const candles = inv && inv.length > 500 ? inv : (await timeout(fetchCandles(sym, 'max'), 20_000, `Fetching ${sym}`)).candles;
      if (!candles.length) throw unknownSymbol(sym);
      const r = seasonality(candles);
      const source = inv && inv.length > 500 ? 'Investing.com' : 'Yahoo';
      const p = (x: number) => (Number.isFinite(x) ? pctS(x) : '—');
      return reply(response_format, { symbol: sym, source, ...r, history: undefined }, () =>
        [
          `## Seasonality: ${sym} (${r.from ?? '?'} to ${r.to ?? '?'}, ${source})`,
          `\n${r.sentence}`,
          '\n| month | years | average | median | up | best | worst | t |',
          '|---|---|---|---|---|---|---|---|',
          ...r.months.map((m) => `| ${m.label} | ${m.years} | ${p(m.mean)} | ${p(m.median)} | ${Number.isFinite(m.upShare) ? Math.round(m.upShare * 100) + '%' : '—'} | ${p(m.best)} | ${p(m.worst)} | ${Number.isFinite(m.t) ? m.t.toFixed(1) : '—'} |`),
          `\nWith 12 months tested, one or two will show |t| above 2 by chance alone. ${NOT_ADVICE}`,
        ].join('\n'),
      );
    },
  );

  server.registerTool(
    'glintick_drawdowns',
    {
      title: 'Drawdowns and recovery times',
      description: `How far a stock or index is below its peak now, and its deepest falls over a period: peak, trough and recovery dates, the depth, and how many trading days each took to fall and to win back.
Use for "how bad did HDFCBANK's worst fall get?", "how long did the Nifty take to recover?", or to put a current fall in context. ${NOT_ADVICE}`,
      inputSchema: z.strictObject({
        symbol: SYMBOL,
        years: z.number().int().min(1).max(10).default(5).describe('How many years of daily history to read'),
        response_format: FORMAT,
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async ({ symbol, years, response_format }) => {
      const sym = norm(symbol);
      let candles = await indexHistory(sym, years);
      if (!candles) {
        // Yahoo's 5y range is weekly; read 2y daily for shorter asks and say which was used.
        const { candles: c } = await timeout(fetchCandles(sym, years <= 2 ? '2y' : '5y'), 20_000, `Fetching ${sym}`);
        candles = c;
      }
      const d = drawdowns(candles);
      if (!d) throw unknownSymbol(sym);
      const weekly = !INVESTING_IDS[sym] && years > 2;
      return reply(response_format, { symbol: sym, weekly, current: d.current, worst: d.worst, sentence: d.sentence }, () =>
        [
          `## Drawdowns: ${sym} (${years} years${weekly ? ', weekly bars: day counts are weeks' : ''})`,
          `\n${d.sentence}`,
          d.worst.length ? '\n| peak | trough | recovered | fall | down | back |\n|---|---|---|---|---|---|' : '',
          ...d.worst.map((e) => `| ${e.peakDate} | ${e.troughDate} | ${e.recoveryDate ?? 'not yet'} | ${e.depthPct.toFixed(1)}% | ${e.fallDays} | ${e.recoverDays ?? '—'} |`),
          `\nCloses only; dividends not added back. ${NOT_ADVICE}`,
        ].filter(Boolean).join('\n'),
      );
    },
  );

  server.registerTool(
    'glintick_price_behaviour',
    {
      title: 'Price behaviour: streaks, opening gaps, weekdays',
      description: `How a stock or index has behaved session by session over two years: the current run of higher or lower closes and what followed past runs that long, how often it opened 1% or more away from the last close and how often the gap filled the same day, and the average move on each weekday.
Use for "has INFY fallen five days in a row before?", "does RELIANCE usually fill its gaps?", "are Mondays weak for the Nifty?". Each part says when the sample is too small or the pattern within chance. ${NOT_ADVICE}`,
      inputSchema: z.strictObject({ symbol: SYMBOL, response_format: FORMAT }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async ({ symbol, response_format }) => {
      const sym = norm(symbol);
      const candles = (await indexHistory(sym, 2)) ?? (await timeout(fetchCandles(sym, '2y'), 20_000, `Fetching ${sym}`)).candles;
      if (!candles.length) throw unknownSymbol(sym);
      const st = streaks(candles), gp = gapStats(candles), wd = weekdayReturns(candles);
      if (!st && !gp && !wd) throw new Error(`${sym} has too little daily history.`);
      return reply(response_format, { symbol: sym, streaks: st, gaps: gp, weekdays: wd }, () =>
        [
          `## Price behaviour: ${sym} (2 years)`,
          st ? `\n**Streaks.** ${st.sentence}` : '',
          gp ? `\n**Opening gaps.** ${gp.sentence}` : '',
          wd ? `\n**Day of the week.** ${wd.sentence}\n\n| day | sessions | average | up | t |\n|---|---|---|---|---|\n${wd.rows.map((r) => `| ${r.day} | ${r.sessions} | ${pctS(r.avgPct)} | ${Math.round(r.upShare * 100)}% | ${Number.isFinite(r.t) ? r.t.toFixed(1) : '—'} |`).join('\n')}` : '',
          `\n${NOT_ADVICE}`,
        ].filter(Boolean).join('\n'),
      );
    },
  );

  server.registerTool(
    'glintick_vix_regime',
    {
      title: 'India VIX and what followed',
      description: `What the Nifty 50 did in the 20 sessions after each level of India VIX: every day's VIX is ranked against the year before it (no lookahead) and split into fifths, and the next 20 sessions' average return, share up and realised swing are reported per fifth, with where VIX stands now. Uses Investing.com's ten years of both series.
Use for "is the market fearful right now and what has that meant?", "does high VIX mean a bounce?". ${NOT_ADVICE}`,
      inputSchema: z.strictObject({ horizon: z.number().int().min(5).max(60).default(20).describe('Sessions after each day to measure'), response_format: FORMAT }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async ({ horizon, response_format }) => {
      const ix = (await indexHistory('^NSEI', 10)) ?? (await timeout(fetchCandles('^NSEI', '2y'), 20_000, 'Fetching the Nifty 50')).candles;
      const vx = (await indexHistory('^INDIAVIX', 10)) ?? (await timeout(fetchCandles('^INDIAVIX', '2y'), 20_000, 'Fetching India VIX')).candles;
      const r = vixRegime(ix, vx, horizon);
      if (!r) throw new Error('Not enough India VIX history.');
      return reply(response_format, r as unknown as Record<string, unknown>, () =>
        [
          `## India VIX and the next ${horizon} sessions (${r.from} to ${r.to})`,
          `\n${r.sentence}`,
          `\n| VIX vs past year | days | next ${horizon} sessions | up | swing / yr | t |`,
          '|---|---|---|---|---|---|',
          ...r.buckets.map((b, i) => `| ${b.label}${r.current?.bucket === i ? ' (now)' : ''} | ${b.days} | ${pctS(b.avgFwdPct)} | ${Math.round(b.upShare * 100)}% | ${b.fwdVolPct.toFixed(0)}% | ${Number.isFinite(b.t) ? b.t.toFixed(1) : '—'} |`),
          `\nt-statistics use every ${horizon}th day so overlapping windows are not counted twice. ${NOT_ADVICE}`,
        ].join('\n'),
      );
    },
  );

  server.registerTool(
    'glintick_return_distribution',
    {
      title: 'Daily return distribution and fat tails',
      description: `How a stock's or index's daily moves are spread over two years: the typical move, skew, excess kurtosis ("fat tails"), how often it moved beyond 2 and 3 standard deviations against what a bell curve predicts, and its five worst and best days.
Use for "how often does SBIN have a really big day?", "is a 4% move unusual for TCS?". ${NOT_ADVICE}`,
      inputSchema: z.strictObject({ symbol: SYMBOL, response_format: FORMAT }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async ({ symbol, response_format }) => {
      const sym = norm(symbol);
      const candles = (await indexHistory(sym, 2)) ?? (await timeout(fetchCandles(sym, '2y'), 20_000, `Fetching ${sym}`)).candles;
      const d = returnDistribution(candles);
      if (!d) throw candles.length ? new Error(`${sym} has too little daily history.`) : unknownSymbol(sym);
      const p = (x: number) => `${(x * 100).toFixed(2)}%`;
      return reply(response_format, { symbol: sym, ...d, bins: undefined }, () =>
        [
          `## Daily moves: ${sym} (${d.days} sessions)`,
          `\n${d.sentence}`,
          '\n| | real | bell curve |',
          '|---|---|---|',
          `| days beyond 2σ | ${p(d.beyond2sd.share)} | ${p(d.beyond2sd.normal)} |`,
          `| days beyond 3σ | ${p(d.beyond3sd.share)} | ${p(d.beyond3sd.normal)} |`,
          `\nTypical move ±${d.sdPct.toFixed(2)}% · skew ${d.skew.toFixed(2)} · excess kurtosis ${d.kurtosis.toFixed(1)} (0 for a bell curve).`,
          `Worst: ${d.worst.map((w) => `${w.date} ${w.pct.toFixed(1)}%`).join(', ')}.`,
          `Best: ${d.best.map((w) => `${w.date} +${w.pct.toFixed(1)}%`).join(', ')}.`,
          `\n${NOT_ADVICE}`,
        ].join('\n'),
      );
    },
  );

  server.registerTool(
    'glintick_off_highs',
    {
      title: 'Distance from 1-year highs',
      description: `How far each stock sits below its highest close of the past year (and above its lowest), furthest below first, with how many are near their highs and how many are 20% or more below. Defaults to the Nifty 50; pass symbols for your own list.
Use for "which Nifty stocks have fallen most from their highs?", "how broad is the damage?". A map of past falls, not a list of bargains. ${NOT_ADVICE}`,
      inputSchema: z.strictObject({ symbols: z.array(SYMBOL).min(1).max(60).optional(), limit: z.number().int().min(3).max(60).default(15), response_format: FORMAT }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async ({ symbols, limit, response_format }) => {
      const list = symbols?.length ? [...new Set(symbols.map(norm))] : [...NIFTY50];
      const series = Object.fromEntries(await Promise.all(list.map(async (sym) => [sym, await daily(sym).catch(() => [] as Candle[])] as const)));
      const o = offHighs(series, (s) => s.replace(/\.(NS|BO)$/, ''));
      if (!o) throw new Error('None of those symbols had a year of daily history.');
      return reply(response_format, { ...o, rows: o.rows.slice(0, limit) } as unknown as Record<string, unknown>, () =>
        [
          `## Off their highs (${o.rows.length} stocks, 1 year)`,
          `\n${o.sentence}`,
          '\n| symbol | below 1-year high | high on | days since | above 1-year low |',
          '|---|---|---|---|---|',
          ...o.rows.slice(0, limit).map((r) => `| ${r.symbol} | ${r.fromHighPct.toFixed(1)}% | ${r.highDate} | ${r.daysSinceHigh} | +${r.fromLowPct.toFixed(1)}% |`),
          `\nCloses only. ${NOT_ADVICE}`,
        ].join('\n'),
      );
    },
  );

  return server;
}

serveStdio(createServer);
console.error(`glintick-mcp-server running on stdio${SERVER_URL ? ` (quotes via ${SERVER_URL})` : ''}`);
