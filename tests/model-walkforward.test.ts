import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scorePredictions, walkForward, type Panel } from '../src/model/walkforward.ts';
import { everyKth, ranks, spearman, tStat, winsorize } from '../src/model/stats.ts';

function makePanel(dates: number, stocks: number, signal: number, seed = 1): Panel {
  let s = seed;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647) - 0.5;
  const ds: string[] = [];
  const rows: Panel['rows'] = [];
  for (let d = 0; d < dates; d++) {
    const day = new Date(Date.UTC(2020, 0, 1) + d * 86400000).toISOString().slice(0, 10);
    ds.push(day);
    rows.push(Array.from({ length: stocks }, (_, k) => {
      const x = [rnd(), rnd()];
      return { sym: `S${k}`, x, y: signal * x[0] + rnd() };
    }));
  }
  return { dates: ds, rows };
}

test('stats helpers', () => {
  assert.deepEqual(ranks([3, 1, 2, 2]), [3, 0, 1.5, 1.5]);
  assert.ok(Math.abs(spearman([1, 2, 3], [10, 20, 30]) - 1) < 1e-12);
  assert.deepEqual(everyKth([0, 1, 2, 3, 4], 2), [0, 2, 4]);
  assert.ok(tStat([1, 1.1, 0.9, 1.05]) > 10);
  const w = winsorize([...Array(98).fill(0), 100, -100], 0.02);
  assert.ok(Math.max(...w) < 100 && Math.min(...w) > -100);
});

test('walk-forward finds a real signal out of sample', () => {
  const panel = makePanel(400, 30, 1.5);
  const wf = walkForward(panel, { horizon: 20, minTrainDates: 100, refitEvery: 20, lambda: 0.01 });
  const sc = scorePredictions(wf.predictions, 20);
  assert.ok(wf.fits > 5);
  assert.ok(sc.ic > 0.3, `ic ${sc.ic}`);
  assert.ok(sc.icT > 3);
  assert.ok(sc.spread > 0);
  assert.ok(wf.last!.weights[0] > 1);
});

test('walk-forward finds nothing in noise', () => {
  const panel = makePanel(400, 30, 0, 9);
  const sc = scorePredictions(walkForward(panel, { horizon: 20, minTrainDates: 100, refitEvery: 20, lambda: 0.01 }).predictions, 20);
  assert.ok(Math.abs(sc.ic) < 0.05, `ic ${sc.ic}`);
  assert.ok(Math.abs(sc.icT) < 3);
});

test('no row is trained on before its label is known', () => {
  // Rows from date 80 on carry a huge signal; older rows carry none. One fit is made for test date
  // 100, and with a 20-day purge it may only use dates < 80, so it must not have learned the signal.
  const panel = makePanel(160, 12, 0, 4);
  for (let d = 80; d < 160; d++) for (const r of panel.rows[d]) r.y = 50 * r.x[0];
  const wf = walkForward(panel, { horizon: 20, minTrainDates: 100, refitEvery: 1000, lambda: 0.01 });
  assert.equal(wf.fits, 1);
  assert.equal(wf.predictions[0].date, panel.dates[100]);
  assert.ok(Math.abs(wf.last!.weights[0]) < 2, `weight ${wf.last!.weights[0]}`);
});
