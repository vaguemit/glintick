import { test } from 'node:test';
import assert from 'node:assert/strict';
import { weekdayReturns } from '../src/weekday.ts';
import { hasActionWords } from '../src/confluence/narrative.ts';
import type { Candle } from '../src/api.ts';

// Weekdays only, closing 15:30 IST. 1 Jan 2024 was a Monday.
function weekdays(n: number, move: (wd: number, i: number) => number): Candle[] {
  const out: Candle[] = [];
  let p = 100;
  for (let d = 0; out.length < n; d++) {
    const date = new Date(Date.UTC(2024, 0, 1 + d, 10));
    const wd = date.getUTCDay();
    if (wd === 0 || wd === 6) continue;
    p *= 1 + move(wd, out.length) / 100;
    out.push({ t: date.getTime() / 1000, o: p, h: p, l: p, c: p, v: 0 });
  }
  return out;
}

test('a Monday effect shows up and gets a cautious sentence', () => {
  const cs = weekdays(200, (wd, i) => (wd === 1 ? 1 + (i % 3) * 0.1 : (i % 2 ? 0.2 : -0.2)));
  const r = weekdayReturns(cs)!;
  assert.equal(r.rows.length, 5);
  const mon = r.rows[0];
  assert.equal(mon.day, 'Mon');
  assert.ok(mon.avgPct > 0.9 && mon.upShare === 1 && mon.t > 2);
  assert.match(r.sentence, /^Best average day: Mon \(\+1\.\d\d%\)/);
  assert.match(r.sentence, /one time in four/);
  assert.ok(!hasActionWords(r.sentence));
});

test('the first bar has no previous close and short histories are refused', () => {
  const cs = weekdays(80, () => 0.1);
  const r = weekdayReturns(cs)!;
  assert.equal(r.rows.reduce((a, x) => a + x.sessions, 0), 79);
  assert.equal(weekdayReturns(weekdays(30, () => 0)), undefined);
});
