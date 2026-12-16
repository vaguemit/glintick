import {
  type Candle,
  type Insights,
  type NewsItem,
  type Quote,
  type Range,
  type Snapshot,
  type Summary,
  fetchCandles,
  fetchInsights,
  fetchNews,
  fetchQuote,
  fetchRelated,
  fetchScreener,
  fetchSnapshots,
  fetchSummary,
} from './api';
import { KEYS } from './storageKeys';

export type PersistBackend = {
  getItem: (key: string) => Promise<string | null>;
  setItem: (key: string, value: string) => Promise<void>;
};

type Entry<T> = { value: T; fetchedAt: number; expiresAt: number };

const mem = new Map<string, Entry<unknown>>();
const inflight = new Map<string, Promise<unknown>>();
let storage: PersistBackend | null = null;
const PERSIST_PREFIX = KEYS.cachePrefix;

export function bindCacheStorage(backend: PersistBackend | null) {
  storage = backend;
}

export function peekCache<T>(key: string, allowStale = false): T | undefined {
  const e = mem.get(key) as Entry<T> | undefined;
  if (!e) return undefined;
  if (!allowStale && Date.now() >= e.expiresAt) return undefined;
  return e.value;
}

export function seedCache<T>(key: string, value: T, ttlMs: number) {
  const now = Date.now();
  mem.set(key, { value, fetchedAt: now, expiresAt: now + ttlMs });
}

export function invalidateCache(prefix?: string) {
  if (!prefix) {
    mem.clear();
    return;
  }
  for (const k of mem.keys()) {
    if (k.startsWith(prefix)) mem.delete(k);
  }
}

export async function cached<T>(
  key: string,
  ttlMs: number,
  fetcher: () => Promise<T>,
  opts?: { persist?: boolean; maxStaleMs?: number; force?: boolean },
): Promise<T> {
  const now = Date.now();
  if (!opts?.force) {
    const hit = mem.get(key) as Entry<T> | undefined;
    if (hit && now < hit.expiresAt) return hit.value;
  }

  const pending = inflight.get(key) as Promise<T> | undefined;
  if (pending) return pending;

  const task = (async () => {
    if (!opts?.force && opts?.persist && storage) {
      try {
        const raw = await storage.getItem(PERSIST_PREFIX + key);
        if (raw) {
          const parsed = JSON.parse(raw) as Entry<T>;
          const maxAge = opts.maxStaleMs ?? ttlMs;
          if (now - parsed.fetchedAt < maxAge) {
            mem.set(key, { ...parsed, expiresAt: Math.min(parsed.expiresAt, parsed.fetchedAt + ttlMs) });
            if (now < parsed.expiresAt) return parsed.value;
          }
        }
      } catch {
        // Ignore malformed cache entries
      }
    }

    const val = await fetcher();
    const entry: Entry<T> = { value: val, fetchedAt: Date.now(), expiresAt: Date.now() + ttlMs };
    mem.set(key, entry);
    if (opts?.persist && storage) {
      storage.setItem(PERSIST_PREFIX + key, JSON.stringify(entry)).catch(() => undefined);
    }
    return val;
  })();

  inflight.set(key, task);
  try {
    return await task;
  } finally {
    inflight.delete(key);
  }
}

/**
 * Fetch batch snapshots with TTL caching and deduplication across tabs.
 * Only uncached or expired symbols are requested from Yahoo (50/call).
 */
export async function fetchSnapshotsCached(
  symbols: string[],
  opts?: { ttlMs?: number; force?: boolean },
): Promise<Record<string, Snapshot>> {
  const ttlMs = opts?.ttlMs ?? 12_000;
  const uniq = [...new Set(symbols.filter(Boolean))];
  const out: Record<string, Snapshot> = {};
  const missing: string[] = [];

  for (const sym of uniq) {
    const hit = !opts?.force ? peekCache<Snapshot>(`snap:${sym}`) : undefined;
    if (hit) out[sym] = hit;
    else missing.push(sym);
  }

  if (!missing.length) return out;

  const batchKey = `snaps:${missing.slice().sort().join(',')}`;
  const fetched = await cached(batchKey, 1500, () => fetchSnapshots(missing), { force: opts?.force });
  for (const [sym, snap] of Object.entries(fetched)) {
    seedCache(`snap:${sym}`, snap, ttlMs);
    out[sym] = snap;
  }
  return out;
}

export function fetchQuoteCached(
  symbol: string,
  range: '1d' | '5d' | '1mo' | '1y' = '1d',
  ttlMs = 45_000,
): Promise<Quote> {
  return cached(`quote:${symbol}:${range}`, ttlMs, () => fetchQuote(symbol, range));
}

/** Refresh intraday sparkline quotes with concurrency limiting and TTL reuse. */
export async function fetchSparklinesCached(
  symbols: string[],
  ttlMs = 60_000,
  concurrency = 5,
): Promise<Record<string, Quote>> {
  const uniq = [...new Set(symbols.filter(Boolean))];
  const out: Record<string, Quote> = {};
  const stale: string[] = [];

  for (const sym of uniq) {
    const hit = peekCache<Quote>(`quote:${sym}:1d`);
    if (hit) out[sym] = hit;
    else stale.push(sym);
  }

  for (let i = 0; i < stale.length; i += concurrency) {
    const slice = stale.slice(i, i + concurrency);
    const res = await Promise.allSettled(slice.map((sym) => fetchQuoteCached(sym, '1d', ttlMs)));
    res.forEach((r, idx) => {
      if (r.status === 'fulfilled') out[slice[idx]] = r.value;
    });
  }
  return out;
}

const CANDLE_TTL: Record<Range, number> = {
  '1d': 25_000,
  '5d': 60_000,
  '1mo': 5 * 60_000,
  '6mo': 20 * 60_000,
  '1y': 20 * 60_000,
  '2y': 30 * 60_000,
  '5y': 60 * 60_000,
  max: 60 * 60_000,
};

export function fetchCandlesCached(
  symbol: string,
  range: Range,
  force = false,
): Promise<{ candles: Candle[]; prevClose: number; currency: string }> {
  const persist = range === '1y' || range === '5y' || range === 'max';
  return cached(`candles:${symbol}:${range}`, CANDLE_TTL[range], () => fetchCandles(symbol, range), {
    persist,
    maxStaleMs: 6 * 60 * 60_000,
    force,
  });
}

export function fetchSummaryCached(symbol: string, force = false): Promise<Summary> {
  return cached(`summary:${symbol}`, 30 * 60_000, () => fetchSummary(symbol), {
    persist: true,
    maxStaleMs: 12 * 60 * 60_000,
    force,
  });
}

export function fetchInsightsCached(symbol: string): Promise<Insights> {
  return cached(`insights:${symbol}`, 30 * 60_000, () => fetchInsights(symbol));
}

export function fetchRelatedCached(symbol: string): Promise<string[]> {
  return cached(`related:${symbol}`, 60 * 60_000, () => fetchRelated(symbol));
}

export function fetchNewsCached(query: string, region: 'IN' | 'US' = 'IN', limit = 15): Promise<NewsItem[]> {
  return cached(`news:${region}:${limit}:${query}`, 5 * 60_000, () => fetchNews(query, region, limit));
}

export function fetchScreenerCached(
  id: 'day_gainers' | 'day_losers' | 'most_actives',
  count = 10,
): Promise<Snapshot[]> {
  return cached(`screener:${id}:${count}`, 60_000, () => fetchScreener(id, count));
}
