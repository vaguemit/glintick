// Angel One SmartAPI WebSocket 2.0 ("smart-stream") client: live ticks for NSE/BSE symbols.
// Protocol from Angel One's official SDKs (smartapi-python smartWebSocketV2.py, smartapi-javascript
// websocket2.0.js): headers Authorization / x-api-key / x-client-code / x-feed-token, a text "ping"
// heartbeat answered by "pong", JSON subscribe messages, little-endian binary ticks.
// We subscribe in QUOTE mode (2): 123-byte packets with LTP, volume, OHLC and previous close.
import { EventEmitter } from 'node:events';
import WebSocket from 'ws';

export const STREAM_URL = process.env.ANGEL_STREAM_URL || 'wss://smartapisocket.angelone.in/smart-stream';
export const EXCHANGE_TYPE = { NSE: 1, BSE: 3 } as const;
export const MODE_QUOTE = 2;
const ACTION = { unsubscribe: 0, subscribe: 1 } as const;
const HEARTBEAT_MS = 10_000;
const STALE_MS = 30_000;
// Angel One's per-connection token limit isn't in its SDKs; stay well inside common limits.
export const MAX_STREAM_TOKENS = Number(process.env.ANGEL_STREAM_MAX_TOKENS ?? 1000);

export type StreamCreds = { jwt: string; feedToken: string; apiKey: string; clientCode: string };
export type StreamKey = { exchangeType: number; token: string };

/** One tick, prices in the exchange's raw units (see `divisor` in parseTick). */
export type Tick = {
  mode: number;
  exchangeType: number;
  token: string;
  exchangeTime: number;
  ltp: number;
  volume?: number;
  avgPrice?: number;
  open?: number;
  high?: number;
  low?: number;
  /** Previous session's close. */
  close?: number;
};

const num = (b: Buffer, at: number) => Number(b.readBigInt64LE(at));

/**
 * Parses a binary tick. Prices arrive as integers; `divisor` converts them to rupees (100 when
 * they're in paise). Returns null for anything that isn't an LTP/QUOTE/SNAP_QUOTE packet.
 */
export function parseTick(b: Buffer, divisor = 100): Tick | null {
  if (b.length < 47) return null;
  const mode = b.readUInt8(0);
  if (mode < 1 || mode > 3) return null;
  const end = b.indexOf(0, 2);
  const token = b.toString('ascii', 2, end === -1 || end > 27 ? 27 : end);
  const t: Tick = {
    mode,
    exchangeType: b.readUInt8(1),
    token,
    exchangeTime: b.length >= 43 ? num(b, 35) : 0,
    // The JS SDK reads an LTP-mode price as int32 (47-byte packet); the Python SDK as int64 (51 bytes).
    ltp: (b.length >= 51 ? num(b, 43) : b.readInt32LE(43)) / divisor,
  };
  if (mode >= 2 && b.length >= 123) {
    t.avgPrice = num(b, 59) / divisor;
    t.volume = num(b, 67);
    t.open = num(b, 91) / divisor;
    t.high = num(b, 99) / divisor;
    t.low = num(b, 107) / divisor;
    t.close = num(b, 115) / divisor;
  }
  return t;
}

export const streamKeyId = (k: StreamKey) => `${k.exchangeType}:${k.token}`;

/** Subscribe or unsubscribe message for a set of tokens, grouped by exchange. */
export function streamMessage(action: 'subscribe' | 'unsubscribe', keys: StreamKey[], correlationID: string) {
  const byExchange = new Map<number, string[]>();
  for (const k of keys) byExchange.set(k.exchangeType, [...(byExchange.get(k.exchangeType) ?? []), k.token]);
  return JSON.stringify({
    correlationID,
    action: ACTION[action],
    params: { mode: MODE_QUOTE, tokenList: [...byExchange].map(([exchangeType, tokens]) => ({ exchangeType, tokens })) },
  });
}

/** What to send to move from the current subscription to the wanted one. */
export function diffKeys(current: Map<string, StreamKey>, wanted: StreamKey[]) {
  const want = new Map(wanted.slice(0, MAX_STREAM_TOKENS).map((k) => [streamKeyId(k), k]));
  return {
    add: [...want].filter(([id]) => !current.has(id)).map(([, k]) => k),
    remove: [...current].filter(([id]) => !want.has(id)).map(([, k]) => k),
    next: want,
  };
}

export type StreamStatus = { connected: boolean; tokens: number; lastTickAt: number; reconnects: number; error: string | null };

/**
 * Keeps one connection open while there's anything to watch, re-subscribes after reconnects, and
 * emits 'tick' (Tick). Reconnects with backoff (1 s doubling to 30 s), and if no message arrives for
 * 30 s. Every few failures it asks for fresh credentials in case the session expired.
 */
export class AngelStream extends EventEmitter {
  private creds: (fresh: boolean) => Promise<StreamCreds>;
  private url: string;
  private divisor: () => number;
  private ws: WebSocket | null = null;
  private subscribed = new Map<string, StreamKey>();
  private wanted: StreamKey[] = [];
  private beat: NodeJS.Timeout | null = null;
  private retry: NodeJS.Timeout | null = null;
  private backoff = 1000;
  private failures = 0;
  private lastMessageAt = 0;
  private stopped = false;
  private seq = 0;
  readonly state: StreamStatus = { connected: false, tokens: 0, lastTickAt: 0, reconnects: 0, error: null };

  constructor(creds: (fresh: boolean) => Promise<StreamCreds>, opts: { url?: string; divisor?: () => number } = {}) {
    super();
    this.creds = creds;
    this.url = opts.url ?? STREAM_URL;
    this.divisor = opts.divisor ?? (() => 100);
  }

  /** The full set of tokens to watch. Connects when non-empty, disconnects when empty. */
  setKeys(keys: StreamKey[]) {
    this.wanted = keys;
    if (!keys.length) return this.close();
    if (!this.ws && !this.retry) return void this.connect();
    if (this.ws?.readyState === WebSocket.OPEN) this.sync();
  }

  stop() {
    this.stopped = true;
    this.close();
  }

  private close() {
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
    this.clearBeat();
    const ws = this.ws;
    this.ws = null;
    this.subscribed.clear();
    this.state.connected = false;
    this.state.tokens = 0;
    ws?.removeAllListeners();
    ws?.on('error', () => undefined);
    ws?.terminate();
  }

  private async connect() {
    if (this.stopped || this.ws) return;
    let c: StreamCreds;
    try {
      c = await this.creds(this.failures > 0 && this.failures % 3 === 0);
    } catch (e) {
      this.fail((e as Error).message);
      return;
    }
    if (this.stopped || this.ws || !this.wanted.length) return;
    const ws = new WebSocket(this.url, {
      // As in Angel One's SDKs: the login JWT with its "Bearer " prefix.
      headers: { Authorization: /^Bearer /i.test(c.jwt) ? c.jwt : `Bearer ${c.jwt}`, 'x-api-key': c.apiKey, 'x-client-code': c.clientCode, 'x-feed-token': c.feedToken },
      handshakeTimeout: 10_000,
    });
    this.ws = ws;
    ws.on('open', () => {
      this.state.connected = true;
      this.state.error = null;
      this.backoff = 1000;
      this.failures = 0;
      this.lastMessageAt = Date.now();
      this.subscribed.clear();
      this.sync();
      this.beat = setInterval(() => {
        if (Date.now() - this.lastMessageAt > STALE_MS) return this.fail('no data for 30 s');
        if (ws.readyState === WebSocket.OPEN) ws.send('ping');
      }, HEARTBEAT_MS);
    });
    ws.on('message', (data, isBinary) => {
      this.lastMessageAt = Date.now();
      if (!isBinary) {
        const text = data.toString();
        if (text !== 'pong') this.state.error = text.slice(0, 200); // server error replies are text
        return;
      }
      const tick = parseTick(Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer), this.divisor());
      if (!tick) return;
      this.state.lastTickAt = this.lastMessageAt;
      this.emit('tick', tick);
    });
    ws.on('unexpected-response', (_req, res) => this.fail(`stream refused: HTTP ${res.statusCode}`));
    ws.on('error', (e) => this.fail(e.message));
    ws.on('close', (code) => {
      if (this.ws === ws) this.fail(`stream closed (${code})`);
    });
  }

  private sync() {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    const { add, remove, next } = diffKeys(this.subscribed, this.wanted);
    if (remove.length) ws.send(streamMessage('unsubscribe', remove, this.correlation()));
    if (add.length) ws.send(streamMessage('subscribe', add, this.correlation()));
    this.subscribed = next;
    this.state.tokens = next.size;
  }

  private correlation() {
    return `sp${(++this.seq).toString(36).padStart(8, '0')}`.slice(-10);
  }

  private clearBeat() {
    if (this.beat) clearInterval(this.beat);
    this.beat = null;
  }

  private fail(reason: string) {
    this.state.error = reason;
    this.failures++;
    const hadSocket = Boolean(this.ws);
    this.close();
    if (this.stopped || !this.wanted.length) return;
    if (hadSocket) this.state.reconnects++;
    const wait = this.backoff;
    this.backoff = Math.min(this.backoff * 2, 30_000);
    this.retry = setTimeout(() => {
      this.retry = null;
      this.connect();
    }, wait);
  }
}
