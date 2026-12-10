// Live smoke test of every data source the app uses.
// Run: node --experimental-strip-types scripts/smoke.ts
// Node's fetch has no cookie jar (React Native's does), so add a minimal one for the Yahoo crumb flow.
const jar = new Map<string, string>();
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: any, init: any = {}) => {
  const headers = new Headers(init.headers ?? {});
  if (jar.size) headers.set('Cookie', [...jar].map(([k, v]) => `${k}=${v}`).join('; '));
  const res = await realFetch(input, { ...init, headers, redirect: 'follow' });
  for (const c of res.headers.getSetCookie?.() ?? []) {
    const [kv] = c.split(';');
    const i = kv.indexOf('=');
    jar.set(kv.slice(0, i).trim(), kv.slice(i + 1).trim());
  }
  return res;
}) as typeof fetch;

const api = await import('../src/api.ts');
const ind = await import('../src/indicators.ts');
const mk = await import('../src/market.ts');

const t0 = Date.now();
const ok = (name: string, cond: boolean, detail: unknown) => console.log(`${cond ? 'PASS' : 'FAIL'}  ${name.padEnd(22)} ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`);

const q = await api.fetchQuote('RELIANCE.NS');
ok('chart quote', q.last > 0 && q.series.length > 0, { last: q.last, chgPct: +q.changePct.toFixed(2), wk52: [q.wk52Low, q.wk52High], pts: q.series.length });

const snaps = await api.fetchSnapshots([...mk.NIFTY50, '^GSPC', 'USDINR=X', 'GC=F', 'BTC-USD', '^TNX']);
const n50 = mk.NIFTY50.filter((s) => snaps[s]);
ok('batch snapshots', n50.length >= 48, `${n50.length}/50 Nifty, mcap RELIANCE=${api.compact(snaps['RELIANCE.NS']?.marketCap, 'INR')}, PE=${snaps['RELIANCE.NS']?.pe?.toFixed(1)}`);
ok('macro', !!snaps['USDINR=X'] && !!snaps['GC=F'] && !!snaps['BTC-USD'], ['USDINR=X', 'GC=F', 'BTC-USD', '^TNX'].map((s) => `${s} ${snaps[s]?.price}`).join(' | '));

const c = await api.fetchCandles('INFY.NS', '1y');
const closes = c.candles.map((x) => x.c);
ok('daily candles', c.candles.length > 200, { n: c.candles.length, rsi: ind.last(ind.rsi(closes))?.toFixed(1), sma50: ind.last(ind.sma(closes, 50))?.toFixed(1), vol: ind.volatility(closes)?.toFixed(1) });
const intr = await api.fetchCandles('AAPL', '1d');
ok('intraday candles', intr.candles.length > 0, { n: intr.candles.length, prev: intr.prevClose });

const sm = await api.fetchSummary('RELIANCE.NS');
ok('fundamentals', sm.stats.marketCap! > 0 && sm.annual.length > 0, { sector: sm.profile?.sector, roe: api.ratioPct(sm.stats.roe), years: sm.annual.map((a) => a.year), target: sm.targets?.mean, rec: sm.targets?.key, trend: sm.trend[0], eps: sm.earnings.length });

const score = ind.pulseScore({ price: snaps['INFY.NS'].price, closes, sma50: snaps['INFY.NS'].sma50, sma200: snaps['INFY.NS'].sma200, wk52High: snaps['INFY.NS'].wk52High, wk52Low: snaps['INFY.NS'].wk52Low });
ok('pulse score', score.score >= 0 && score.score <= 100, `${score.score} from ${score.signals.length} signals`);

const ins = await api.fetchInsights('AAPL');
ok('technical outlook', ins.outlooks.length > 0, { outlooks: ins.outlooks.map((o) => `${o.term}:${o.direction}`), support: ins.support, resistance: ins.resistance });

const oc = await api.fetchOptions('AAPL');
ok('options chain', !!oc && oc.calls.length > 0, oc && { expiries: oc.expiries.length, calls: oc.calls.length, puts: oc.puts.length, spot: oc.spot });

const g = await api.fetchScreener('day_gainers', 5);
ok('US gainers', g.length > 0, g.map((x) => `${x.symbol} ${x.changePct.toFixed(1)}%`).join(', '));

ok('related', (await api.fetchRelated('TCS.NS')).length > 0, (await api.fetchRelated('TCS.NS')).join(','));
ok('trending IN', (await api.fetchTrending('IN')).length > 0, (await api.fetchTrending('IN')).join(','));

const news = await api.fetchNews('Reliance Industries stock', 'IN', 3);
ok('news', news.length > 0, news.map((n) => `[${n.source}] ${n.title.slice(0, 60)}`).join(' | '));

const hits = await api.searchSymbols('tata motors');
ok('search', hits.length > 0, hits.slice(0, 3).map((h) => h.symbol).join(','));

console.log(`done in ${((Date.now() - t0) / 1000).toFixed(1)}s, session: ${['indiaSession', mk.indiaSession()].join('=')}`);
