import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildConfluence } from '../src/confluence/build.ts';
import { checkNarrative, hasActionWords } from '../src/confluence/narrative.ts';
import { marketBrief } from '../src/marketBrief.ts';
import { NIFTY50 } from '../src/market.ts';
import type { Candle, Snapshot } from '../src/api.ts';
import type { ConfluenceIO } from '../src/confluence/types.ts';
import type { SectorRotation } from '../src/rotation.ts';

const day = 86_400;
const T0 = Math.floor(Date.now() / 1000) - 600 * day;
const candles = (start: number, drift: number, n = 520): Candle[] => {
  let c = start;
  return Array.from({ length: n }, (_, i) => ((c *= 1 + drift + 0.008 * Math.sin(i * 1.3)), { t: T0 + i * day, o: c, h: c * 1.01, l: c * 0.99, c, v: 1000 }));
};
const snap = (symbol: string, price: number, changePct: number): Snapshot => ({ symbol, name: symbol === '^NSEI' ? 'NIFTY 50' : symbol, exchange: '', currency: 'INR', type: 'INDEX', price, change: 0, changePct, marketState: 'CLOSED', time: Date.now() });

async function nifty() {
  const idx = candles(22000, 0.0008);
  const io: ConfluenceIO = {
    quotes: async (syms) => Object.fromEntries(syms.map((s, i) => [s, snap(s, s === '^NSEI' ? idx[idx.length - 1].c : 1000, s === '^NSEI' ? 0.6 : NIFTY50.includes(s) ? (i % 3 ? 0.8 : -0.5) : 0.3)])),
    daily: async (s) => (s === '^INDIAVIX' ? candles(14, 0, 260) : idx.slice(-260)),
    history: async () => idx,
    news: async () => [],
  };
  return buildConfluence('^NSEI', io, { simulate: false, backtest: false });
}

const rot = (label: string, quadrant: SectorRotation['quadrant'], trend: number, momentum: number): SectorRotation => ({ symbol: label, label, quadrant, trend, momentum, return20: 1, benchReturn20: 1, tail: [], asOf: '2026-12-15' });

test('market brief: every sentence cites real facts, passes the checker, and gives no advice', async () => {
  const r = await nifty();
  const b = marketBrief(r, [rot('Pharma', 'leading', 4.6, 4.6), rot('Bank', 'leading', 2.1, 0.2), rot('Metal', 'lagging', -9.5, -2.2), rot('IT', 'improving', -0.2, 1.9)]);
  assert.ok(b.sentences.length >= 4);
  const ids = new Set(b.facts.map((f) => f.id));
  for (const x of b.sentences) {
    assert.ok(x.cites.length && x.cites.every((c) => ids.has(c)));
    assert.equal(hasActionWords(x.text), false, x.text);
  }
  const kept = checkNarrative({ sentences: b.sentences }, b.facts).map((x) => x.text);
  assert.equal(kept.length, b.sentences.length, 'the rules brief passes its own number check');
  assert.ok(b.sentences.some((x) => x.text === 'Pharma and Bank are leading (outperforming and still gaining); Metal is lagging.'));
  assert.equal(b.sentences.at(-1)!.text, 'These describe where the market stands, not where it is going.');
});

test('market brief: works without rotation or breadth history', async () => {
  const b = marketBrief(await nifty(), [], null);
  assert.ok(b.sentences.length >= 2);
  assert.ok(!b.facts.some((f) => f.text.startsWith('Sector rotation')));
});

test('market brief: the index is not compared with itself', async () => {
  const r = await nifty();
  const breadth = r.streams.find((s) => s.key === 'breadth')!;
  assert.doesNotMatch(breadth.reason, /moved in line with|did .* than the Nifty 50/);
});
