// Confluence data for the app's screens (the stock panel and the terminal): the injected data
// access, plus hooks that load a reading, its 180-session history and the cited narrative.
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Candle } from './api';
import { cached, fetchCandlesCached, fetchNewsCached, fetchSnapshotsCached, fetchSummaryCached } from './cache';
import { SERVER_HISTORY_INDICES } from './market';
import { buildConfluence } from './confluence/build';
import { loadConfluenceHistory, type ConfluenceHistory } from './confluence/history';
import { ruleNarrative, type Narrative } from './confluence/narrative';
import type { ConfluenceIO, ConfluenceResult } from './confluence/types';
import { fetchAiNarrative, fetchIndexHistory, indexHistoryAvailable } from './server';

const SERVER_INDICES = new Set<string>(SERVER_HISTORY_INDICES);

/**
 * NSE indices come from the Glintick server (Investing.com history) when one is reachable, which
 * fills gaps Yahoo has (NIFTY FIN SERVICE has a single day there); everything else, and any
 * failure, uses Yahoo. Results are kept for an hour.
 */
async function candlesFor(symbol: string, range: '1y' | '2y'): Promise<Candle[]> {
  if (SERVER_INDICES.has(symbol) && indexHistoryAvailable()) {
    try {
      const years = range === '1y' ? 1 : 2;
      const got = await cached(`idxhist:${symbol}:${years}`, 60 * 60_000, () => fetchIndexHistory(symbol, years));
      if (got.length > 60) return got;
    } catch {
      /* fall back to Yahoo */
    }
  }
  return (await fetchCandlesCached(symbol, range)).candles;
}

export const confluenceIO: ConfluenceIO = {
  quotes: (symbols) => fetchSnapshotsCached(symbols),
  daily: (symbol) => candlesFor(symbol, '1y'),
  history: (symbol) => candlesFor(symbol, '2y'),
  news: async (query, region) => (await fetchNewsCached(query, region, 15)).map((n) => ({ title: n.title, source: n.source, link: n.link, time: n.time })),
  sector: async (symbol) => {
    try {
      return (await fetchSummaryCached(symbol)).profile?.sector;
    } catch {
      return undefined;
    }
  },
};

type Loaded<T> = { key: string; status: 'done' | 'error'; value?: T; error?: string };
export type LoadState<T> = { status: 'idle' | 'loading' | 'done' | 'error'; value?: T; error?: string };

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Loads `run()` whenever `key` changes (null = don't load). Results are keyed, so stale ones never show. */
function useKeyedLoad<T>(key: string | null, run: () => Promise<T>): LoadState<T> {
  const [loaded, setLoaded] = useState<Loaded<T> | null>(null);
  useEffect(() => {
    if (key == null) return;
    let live = true;
    run()
      .then((value) => live && setLoaded({ key, status: 'done', value }))
      .catch((e: unknown) => live && setLoaded({ key, status: 'error', error: message(e) }));
    return () => {
      live = false;
    };
    // `run` closes over the same inputs as `key`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  if (key == null) return { status: 'idle' };
  return loaded && loaded.key === key ? loaded : { status: 'loading' };
}

/** Today's five-stream reading. `reload()` fetches again. */
export function useConfluence(symbol: string) {
  const [attempt, setAttempt] = useState(0);
  const state = useKeyedLoad<ConfluenceResult>(symbol ? `${symbol}#${attempt}` : null, () => buildConfluence(symbol, confluenceIO, { simulate: true, backtest: true }));
  const reload = useCallback(() => setAttempt((n) => n + 1), []);
  return { ...state, reload };
}

/** The price-based score over the last 180 sessions; loads only while `enabled`. */
export function useConfluenceHistory(symbol: string, enabled: boolean) {
  return useKeyedLoad<ConfluenceHistory>(enabled && symbol ? `${symbol}#history` : null, () => loadConfluenceHistory(symbol, confluenceIO, { sessions: 180 }));
}

/** The rules-based narrative at once; an AI-written one (checked on the server) on request. */
export function useNarrative(result: ConfluenceResult | undefined, history: ConfluenceHistory | undefined, aiAvailable: boolean) {
  const rules = useMemo<Narrative | null>(() => (result ? ruleNarrative(result, history ?? null) : null), [result, history]);
  const factsKey = rules ? `${result?.symbol}|${rules.facts.map((f) => f.text).join('\n')}` : '';
  const [ai, setAi] = useState<{ key: string; status: 'loading' | 'done' | 'error'; narrative?: Narrative; error?: string } | null>(null);
  const current = ai && ai.key === factsKey ? ai : null;

  const writeAi = useCallback(async () => {
    if (!rules || !result || !aiAvailable) return;
    const key = factsKey;
    setAi({ key, status: 'loading' });
    try {
      const r = await fetchAiNarrative(result.symbol, result.name, rules.facts);
      setAi({ key, status: 'done', narrative: { sentences: r.sentences, facts: rules.facts, method: 'llm', model: r.model } });
    } catch (e) {
      setAi({ key, status: 'error', error: message(e) });
    }
  }, [rules, result, aiAvailable, factsKey]);

  return {
    narrative: current?.status === 'done' && current.narrative ? current.narrative : rules,
    aiStatus: current?.status ?? 'idle',
    aiError: current?.status === 'error' ? current.error : undefined,
    writeAi,
    showRules: () => setAi(null),
  };
}

