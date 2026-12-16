// Loads what the learned model needs for one stock (two years of its daily prices and the Nifty 50's)
// and returns its reading. undefined while loading, null when there is no reading.
import { useEffect, useState } from 'react';
import { fetchCandlesCached } from './cache';
import { modelReading, type ModelReading } from './model/reading';

export const modelEligible = (sym: string) => /\.(NS|BO)$/i.test(sym);

export async function loadModelReading(symbol: string): Promise<ModelReading | null> {
  const [st, ix] = await Promise.all([fetchCandlesCached(symbol, '2y'), fetchCandlesCached('^NSEI', '2y')]);
  return modelReading(st.candles, ix.candles) ?? null;
}

export function useModelReading(symbol: string): ModelReading | null | undefined {
  const [state, setState] = useState<{ key: string; value: ModelReading | null } | null>(null);
  const eligible = modelEligible(symbol);
  useEffect(() => {
    if (!eligible) return;
    let live = true;
    loadModelReading(symbol)
      .then((value) => live && setState({ key: symbol, value }))
      .catch(() => live && setState({ key: symbol, value: null }));
    return () => {
      live = false;
    };
  }, [symbol, eligible]);
  if (!eligible) return null;
  return state && state.key === symbol ? state.value : undefined;
}
