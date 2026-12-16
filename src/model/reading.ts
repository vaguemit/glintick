// The learned model's reading for one stock today, with what drove it and the model's own record.
// The reading says where the model ranks the stock against the Nifty 50; the record says how much
// such rankings have been worth out of sample (so far: nothing reliable). Never a buy or sell call.
import type { Candle } from '../api';
import { FEATURES, FEATURE_LABEL, FEATURE_SHORT, type FeatureName, featuresAt, zScoreAgainst } from './features';
import { alignIndex, type RefStats } from './panel';
import { TRAINED } from './trained';

export type ModelWeights = {
  intercept: number;
  weights: readonly number[];
  ref: { date: string; stats: RefStats };
  horizon: number;
};

export const CURRENT_MODEL: ModelWeights = {
  intercept: TRAINED.intercept,
  weights: TRAINED.weights,
  ref: TRAINED.ref as unknown as ModelWeights['ref'],
  horizon: TRAINED.horizon,
};

export type ModelReading = {
  /** Expected 20-day return relative to the Nifty 50 average, in %, as the model sees it. */
  excessPct: number;
  /** -1..1: where that sits between the model's lowest and highest typical readings. */
  tilt: number;
  drivers: { feature: FeatureName; label: string; short: string; z: number; contribution: number }[];
  horizon: number;
};

/** Typical spread of the model's predictions: weights times one standard deviation each. */
function typicalRange(m: ModelWeights) {
  return Math.sqrt(m.weights.reduce((a, w) => a + w * w, 0)) || 1;
}

export function modelReading(candles: Candle[], index: Candle[], m: ModelWeights = CURRENT_MODEL): ModelReading | undefined {
  const cs = [...candles].sort((a, b) => a.t - b.t);
  const row = featuresAt(cs, cs.length - 1, alignIndex(cs, index));
  if (!row) return undefined;
  const z = zScoreAgainst(row, m.ref.stats);
  const drivers = FEATURES.map((k, i) => ({ feature: k, label: FEATURE_LABEL[k], short: FEATURE_SHORT[k], z: z[k], contribution: m.weights[i] * z[k] }))
    .sort((a, b) => Math.abs(b.contribution) - Math.abs(a.contribution));
  const excessPct = m.intercept + drivers.reduce((a, d) => a + d.contribution, 0);
  return { excessPct, tilt: Math.max(-1, Math.min(1, excessPct / (2 * typicalRange(m)))), drivers, horizon: m.horizon };
}

export type ModelRecord = typeof TRAINED.outOfSample;
export const MODEL_RECORD: ModelRecord = TRAINED.outOfSample;

/** One plain sentence on whether the model has been worth anything out of sample. */
export function modelRecordSentence(r: { ic: number; icT: number; spread: number; dates: number } = MODEL_RECORD, horizon = TRAINED.horizon): string {
  const sig = Math.abs(r.icT) >= 2;
  const spread = `${r.spread >= 0 ? '+' : ''}${r.spread.toFixed(2)}%`;
  if (!sig) {
    return `Tested walk-forward on ${r.dates} trading days it had not seen, the model's rankings did not reliably predict ${horizon}-day returns (rank correlation ${r.ic.toFixed(3)}, top fifth vs bottom fifth ${spread}): treat this reading as a description, not a forecast.`;
  }
  return `Tested walk-forward on ${r.dates} trading days it had not seen, the model's rankings ${r.ic > 0 ? 'lined up with' : 'ran opposite to'} ${horizon}-day returns (rank correlation ${r.ic.toFixed(3)}, t ${r.icT.toFixed(1)}; top fifth vs bottom fifth ${spread}). Past results can stop working.`;
}

/** Short words for the reading, without any action. */
export function tiltWords(tilt: number): string {
  if (tilt >= 0.5) return 'ranks near the top of the Nifty 50';
  if (tilt >= 0.15) return 'ranks above the middle';
  if (tilt > -0.15) return 'ranks in the middle';
  if (tilt > -0.5) return 'ranks below the middle';
  return 'ranks near the bottom of the Nifty 50';
}

/** One sentence on the other holding periods the same model was tested over. */
export function horizonsSentence(list: readonly { horizon: number; ic: number; icT: number }[] = TRAINED.otherHorizons): string {
  if (!list.length) return '';
  const parts = list.map((o) => `${o.horizon} days ${o.ic >= 0 ? '+' : ''}${o.ic.toFixed(3)}${Math.abs(o.icT) >= 2 ? ` (t ${o.icT.toFixed(1)})` : ''}`);
  const none = list.every((o) => Math.abs(o.icT) < 2);
  return `Over other holding periods the rank correlation was ${parts.join(', ')}${none ? ': no reliable edge there either' : ''}.`;
}
