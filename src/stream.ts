// Live NSE/BSE prices pushed from the StockPulse server (which streams them from Angel One).
// One socket for the whole app: screens register the symbols they show under an owner name, and
// the socket subscribes to the union. Closed while the app is in the background, reopened when it
// returns; reconnects with backoff. Without a streaming server everything falls back to polling.
import { AppState } from 'react-native';
import type { Snapshot } from './api';
import { currentAuthToken } from './server';
import { LIVE_FRESH_MS, applyLive, fromWire, streamUrl, type LiveTick } from './live';

export { LIVE_FRESH_MS, applyLive, fromWire, streamUrl, type LiveTick };
type Listener = (ticks: Record<string, LiveTick>) => void;

class LiveStream {
  connected = false;
  private ws: WebSocket | null = null;
  private cfg: { url: string; key: string } | null = null;
  private owners = new Map<string, string[]>();
  private listeners = new Set<Listener>();
  private latest = new Map<string, { at: number; tick: LiveTick }>();
  private sent = '';
  private retry: ReturnType<typeof setTimeout> | null = null;
  private backoff = 1000;
  private foreground = AppState.currentState !== 'background';

  constructor() {
    AppState.addEventListener('change', (s) => {
      this.foreground = s === 'active';
      if (this.foreground) this.open();
      else this.close();
    });
  }

  /** Server address to stream from, or null to stop (no server, or it can't stream). */
  configure(cfg: { url: string; key: string } | null) {
    const same = JSON.stringify(cfg) === JSON.stringify(this.cfg);
    this.cfg = cfg;
    if (!cfg) return this.close();
    if (!same) this.close();
    this.open();
  }

  /** The symbols one screen wants; the socket follows the union of all screens. */
  setSymbols(owner: string, symbols: string[]) {
    if (symbols.length) this.owners.set(owner, symbols);
    else this.owners.delete(owner);
    this.sendSubscription();
  }

  onTicks(fn: Listener) {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  /** The latest streamed fields for a symbol, if recent. */
  fresh(sym: string) {
    const hit = this.latest.get(sym);
    return hit && Date.now() - hit.at < LIVE_FRESH_MS ? fromWire(hit.tick) : undefined;
  }

  /** Re-applies recent live prices on top of freshly polled (possibly delayed) snapshots. */
  overlay(snaps: Record<string, Snapshot>): Record<string, Snapshot> {
    const recent: Record<string, LiveTick> = {};
    const now = Date.now();
    for (const sym of Object.keys(snaps)) {
      const hit = this.latest.get(sym);
      if (hit && now - hit.at < LIVE_FRESH_MS) recent[sym] = hit.tick;
    }
    return applyLive(snaps, recent);
  }

  private symbols() {
    return [...new Set([...this.owners.values()].flat())].sort().slice(0, 100);
  }

  private async open() {
    if (!this.cfg || !this.foreground || this.ws || this.retry) return;
    const cfg = this.cfg;
    const token = await currentAuthToken();
    if (this.cfg !== cfg || this.ws) return;
    let ws: WebSocket;
    try {
      ws = new WebSocket(streamUrl(cfg.url, cfg.key, token));
    } catch {
      return this.reconnectLater();
    }
    this.ws = ws;
    this.sent = '';
    ws.onopen = () => {
      this.connected = true;
      this.backoff = 1000;
      this.sendSubscription();
    };
    ws.onmessage = (e) => {
      let msg: { type?: string; data?: Record<string, LiveTick> };
      try {
        msg = JSON.parse(String(e.data));
      } catch {
        return;
      }
      if (msg.type !== 'quotes' || !msg.data) return;
      const at = Date.now();
      for (const [sym, tick] of Object.entries(msg.data)) this.latest.set(sym, { at, tick });
      for (const fn of this.listeners) fn(msg.data);
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.connected = false;
      this.reconnectLater();
    };
    ws.onerror = () => undefined; // onclose follows
  }

  private close() {
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
    const ws = this.ws;
    this.ws = null;
    this.connected = false;
    if (ws) {
      ws.onclose = null;
      ws.close();
    }
  }

  private reconnectLater() {
    if (!this.cfg || !this.foreground || this.retry) return;
    const wait = this.backoff;
    this.backoff = Math.min(this.backoff * 2, 30_000);
    this.retry = setTimeout(() => {
      this.retry = null;
      this.open();
    }, wait);
  }

  private sendSubscription() {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    const symbols = this.symbols();
    const key = symbols.join(',');
    if (key === this.sent) return;
    this.sent = key;
    ws.send(JSON.stringify({ type: 'subscribe', symbols }));
  }
}

export const liveStream = new LiveStream();
