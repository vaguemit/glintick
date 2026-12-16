// Ranks a set of stocks by the learned model. The z-scores are taken across the stocks given (as the
// model was trained), falling back to the training reference when fewer than 10 have history.
import type { Candle } from '../api';
import { FEATURES, FEATURE_SHORT, featuresAt, zScoreAgainst, zScoreCross, type FeatureRow } from './features';
import { alignIndex } from './panel';
import { CURRENT_MODEL, type ModelWeights } from './reading';

export type RankedStock = { symbol: string; excessPct: number; rank: number; topDriver: string };

export function rankByModel(series: Record<string, Candle[]>, index: Candle[], m: ModelWeights = CURRENT_MODEL): RankedStock[] {
  const rows: { symbol: string; f: FeatureRow }[] = [];
  for (const [symbol, raw] of Object.entries(series)) {
    const cs = [...raw].sort((a, b) => a.t - b.t);
    const f = featuresAt(cs, cs.length - 1, alignIndex(cs, index));
    if (f) rows.push({ symbol, f });
  }
  const z = rows.length >= 10 ? zScoreCross(rows.map((r) => r.f)) : rows.map((r) => zScoreAgainst(r.f, m.ref.stats));
  const scored = rows.map((r, j) => {
    const parts = FEATURES.map((k, i) => ({ k, c: m.weights[i] * z[j][k] }));
    const top = parts.reduce((a, b) => (Math.abs(b.c) > Math.abs(a.c) ? b : a));
    return { symbol: r.symbol, excessPct: m.intercept + parts.reduce((a, p) => a + p.c, 0), topDriver: FEATURE_SHORT[top.k], rank: 0 };
  });
  scored.sort((a, b) => b.excessPct - a.excessPct);
  scored.forEach((s, i) => (s.rank = i + 1));
  return scored;
}
