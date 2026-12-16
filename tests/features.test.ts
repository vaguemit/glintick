import { test } from 'node:test';
import assert from 'node:assert/strict';
import { totp } from '../server/angel.ts';
import { groqRequest, briefingPrompt, DEFAULT_MODEL } from '../server/briefing.ts';
import { briefingFacts, briefingText } from '../src/briefing.ts';
import type { Snapshot } from '../src/api.ts';

test('TOTP matches RFC 6238 SHA-1 test vectors (6-digit tail)', () => {
  const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'; // base32 of "12345678901234567890"
  assert.equal(totp(secret, 59_000), '287082');
  assert.equal(totp(secret, 1_111_111_109_000), '081804');
  assert.equal(totp(secret, 1_234_567_890_000), '005924');
});

const snap = (o: Partial<Snapshot>): Snapshot => ({
  symbol: 'RELIANCE.NS', name: 'Reliance Industries Limited', exchange: 'NSE', currency: 'INR', type: 'EQUITY',
  price: 1278.8, change: -46.1, changePct: -3.48, marketState: 'CLOSED', time: Date.now(), ...o,
});

test('briefing separates a stock-specific move from the market', () => {
  const facts = briefingFacts({ symbol: 'RELIANCE.NS', name: 'Reliance Industries Limited', snap: snap({}), index: { label: 'Nifty 50', changePct: -0.94 }, news: [] });
  assert.match(facts[0].text, /^Reliance Industries is down 3\.48% today/);
  assert.match(facts[0].text, /specific to the stock/);
});

test('briefing says when the market explains the move', () => {
  const t = briefingText({ symbol: 'X.NS', name: 'X Ltd', snap: snap({ changePct: -1.1 }), index: { label: 'Nifty 50', changePct: -0.9 }, news: [] });
  assert.match(t, /in line with the Nifty 50/);
});

test('briefing adds volume, range, earnings and headline facts', () => {
  const facts = briefingFacts({
    symbol: 'RELIANCE.NS',
    name: 'Reliance Industries Limited',
    snap: snap({ volume: 30_000_000, avgVolume: 12_000_000, wk52High: 1611.8, wk52Low: 1152.2 }),
    nextEarnings: Math.round(Date.now() / 1000) + 3 * 86_400,
    news: [{ title: 'Reliance slips 3%', source: 'Business Standard', link: 'x', time: Date.now() }],
  });
  const kinds = facts.map((f) => f.kind);
  assert.deepEqual(kinds, ['move', 'volume', 'range', 'catalyst', 'news']);
  assert.match(facts[1].text, /2\.5× its 3-month average/);
  assert.match(facts[2].text, /21% below its 52-week high/);
  assert.match(facts[3].text, /in 3 days/);
});

test('Groq request: reasoning models run at low effort with reasoning hidden; Llama gets no reasoning fields', () => {
  const gpt = groqRequest(DEFAULT_MODEL, 'p');
  assert.equal(gpt.reasoning_effort, 'low');
  assert.equal(gpt.include_reasoning, false);
  assert.equal(gpt.max_completion_tokens, 1024);
  const llama = groqRequest('llama-3.3-70b-versatile', 'p');
  assert.equal('reasoning_effort' in llama, false);
  assert.equal('include_reasoning' in llama, false);
});

test('briefing prompt carries the move, facts and headlines but not the news fact twice', () => {
  const p = briefingPrompt({
    symbol: 'RELIANCE.NS', name: 'Reliance Industries Limited', snap: snap({}),
    index: { label: 'Nifty 50', changePct: -0.94 },
    news: [{ title: 'Reliance shares fall after results', source: 'Mint', link: '', time: Date.now() }],
  });
  assert.match(p, /-3\.48% today/);
  assert.match(p, /Nifty 50/);
  assert.equal(p.split('Reliance shares fall after results').length - 1, 1);
});

test('triggers: Confluence trend reading and volatility percentile', async () => {
  const { resolveMetric, alertNeedsCandles, evaluateAlert, fieldLabel } = await import('../src/alertsEngine.ts');
  const candles = Array.from({ length: 260 }, (_, i) => {
    const c = 100 * 1.003 ** i * (1 + 0.004 * Math.sin(i));
    return { t: 1_700_000_000 + i * 86_400, o: c, h: c * 1.01, l: c * 0.99, c, v: 1000 };
  });
  const last = candles[candles.length - 1].c;
  const snapshot = { symbol: 'X.NS', name: 'X', exchange: 'NSE', currency: 'INR', type: 'EQUITY', price: last, change: 0, changePct: 0.3, marketState: 'CLOSED', time: Date.now() };
  const trend = resolveMetric('trendScore', { snapshot, candles })!;
  assert.ok(trend >= 15 && trend <= 100, `a steady climb reads bullish (${trend})`);
  const vol = resolveMetric('vol20Pct', { snapshot, candles })!;
  assert.ok(vol >= 0 && vol <= 100);
  assert.equal(resolveMetric('trendScore', { snapshot }), undefined, 'no candles, no reading');
  assert.equal(fieldLabel('trendScore'), 'Trend reading (−100…100)');

  const alert = { id: 'a', symbol: 'X.NS', field: 'trendScore', op: 'above', value: 15, active: true, createdAt: 0 } as Parameters<typeof alertNeedsCandles>[0];
  assert.equal(alertNeedsCandles(alert), true);
  assert.equal(evaluateAlert(alert, { snapshot, candles }).fired, true);
});

test('triggers: days in a row and distance from the 1-year peak', async () => {
  const { resolveMetric, alertNeedsCandles, evaluateAlert, fieldLabel } = await import('../src/alertsEngine.ts');
  // 40 rising sessions to 140, then four lower closes.
  const closes = [...Array.from({ length: 40 }, (_, i) => 100 + i), 138, 135, 130, 126];
  const candles = closes.map((c, i) => ({ t: 1_700_000_000 + i * 86_400, o: c, h: c, l: c, c, v: 1000 }));
  const snapshot = { symbol: 'X.NS', name: 'X', exchange: 'NSE', currency: 'INR', type: 'EQUITY', price: 126, change: 0, changePct: 0, marketState: 'CLOSED', time: Date.now() };
  assert.equal(resolveMetric('streak', { snapshot, candles }), -4);
  const fromPeak = resolveMetric('fromPeakPct', { snapshot, candles })!;
  assert.ok(Math.abs(fromPeak - (126 / 139 - 1) * 100) < 1e-9);
  // A live price above every close is a new high: 0.
  assert.equal(resolveMetric('fromPeakPct', { snapshot: { ...snapshot, price: 150 }, candles }), 0);
  assert.equal(resolveMetric('streak', { snapshot }), undefined);
  assert.equal(fieldLabel('fromPeakPct'), 'From 1-year peak');

  const alert = { id: 'b', symbol: 'X.NS', field: 'streak', op: 'below', value: -3, active: true, createdAt: 0 } as Parameters<typeof alertNeedsCandles>[0];
  assert.equal(alertNeedsCandles(alert), true);
  assert.equal(evaluateAlert(alert, { snapshot, candles }).fired, true);
});
