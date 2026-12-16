// Loads the NSE sector indices and the Nifty 50 (Investing.com history through the Glintick server
// when reachable, Yahoo otherwise) and computes the sector rotation map.
import { useCallback, useEffect, useState } from 'react';
import { confluenceIO } from './confluenceData';
import { INDIA_SECTORS } from './market';
import { sectorRotation, type SectorRotation } from './rotation';

export const ROTATION_BENCH = { symbol: '^NSEI', label: 'Nifty 50' } as const;

export async function loadSectorRotation(): Promise<SectorRotation[]> {
  const [bench, ...sectors] = await Promise.all([
    confluenceIO.daily(ROTATION_BENCH.symbol).catch(() => []),
    ...INDIA_SECTORS.map((s) => confluenceIO.daily(s.symbol).catch(() => [])),
  ]);
  if (!bench.length) throw new Error('Could not load the Nifty 50 history.');
  return INDIA_SECTORS.map((s, i) => sectorRotation(s.symbol, s.label, sectors[i], bench))
    .filter((r): r is SectorRotation => r != null)
    .sort((a, b) => b.trend + b.momentum - (a.trend + a.momentum));
}

export function useSectorRotation(enabled = true) {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<{ key: number; status: 'done' | 'error'; value?: SectorRotation[]; error?: string } | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    loadSectorRotation()
      .then((value) => live && setState({ key: attempt, status: 'done', value }))
      .catch((e: unknown) => live && setState({ key: attempt, status: 'error', error: e instanceof Error ? e.message : String(e) }));
    return () => {
      live = false;
    };
  }, [enabled, attempt]);
  const reload = useCallback(() => setAttempt((n) => n + 1), []);
  const current = state && state.key === attempt ? state : null;
  return { status: current?.status ?? 'loading', value: current?.value, error: current?.error, reload };
}
