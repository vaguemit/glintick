// Parsing EquityPandit and Investing.com history, and repairing bad Yahoo bars against EquityPandit.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { equityPanditName, parseEquityPandit, parseInvesting, repairWithReference } from '../server/history-sources.ts';
import { DATA_CREDITS, RESEARCH_CREDIT } from '../src/credits.ts';
import { candleDate } from '../src/ruleTest.ts';
import type { Candle } from '../src/api.ts';

test('EquityPandit: table rows become candles, oldest first, on the right trading date', () => {
  const html = `<tbody>
    <tr><td>15 Dec 2026</td><td class="text-success"><b>2630.00</b></td><td>2637.00</td><td>2671.80</td><td>2597.70</td><td>3070319</td><td class="text-success"><b>0.59%</b></td></tr><tr><td>14 Dec 2026</td><td class="text-danger"><b>2,614.50</b></td><td>2628.00</td><td>2645.40</td><td>2602.10</td><td>2379418</td><td class="text-danger"><b>-1.21%</b></td></tr>
    <tr><td>Total</td><td>x</td></tr></tbody>`;
  const c = parseEquityPandit(html);
  assert.equal(c.length, 2);
  assert.equal(candleDate(c[0].t), '2026-12-14');
  assert.deepEqual({ o: c[0].o, h: c[0].h, l: c[0].l, c: c[0].c, v: c[0].v }, { o: 2628, h: 2645.4, l: 2602.1, c: 2614.5, v: 2379418 });
  assert.equal(candleDate(c[1].t), '2026-12-15');
  assert.equal(parseEquityPandit('<html>no table</html>').length, 0);
  assert.equal(equityPanditName('tcs.ns'), 'TCS');
});

test('Investing.com: JSON rows become candles, oldest first; junk is skipped', () => {
  const c = parseInvesting({
    data: [
      { rowDateTimestamp: '2026-12-15T00:00:00Z', last_closeRaw: '28899.19', last_openRaw: '29018.94', last_maxRaw: '29135.25', last_minRaw: '28792.15', volumeRaw: 109042392 },
      { rowDateTimestamp: '2026-12-14T00:00:00Z', last_closeRaw: '28977.75', last_openRaw: '29013.80', last_maxRaw: '29095.40', last_minRaw: '28766.10' },
      { rowDateTimestamp: 'bad', last_closeRaw: '1', last_openRaw: '1', last_maxRaw: '1', last_minRaw: '1' },
    ],
  });
  assert.equal(c.length, 2);
  assert.equal(candleDate(c[0].t), '2026-12-14');
  assert.equal(c[1].c, 28899.19);
  assert.equal(c[1].v, 109042392);
  assert.deepEqual(parseInvesting(null), []);
  assert.deepEqual(parseInvesting({ data: 'x' }), []);
});

const day = (i: number) => Date.UTC(2025, 0, 1 + i, 3, 45) / 1000;
const bar = (i: number, c: number): Candle => ({ t: day(i), o: c, h: c * 1.01, l: c * 0.99, c, v: 100 });

test('repair: a stale Yahoo day is replaced by the reference, keeping the adjustment factor', () => {
  // Raw prices 200..230; Yahoo is adjusted by 0.5 (a past split) and repeats day 10's close on day 11.
  const raw = Array.from({ length: 20 }, (_, i) => bar(i, 200 + i * 1.5));
  const yahoo = raw.map((b) => ({ ...b, o: b.o * 0.5, h: b.h * 0.5, l: b.l * 0.5, c: b.c * 0.5 }));
  yahoo[11] = { ...yahoo[11], c: yahoo[10].c };
  const { candles, repaired, overlap } = repairWithReference(yahoo, raw);
  assert.equal(overlap, 20);
  assert.deepEqual(repaired, [candleDate(day(11))]);
  assert.ok(Math.abs(candles[11].c - raw[11].c * 0.5) < 1e-9);
  assert.equal(candles[10].c, yahoo[10].c, 'good days are untouched');
});

test('repair: a corporate-action step (factor changes for good) is left alone', () => {
  const raw = Array.from({ length: 30 }, (_, i) => bar(i, 100 + i));
  // Yahoo adjusted everything before day 15 by 0.6 (a demerger); the raw source didn't.
  const yahoo = raw.map((b, i) => (i < 15 ? { ...b, c: b.c * 0.6 } : { ...b }));
  const { repaired } = repairWithReference(yahoo, raw);
  assert.deepEqual(repaired, []);
});

test('repair: too few reference days, or none, changes nothing', () => {
  const yahoo = Array.from({ length: 10 }, (_, i) => bar(i, 100 + i));
  assert.deepEqual(repairWithReference(yahoo, []).repaired, []);
  assert.deepEqual(repairWithReference(yahoo, [bar(5, 150)]).repaired, []);
});

test('credits: EquityPandit and Investing.com are credited in the app', () => {
  const names = DATA_CREDITS.map((d) => d.name);
  assert.ok(names.includes('EquityPandit') && names.includes('Investing.com'));
  assert.match(RESEARCH_CREDIT, /EquityPandit/);
  assert.match(RESEARCH_CREDIT, /Investing\.com/);
});

test('server and app agree on which indices come from Investing.com', async () => {
  const { INVESTING_IDS } = await import('../server/history-sources.ts');
  const { SERVER_HISTORY_INDICES } = await import('../src/market.ts');
  assert.deepEqual([...SERVER_HISTORY_INDICES].sort(), Object.keys(INVESTING_IDS).sort());
});
