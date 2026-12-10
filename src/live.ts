// Pure helpers for live prices from the StockPulse server's socket (no React Native imports, so
// they're unit-tested in tests/stream.test.ts). The socket itself is in src/stream.ts.
import type { Snapshot } from './api';

/** Wire format from server/index.ts. */
export type LiveTick = { p: number; c: number; cp: number; pc?: number; o?: number; h?: number; l?: number; v?: number; s: 'angel' | 'yahoo' };

/** Streamed prices are trusted over a polled (delayed) quote for this long. */
export const LIVE_FRESH_MS = 30_000;

export function fromWire(t: LiveTick): Partial<Snapshot> & { price: number; change: number; changePct: number } {
  return {
    price: t.p,
    change: t.c,
    changePct: t.cp,
    ...(t.pc ? { prevClose: t.pc } : {}),
    ...(t.o ? { open: t.o } : {}),
    ...(t.h ? { high: t.h } : {}),
    ...(t.l ? { low: t.l } : {}),
    ...(t.v ? { volume: t.v } : {}),
    source: t.s,
  };
}

/** Puts live prices onto snapshots the app already has; returns `prev` itself when nothing changes. */
export function applyLive(prev: Record<string, Snapshot>, ticks: Record<string, LiveTick>): Record<string, Snapshot> {
  let next: Record<string, Snapshot> | null = null;
  for (const [sym, t] of Object.entries(ticks)) {
    const cur = prev[sym];
    if (!cur || (cur.price === t.p && cur.changePct === t.cp && cur.source === t.s)) continue;
    next ??= { ...prev };
    next[sym] = { ...cur, ...fromWire(t) };
  }
  return next ?? prev;
}

/** ws(s)://host/stream?key=..&token=.. from the server's http(s) address. */
export function streamUrl(base: string, key: string, token: string | null): string {
  const u = base.replace(/^http/i, 'ws').replace(/\/+$/, '');
  const q = [key ? `key=${encodeURIComponent(key)}` : '', token ? `token=${encodeURIComponent(token)}` : ''].filter(Boolean).join('&');
  return `${u}/stream${q ? `?${q}` : ''}`;
}
