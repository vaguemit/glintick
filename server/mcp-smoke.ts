// Self-check for the Glintick MCP server: starts it over stdio as Claude would, lists the tools,
// calls each with realistic arguments against live data, and exits non-zero on any failure.
// Run: npm run mcp:smoke   (needs internet; uses a throwaway paper account)
import { strict as assert } from 'node:assert';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport, getDefaultEnvironment } from '@modelcontextprotocol/client/stdio';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const paperFile = path.join(os.tmpdir(), `glintick-smoke-${Date.now()}.json`);
const client = new Client({ name: 'glintick-smoke', version: '1.0.0' });
await client.connect(
  new StdioClientTransport({
    command: process.execPath,
    args: ['--import', pathToFileURL(path.join(root, 'tests/register.mjs')).href, '--experimental-strip-types', '--no-warnings', path.join(root, 'server/mcp.ts')],
    env: { ...getDefaultEnvironment(), GLINTICK_PAPER_FILE: paperFile },
  }),
);

const text = (r: { content?: unknown }) => ((r.content as { type: string; text?: string }[]) ?? []).map((c) => c.text ?? '').join('\n');
async function call(name: string, args: Record<string, unknown>, show = 600) {
  const t0 = Date.now();
  const r = await client.callTool({ name, arguments: args });
  console.log(`\n=== ${name} (${Date.now() - t0} ms)${r.isError ? ' ERROR' : ''}\n${text(r).slice(0, show)}${text(r).length > show ? '\n…' : ''}`);
  return r;
}

const { tools } = await client.listTools();
console.log('tools:', tools.map((t) => t.name).join(', '));
assert.equal(tools.length, 28);
for (const t of tools) assert.ok(t.description && t.annotations, `${t.name} needs a description and annotations`);

let r = await call('glintick_search_symbols', { query: 'HDFC Bank', limit: 3 });
assert.ok(!r.isError && /HDFCBANK/.test(text(r)));

r = await call('glintick_get_quotes', { symbols: ['RELIANCE.NS', 'AAPL', '^NSEI', 'NOTAREAL.NS'] });
assert.ok(!r.isError && /RELIANCE\.NS/.test(text(r)) && /Not found: NOTAREAL\.NS/.test(text(r)));

r = await call('glintick_market_overview', { market: 'india' }, 900);
assert.ok(!r.isError && /breadth/.test(text(r)));

r = await call('glintick_stock_report', { symbol: 'TCS.NS' }, 2500);
assert.ok(!r.isError && /Trend:/.test(text(r)) && /Signal score/.test(text(r)));

r = await call('glintick_stock_report', { symbol: 'AAPL', include_news: false, response_format: 'json' }, 300);
assert.ok(!r.isError && (r.structuredContent as { symbol?: string }).symbol === 'AAPL');

r = await call('glintick_confluence', { symbol: 'TCS.NS' }, 2500);
assert.ok(!r.isError && /streams/.test(text(r)), 'confluence should read the streams for TCS');

r = await call('glintick_confluence', { symbol: 'AAPL', simulate: false, response_format: 'json' }, 300);
assert.ok(!r.isError && (r.structuredContent as { streams?: unknown[] }).streams?.length === 5, 'confluence JSON should carry 5 streams');

r = await call('glintick_confluence_scan', { symbols: ['TCS.NS', 'INFY.NS', 'HDFCBANK.NS'], limit: 3 }, 1500);
assert.ok(!r.isError && /\| # \| symbol \| score \|/.test(text(r)) && /did not predict/.test(text(r)), 'scan should rank and carry the track record');

r = await call('glintick_model', { symbol: 'INFY.NS' }, 1500);
assert.ok(!r.isError && /Learned model: INFY\.NS/.test(text(r)) && /walk-forward/.test(text(r)), 'model should read one stock with its record');

r = await call('glintick_model', { limit: 3 }, 1500);
assert.ok(!r.isError && /Nifty 50 ranked/.test(text(r)) && /EquityPandit/.test(text(r)), 'model should rank the Nifty 50 and credit the sources');

r = await call('glintick_seasonality', { symbol: '^NSEI' }, 900);
assert.ok(!r.isError && /Seasonality: \^NSEI/.test(text(r)) && /Investing\.com/.test(text(r)) && /\| Dec \|/.test(text(r)), 'seasonality should use Investing.com for the Nifty');

r = await call('glintick_drawdowns', { symbol: '^NSEI', years: 10 }, 900);
assert.ok(!r.isError && /Drawdowns: \^NSEI/.test(text(r)) && /\| peak \| trough/.test(text(r)), 'drawdowns should list the Nifty\'s worst falls');

r = await call('glintick_price_behaviour', { symbol: 'RELIANCE.NS' }, 900);
assert.ok(!r.isError && /Streaks\./.test(text(r)) && /Opening gaps\./.test(text(r)) && /\| Mon \|/.test(text(r)), 'price behaviour should report all three parts');

r = await call('glintick_vix_regime', {}, 900);
assert.ok(!r.isError && /India VIX and the next 20 sessions/.test(text(r)) && /\(now\)/.test(text(r)), 'VIX study should place today');

r = await call('glintick_return_distribution', { symbol: 'SBIN.NS' }, 900);
assert.ok(!r.isError && /Daily moves: SBIN\.NS/.test(text(r)) && /beyond 3σ/.test(text(r)), 'distribution should compare with a bell curve');

r = await call('glintick_data_check', { symbol: '^NSEI' }, 600);
assert.ok(!r.isError && /Price check: \^NSEI/.test(text(r)) && /Investing\.com/.test(text(r)), 'data check should compare an index with Investing.com');

r = await call('glintick_off_highs', { limit: 5 }, 900);
assert.ok(!r.isError && /Off their highs \(50 stocks/.test(text(r)) && /below 1-year high/.test(text(r)), 'off highs should cover the Nifty 50');

r = await call('glintick_breadth_history', { sessions: 40 }, 1200);
assert.ok(!r.isError && /above 50-day/.test(text(r)) && /members are above/.test(text(r)), 'breadth history should report the shares');

r = await call('glintick_volatility', { symbol: 'INFY.NS' }, 600);
assert.ok(!r.isError && /\| 20 days \|/.test(text(r)), 'volatility cone should list the windows');

r = await call('glintick_correlation', { symbols: ['TCS.NS', 'INFY.NS', 'HDFCBANK.NS'] }, 800);
assert.ok(!r.isError && /average correlation/.test(text(r)), 'correlation should summarise the pairs');

r = await call('glintick_data_check', { symbol: 'TCS.NS' }, 600);
assert.ok(!r.isError && /## Price check: TCS\.NS/.test(text(r)), 'data check should compare TCS closes');

r = await call('glintick_market_brief', {}, 1500);
assert.ok(!r.isError && /## Market brief: India/.test(text(r)) && /\[1\]/.test(text(r)), 'market brief should cite its facts');

r = await call('glintick_sector_rotation', {}, 2000);
assert.ok(!r.isError && /\| sector \| quadrant \|/.test(text(r)) && /NIFTY|IT|Bank/.test(text(r)), 'sector rotation should list the sectors');

r = await call('glintick_price_history', { symbol: 'INFY.NS', limit: 5 }, 700);
assert.ok(!r.isError && /\| date \|/.test(text(r)));

r = await call('glintick_test_rule', { symbol: 'HDFCBANK.NS', conditions: [{ field: 'rsi14', op: 'below', value: 40 }] }, 1200);
assert.ok(!r.isError && /Fired/.test(text(r)));

r = await call('glintick_screen', { universe: 'nifty50', sort_by: 'rsi14', order: 'asc', limit: 5 }, 1200);
assert.ok(!r.isError && /\| symbol \|/.test(text(r)));

r = await call('glintick_position_size', { capital: 500000, risk_pct: 1, entry: 1280, stop: 1240 });
assert.ok(!r.isError && /Buy 125/.test(text(r)));

r = await call('glintick_trade_plan', { symbol: 'RELIANCE.NS', side: 'long', capital: 500000, risk_pct: 1, stop: 1, target: 100000 }, 1500);
assert.ok(!r.isError && /Reference levels/.test(text(r)));

r = await call('glintick_news', { query: 'Infosys', region: 'IN', limit: 3 });
assert.ok(!r.isError);

r = await call('glintick_paper_order', { symbol: 'TCS.NS', side: 'buy', quantity: 10 });
assert.ok(!r.isError && /Paper buy: 10 TCS\.NS/.test(text(r)));
r = await call('glintick_paper_order', { symbol: 'TCS.NS', side: 'sell', quantity: 50 });
assert.ok(r.isError && /no short selling/.test(text(r)), 'selling more than held must be refused');
r = await call('glintick_paper_portfolio', {});
assert.ok(!r.isError && /TCS\.NS/.test(text(r)));

// Invalid arguments come back as a readable tool error.
r = await call('glintick_position_size', { capital: 1000, risk_pct: 1, entry: 100, stop: 105, side: 'long' });
assert.ok(r.isError && /stop must be below/.test(text(r)));
r = await call('glintick_get_quotes', { symbols: [] });
assert.ok(r.isError, 'empty symbol list must be rejected');

await client.close();
console.log('\nSmoke test passed');
