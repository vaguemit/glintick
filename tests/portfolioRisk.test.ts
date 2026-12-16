import { test } from 'node:test';
import assert from 'node:assert/strict';
import { portfolioRisk } from '../src/portfolioRisk.ts';
import { hasActionWords } from '../src/confluence/narrative.ts';
import type { Candle } from '../src/api.ts';

function walk(n: number, seed: number, scale = 0.02): Candle[] {
  let x = seed;
  const rnd = () => ((x = (x * 16807) % 2147483647) / 2147483647) - 0.5;
  let p = 100;
  return Array.from({ length: n }, (_, i) => {
    p *= 1 + rnd() * scale;
    return { t: Date.UTC(2024, 0, 1 + i, 10) / 1000, o: p, h: p, l: p, c: p, v: 0 };
  });
}

test('a single holding that is the benchmark has beta 1 and all the risk', () => {
  const nifty = walk(120, 7);
  const r = portfolioRisk([{ symbol: 'X.NS', qty: 3 }], { 'X.NS': nifty }, nifty)!;
  assert.ok(Math.abs(r.beta! - 1) < 1e-9);
  assert.equal(r.riskShare.length, 1);
  assert.ok(Math.abs(r.riskShare[0].pct - 100) < 1e-9);
  assert.equal(r.sessions, 120);
  assert.ok(r.maxDrawdownPct <= 0 && r.worstDay.pct <= r.bestDay.pct);
  assert.ok(!/accounts for/.test(r.sentence)); // one holding: no share sentence
  assert.ok(!hasActionWords(r.sentence));
});

test('the bigger, wilder holding carries most of the swings', () => {
  const calm = walk(120, 3, 0.005), wild = walk(120, 5, 0.06);
  const r = portfolioRisk([{ symbol: 'CALM.NS', qty: 10 }, { symbol: 'WILD.NS', qty: 10 }], { 'CALM.NS': calm, 'WILD.NS': wild })!;
  assert.equal(r.riskShare[0].symbol, 'WILD.NS');
  assert.ok(r.riskShare[0].pct > 80);
  assert.ok(Math.abs(r.riskShare.reduce((a, x) => a + x.pct, 0) - 100) < 1e-6);
  assert.match(r.sentence, /WILD accounts for about \d+% of the swings/);
  assert.equal(r.beta, undefined);
});

test('only shared dates count, and too little history gives nothing', () => {
  const a = walk(100, 2), b = walk(100, 3).slice(40);
  const r = portfolioRisk([{ symbol: 'A', qty: 1 }, { symbol: 'B', qty: 1 }], { A: a, B: b })!;
  assert.equal(r.sessions, 60);
  assert.equal(portfolioRisk([{ symbol: 'A', qty: 1 }], { A: walk(10, 1) }), undefined);
  assert.equal(portfolioRisk([{ symbol: 'A', qty: 0 }], { A: a }), undefined);
});
