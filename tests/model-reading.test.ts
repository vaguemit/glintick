import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CURRENT_MODEL, MODEL_RECORD, horizonsSentence, modelReading, modelRecordSentence, tiltWords, type ModelWeights } from '../src/model/reading.ts';
import { FEATURES } from '../src/model/features.ts';
import { TRAINED } from '../src/model/trained.ts';
import { hasActionWords } from '../src/confluence/narrative.ts';
import type { Candle } from '../src/api.ts';

function walk(n: number, seed: number, drift = 0): Candle[] {
  let x = seed;
  const rnd = () => ((x = (x * 16807) % 2147483647) / 2147483647) - 0.5;
  let p = 100;
  return Array.from({ length: n }, (_, i) => {
    const o = p;
    p *= 1 + drift + rnd() * 0.02;
    return { t: Date.UTC(2024, 0, 1 + i) / 1000, o, h: Math.max(o, p), l: Math.min(o, p), c: p, v: 1000 };
  });
}

test('the trained file matches the feature list', () => {
  assert.deepEqual([...TRAINED.features], [...FEATURES]);
  assert.equal(TRAINED.weights.length, FEATURES.length);
  for (const k of FEATURES) assert.ok(TRAINED.ref.stats[k].sd >= 0);
});

test('a reading adds up from its drivers', () => {
  const r = modelReading(walk(300, 3), walk(300, 5))!;
  assert.ok(r);
  const sum = CURRENT_MODEL.intercept + r.drivers.reduce((a, d) => a + d.contribution, 0);
  assert.ok(Math.abs(sum - r.excessPct) < 1e-9);
  assert.ok(r.tilt >= -1 && r.tilt <= 1);
  // Drivers are sorted by size of contribution.
  for (let i = 1; i < r.drivers.length; i++) assert.ok(Math.abs(r.drivers[i - 1].contribution) >= Math.abs(r.drivers[i].contribution));
});

test('too little history gives no reading', () => {
  assert.equal(modelReading(walk(200, 3), walk(200, 5)), undefined);
});

test('a model that likes momentum ranks a rising stock higher', () => {
  const m: ModelWeights = {
    intercept: 0,
    weights: FEATURES.map((k) => (k === 'mom6_1' ? 1 : 0)),
    ref: { date: '', stats: Object.fromEntries(FEATURES.map((k) => [k, { mean: 0, sd: 10 }])) as ModelWeights['ref']['stats'] },
    horizon: 20,
  };
  const up = modelReading(walk(300, 3, 0.004), walk(300, 5), m)!;
  const down = modelReading(walk(300, 3, -0.004), walk(300, 5), m)!;
  assert.ok(up.excessPct > down.excessPct);
  assert.equal(up.drivers[0].feature, 'mom6_1');
});

test('the record sentence is honest and never tells anyone to act', () => {
  const s = modelRecordSentence(MODEL_RECORD);
  assert.ok(!hasActionWords(s));
  assert.match(modelRecordSentence({ ic: 0.001, icT: 0.2, spread: 0.1, dates: 500 }), /did not reliably predict/);
  assert.match(modelRecordSentence({ ic: 0.05, icT: 3, spread: 1.2, dates: 500 }), /lined up with/);
  for (const t of [-1, -0.3, 0, 0.3, 1]) assert.ok(!hasActionWords(tiltWords(t)));
});

test('the horizons sentence names each period and flags no edge', () => {
  assert.equal(horizonsSentence([]), '');
  assert.match(horizonsSentence([{ horizon: 5, ic: 0.001, icT: 0.1 }, { horizon: 60, ic: 0.014, icT: 0.8 }]), /5 days \+0\.001, 60 days \+0\.014: no reliable edge/);
  assert.match(horizonsSentence([{ horizon: 5, ic: 0.04, icT: 2.5 }]), /\(t 2\.5\)\.$/);
  assert.ok(!hasActionWords(horizonsSentence()));
});
