import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildConfluence } from '../src/confluence/build.ts';
import { CONFLUENCE_DISCLAIMER } from '../src/confluence/types.ts';
import type { ConfluenceIO, Headline, SentimentResult } from '../src/confluence/types.ts';
import { NIFTY50 } from '../src/market.ts';
import type { Candle, Snapshot } from '../src/api.ts';

const DAY_S = 86_400;
const NOW = Date.UTC(2026, 11, 11, 10, 0, 0);
const T0_S = Math.floor(NOW / 1000) - 300 * DAY_S;

/** A year of daily candles (epoch seconds, like Yahoo): a steady drift with a deterministic wiggle. */
function candles(start: number, drift: number, n = 260): Candle[] {
  const out: Candle[] = [];
  let c = start;
  for (let i = 0; i < n; i++) {
    c = c * (1 + drift + 0.012 * Math.sin(i * 1.7) + 0.006 * Math.cos(i * 0.9));
    out.push({ t: T0_S + i * DAY_S, o: c * 0.998, h: c * 1.01, l: c * 0.99, c, v: 100_000 + (i % 7) * 5_000 });
  }
  return out;
}

const snap = (symbol: string, price: number, changePct: number, o: Partial<Snapshot> = {}): Snapshot => ({
  symbol, name: symbol, exchange: '', currency: 'INR', type: 'EQUITY', price, change: (price * changePct) / 100, changePct, marketState: 'REGULAR', time: NOW, ...o,
});

const STOCK_DAILY = candles(3000, 0.0012);
const INDEX_DAILY = candles(22000, 0.0006);
const VIX_DAILY = candles(14, 0);

/** Every quote a full read could ask for. */
function universe(): Record<string, Snapshot> {
  const q: Record<string, Snapshot> = {
    'TCS.NS': snap('TCS.NS', STOCK_DAILY.at(-1)!.c, 1.2, { name: 'Tata Consultancy Services Limited', avgVolume: 120_000, volume: 150_000 }),
    'AAPL': snap('AAPL', 230, -0.4, { name: 'Apple Inc.', currency: 'USD' }),
    '^NSEI': snap('^NSEI', INDEX_DAILY.at(-1)!.c, 0.5, { name: 'NIFTY 50' }),
    '^GSPC': snap('^GSPC', 6100, 0.3, { name: 'S&P 500', currency: 'USD' }),
    '^INDIAVIX': snap('^INDIAVIX', 13, -2),
    '^VIX': snap('^VIX', 15, -1, { currency: 'USD' }),
    '^CNXIT': snap('^CNXIT', 41000, 1.1, { sma50: 40000 }),
    '^CNXFIN': snap('^CNXFIN', 24000, 0.2),
    '^N225': snap('^N225', 39000, 0.8),
    '^HSI': snap('^HSI', 19000, 0.4),
    'USDINR=X': snap('USDINR=X', 85, -0.1),
    'CL=F': snap('CL=F', 72, -0.5, { currency: 'USD' }),
    '^TNX': snap('^TNX', 4.2, -0.5, { change: -0.03 }),
    'DX-Y.NYB': snap('DX-Y.NYB', 104, -0.2),
  };
  NIFTY50.forEach((s, i) => {
    if (!q[s]) q[s] = snap(s, 1000, i % 3 === 0 ? -0.6 : 0.7);
  });
  return q;
}

const HEADLINES: Headline[] = [
  { title: 'Tata Consultancy Services holds annual general meeting', source: 'Wire', link: 'https://example.com/1', time: NOW - 3_600_000 },
  { title: 'TCS announces board meeting date', source: 'Wire', link: 'https://example.com/2', time: NOW - 7_200_000 },
];

type Calls = { quotes: string[][]; daily: string[]; news: [string, string][]; sector: string[] };

function fakeIO(over: Partial<ConfluenceIO> = {}): { io: ConfluenceIO; calls: Calls } {
  const calls: Calls = { quotes: [], daily: [], news: [], sector: [] };
  const all = universe();
  const series: Record<string, Candle[]> = { 'TCS.NS': STOCK_DAILY, 'AAPL': STOCK_DAILY, '^NSEI': INDEX_DAILY, '^GSPC': INDEX_DAILY, '^INDIAVIX': VIX_DAILY, '^VIX': VIX_DAILY };
  const io: ConfluenceIO = {
    quotes: async (symbols) => {
      calls.quotes.push(symbols);
      return Object.fromEntries(symbols.filter((s) => all[s]).map((s) => [s, all[s]]));
    },
    daily: async (symbol) => {
      calls.daily.push(symbol);
      const c = series[symbol];
      if (!c) throw new Error(`no history for ${symbol}`);
      return c;
    },
    news: async (query, region) => {
      calls.news.push([query, region]);
      return HEADLINES;
    },
    sector: async (symbol) => {
      calls.sector.push(symbol);
      return symbol === 'TCS.NS' ? 'Technology' : undefined;
    },
    ...over,
  };
  return { io, calls };
}

const KEYS = ['trend', 'news', 'regime', 'breadth', 'global'];

test('confluence: an Indian listing reads against the Nifty 50, with Nifty breadth, India VIX and its sector index', async () => {
  const { io, calls } = fakeIO();
  const r = await buildConfluence('  tcs.ns ', io, { now: NOW });
  assert.equal(r.symbol, 'TCS.NS');
  assert.equal(r.name, 'Tata Consultancy Services Limited');
  assert.deepEqual(r.streams.map((s) => s.key), KEYS);
  assert.ok(calls.daily.includes('^NSEI') && calls.daily.includes('^INDIAVIX') && !calls.daily.includes('^GSPC'));
  assert.equal(calls.quotes.length, 1, 'one batched quotes call');
  const asked = calls.quotes[0];
  for (const s of NIFTY50) assert.ok(asked.includes(s), `breadth needs ${s}`);
  assert.ok(!asked.some((s) => s.endsWith('.NS.NS')), 'NIFTY50 already carries the .NS suffix');
  for (const s of ['^NSEI', '^INDIAVIX', '^CNXIT', '^GSPC', '^N225', '^HSI', 'USDINR=X', 'CL=F', '^TNX', 'DX-Y.NYB']) assert.ok(asked.includes(s), `quotes should include ${s}`);
  assert.deepEqual(calls.sector, ['TCS.NS']);
  assert.deepEqual(calls.news, [['Tata Consultancy Services stock', 'IN']]);
  for (const s of r.streams) assert.equal(s.available, true, `${s.key} should be readable with full data`);
  assert.ok(r.summary.of >= 1 && r.summary.of <= 5);
  assert.ok(r.summary.score >= 0 && r.summary.score <= 100);
  assert.ok(r.regime, 'regime is returned');
  assert.equal(r.asOf, new Date(NOW).toISOString());
  assert.equal(r.disclaimer, CONFLUENCE_DISCLAIMER);
});

test('confluence: a US stock reads against the S&P 500 and VIX, without Nifty breadth or sector lookup', async () => {
  const { io, calls } = fakeIO();
  const r = await buildConfluence('AAPL', io, { now: NOW });
  assert.equal(r.currency, 'USD');
  assert.deepEqual(r.streams.map((s) => s.key), KEYS);
  assert.ok(calls.daily.includes('^GSPC') && calls.daily.includes('^VIX') && !calls.daily.includes('^NSEI'));
  const asked = calls.quotes[0];
  assert.ok(asked.includes('^GSPC') && asked.includes('^VIX'));
  assert.ok(!asked.some((s) => NIFTY50.includes(s)), 'no Nifty 50 members for a US stock');
  assert.deepEqual(calls.sector, []);
  assert.deepEqual(calls.news, [['Apple stock', 'US']]);
});

test('confluence: an unknown symbol fails with a helpful message', async () => {
  const { io } = fakeIO();
  await assert.rejects(buildConfluence('nope.ns', io, { now: NOW }), (e: Error) => /No market data for "NOPE\.NS"/.test(e.message) && /\.NS/.test(e.message) && /\.BO/.test(e.message));
});

test('confluence: failing news and index history still give five streams, with only those unavailable', async () => {
  const { io } = fakeIO({
    news: async () => {
      throw new Error('news down');
    },
    daily: async (symbol) => {
      if (symbol === '^NSEI') throw new Error('index down');
      if (symbol === '^INDIAVIX') return VIX_DAILY;
      return STOCK_DAILY;
    },
  });
  const r = await buildConfluence('TCS.NS', io, { now: NOW });
  assert.equal(r.streams.length, 5);
  assert.deepEqual(r.streams.map((s) => s.key), KEYS);
  const by = Object.fromEntries(r.streams.map((s) => [s.key, s]));
  assert.equal(by.news.available, false);
  assert.equal(by.regime.available, false);
  assert.equal(by.trend.available, true);
  assert.equal(by.global.available, true);
  for (const s of r.streams.filter((x) => !x.available)) assert.equal(s.direction, 'neutral');
  assert.equal(r.regime, undefined);
  assert.equal(r.backtest, undefined, 'no backtest without index history');
  assert.ok(r.summary.of <= 3, 'unavailable streams are not counted');
});

test('confluence: an LLM sentiment result is used when the IO supplies one', async () => {
  const seen: { company?: string; count?: number } = {};
  const llm: SentimentResult = {
    score: 0.9,
    direction: 'bullish',
    count: 2,
    method: 'llm',
    headlines: HEADLINES.map((h) => ({ ...h, score: 0.9, matched: ['llm'] })),
  };
  const { io } = fakeIO({
    llmSentiment: async (headlines, company) => {
      seen.company = company;
      seen.count = headlines.length;
      return llm;
    },
  });
  const r = await buildConfluence('TCS.NS', io, { now: NOW });
  assert.equal(seen.company, 'Tata Consultancy Services');
  assert.equal(seen.count, 2);
  const news = r.streams.find((s) => s.key === 'news')!;
  assert.equal(news.available, true);
  assert.equal(news.direction, 'bullish');
  assert.ok(news.score > 0);
});

test('confluence: simulate:false omits the range; the default includes it', async () => {
  const { io } = fakeIO();
  const off = await buildConfluence('TCS.NS', io, { now: NOW, simulate: false, backtest: false });
  assert.equal(off.range, undefined);
  assert.equal(off.backtest, undefined);
  const on = await buildConfluence('TCS.NS', io, { now: NOW });
  assert.ok(on.range, 'a year of candles is enough to simulate');
  assert.equal(on.range!.days, 30);
});

test('confluence: banks read NIFTY FIN SERVICE from its daily history, not Yahoo\'s mislabelled ^CNXFIN quote', async () => {
  // Rising 0.5% a day; the last bar is +1% over the one before.
  const fin = candles(20000, 0.005, 120);
  fin[fin.length - 1] = { ...fin[fin.length - 1], c: fin[fin.length - 2].c * 1.01 };
  const { io } = fakeIO({
    sector: async () => 'Financial Services',
    daily: async (symbol) => (symbol === '^CNXFIN' ? fin : symbol === '^NSEI' ? INDEX_DAILY : symbol === '^INDIAVIX' ? VIX_DAILY : STOCK_DAILY),
  });
  const r = await buildConfluence('TCS.NS', io, { now: NOW });
  const breadth = r.streams.find((s) => s.key === 'breadth')!;
  const sectorLine = breadth.evidence?.find((e) => e.text.startsWith('NIFTY FIN SERVICE'));
  assert.ok(sectorLine, 'sector evidence is present');
  assert.equal(sectorLine.text, 'NIFTY FIN SERVICE +1.0% at the last close');
  assert.match(breadth.reason, /above its 50-day average/);
});

test('confluence: timeframe alignment uses the longer history when offered', async () => {
  const { io } = fakeIO({ history: async () => candles(1000, 0.0012, 600) });
  const r = await buildConfluence('TCS.NS', io, { now: NOW, backtest: false });
  assert.ok(r.timeframes);
  assert.deepEqual(r.timeframes.readings.map((x) => x.timeframe), ['daily', 'weekly', 'monthly']);
  const short = await buildConfluence('TCS.NS', fakeIO().io, { now: NOW, backtest: false });
  assert.ok(short.timeframes && short.timeframes.readings.length < 3, 'a year of history cannot read the monthly chart');
});

test('confluence: the simulated range comes with its calibration on past dates', async () => {
  const { io } = fakeIO({ history: async () => candles(1000, 0.0012, 600) });
  const r = await buildConfluence('TCS.NS', io, { now: NOW, backtest: false });
  assert.ok(r.range && r.calibration);
  assert.ok(r.calibration.tests >= 50);
  assert.ok(r.calibration.inside90 >= 0 && r.calibration.inside90 <= 100);
  const off = await buildConfluence('TCS.NS', io, { now: NOW, backtest: false, simulate: false });
  assert.equal(off.calibration, undefined, 'no range, no calibration');
});

test('scan: ranks stocks by score, fetches shared data once, skips news, reports failures', async () => {
  const { scanConfluence, sharedIO } = await import('../src/confluence/scan.ts');
  const { io, calls } = fakeIO();
  const res = await scanConfluence(['TCS.NS', 'AAPL', 'NOPE.NS'], io, { now: NOW });
  assert.deepEqual(res.failed, ['NOPE.NS']);
  assert.equal(res.rows.length, 2);
  assert.ok(res.rows[0].score >= res.rows[1].score);
  assert.equal(calls.news.length, 0, 'news is not searched in a scan');
  assert.match(res.note, /news is not included/);
  for (const row of res.rows) assert.ok(row.grade && row.of >= 1);

  // The same daily history is requested once however many stocks need it.
  const counts: Record<string, number> = {};
  const shared = sharedIO({ ...io, daily: async (s) => ((counts[s] = (counts[s] ?? 0) + 1), io.daily(s)) });
  await Promise.all([shared.daily('^NSEI'), shared.daily('^NSEI'), shared.daily('^NSEI')]);
  assert.equal(counts['^NSEI'], 1);
});
