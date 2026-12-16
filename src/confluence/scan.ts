// Confluence scan: reads many stocks at once (e.g. the Nifty 50) and lists them by score, with
// direction, alignment, coherence and the timeframe trend. Market-wide data (the batch of quotes,
// index, volatility index, sector and global histories) is fetched once and shared across stocks.
// News is left out of the scan (one news search per stock is too many requests); the scan says so.
// The ranking describes today; the 10-year test found the score did not predict returns.
import { buildConfluence } from './build';
import type { ConfluenceIO, CoherenceGrade, Direction } from './types';
import type { TfDirection } from './timeframes';

export type ScanRow = {
  symbol: string;
  name: string;
  price: number;
  changePct: number;
  score: number;
  direction: Direction;
  aligned: number;
  of: number;
  coherence: number;
  grade: CoherenceGrade;
  timeframes: TfDirection | null;
  headline: string;
};

export type ScanResult = { rows: ScanRow[]; failed: string[]; note: string };

/** Wraps `io` so identical requests are made once, and news is skipped. */
export function sharedIO(io: ConfluenceIO): ConfluenceIO {
  const memo = <A extends unknown[], R>(fn: (...a: A) => Promise<R>, key: (...a: A) => string) => {
    const m = new Map<string, Promise<R>>();
    return (...a: A) => {
      const k = key(...a);
      let p = m.get(k);
      if (!p) {
        p = fn(...a);
        m.set(k, p);
        p.catch(() => m.delete(k));
      }
      return p;
    };
  };
  return {
    quotes: memo(io.quotes, (s) => [...s].sort().join(',')),
    daily: memo(io.daily, (s) => s),
    history: io.history ? memo(io.history, (s) => s) : undefined,
    sector: io.sector ? memo(io.sector, (s) => s) : undefined,
    news: async () => [],
  };
}

/** Runs `fn` over `items` with at most `limit` at a time, keeping order. */
async function pool<T, R>(items: T[], limit: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const k = next++;
        out[k] = await fn(items[k]);
      }
    }),
  );
  return out;
}

export async function scanConfluence(symbols: string[], io: ConfluenceIO, opts?: { concurrency?: number; now?: number }): Promise<ScanResult> {
  const shared = sharedIO(io);
  // Prime the shared batch of quotes once, so every stock reuses it.
  const failed: string[] = [];
  const rows = await pool(symbols, Math.max(1, opts?.concurrency ?? 4), async (sym): Promise<ScanRow | null> => {
    try {
      const r = await buildConfluence(sym, shared, { now: opts?.now, simulate: false, backtest: false });
      return {
        symbol: r.symbol,
        name: r.name,
        price: r.price,
        changePct: r.changePct,
        score: r.summary.score,
        direction: r.summary.direction,
        aligned: r.summary.aligned,
        of: r.summary.of,
        coherence: r.summary.coherence.value,
        grade: r.summary.coherence.grade,
        timeframes: r.timeframes?.readings.length ? r.timeframes.direction : null,
        headline: r.summary.headline,
      };
    } catch {
      failed.push(sym);
      return null;
    }
  });
  const ok = rows.filter((x): x is ScanRow => x != null).sort((a, b) => b.score - a.score || b.coherence - a.coherence);
  return {
    rows: ok,
    failed,
    note: 'Scores use trend, market regime, breadth & sector and global backdrop; news is not included in the scan. A description of today: in a 10-year test the score did not predict returns.',
  };
}
