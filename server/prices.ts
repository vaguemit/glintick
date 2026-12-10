// Live prices for Indian symbols from the Angel One stream, keyed by our symbols (RELIANCE.NS,
// ^NSEI ...). Converts Angel's integer prices to rupees: its SDKs don't say whether they're in
// paise, so the first ticks on each exchange are compared with a known price (Yahoo's) to decide.
import { EventEmitter } from 'node:events';
import { EXCHANGE_TYPE, streamKeyId, type AngelStream, type StreamKey, type Tick } from './angelStream.ts';

export type LiveQuote = {
  price: number;
  change: number;
  changePct: number;
  prevClose?: number;
  open?: number;
  high?: number;
  low?: number;
  volume?: number;
  /** When we received it (ms). */
  at: number;
};

/** 100 if the raw integer is in paise, 1 if already rupees: whichever lands nearer the reference. */
export function chooseDivisor(raw: number, reference: number | undefined): number | null {
  if (!reference || !(reference > 0) || !(raw > 0)) return null;
  const off = (d: number) => Math.abs(Math.log(raw / d / reference));
  return off(100) <= off(1) ? 100 : 1;
}

/** A tick in rupees, with change against the previous close. */
export function toLiveQuote(t: Tick, divisor: number, at: number): LiveQuote {
  const price = t.ltp / divisor;
  const prevClose = t.close ? t.close / divisor : undefined;
  const change = prevClose ? price - prevClose : 0;
  return {
    price,
    change,
    changePct: prevClose ? (change / prevClose) * 100 : 0,
    prevClose,
    open: t.open ? t.open / divisor : undefined,
    high: t.high ? t.high / divisor : undefined,
    low: t.low ? t.low / divisor : undefined,
    volume: t.volume,
    at,
  };
}

type Resolve = (sym: string) => Promise<{ exchange: 'NSE' | 'BSE'; token: string } | null>;

export class PriceHub extends EventEmitter {
  private stream: AngelStream;
  private resolve: Resolve;
  private reference: (sym: string) => number | undefined;
  private keyOf = new Map<string, StreamKey | null>();
  private symbolOf = new Map<string, string>();
  private live = new Map<string, LiveQuote>();
  private divisors = new Map<number, number>();
  private watching: string[] = [];

  constructor(stream: AngelStream, resolve: Resolve, reference: (sym: string) => number | undefined) {
    super();
    this.stream = stream;
    this.resolve = resolve;
    this.reference = reference;
    // Raw integers come in (the stream's divisor is 1); this class converts them.
    stream.on('tick', (t: Tick) => this.onTick(t));
  }

  get connected() {
    return this.stream.state.connected;
  }

  status() {
    return { ...this.stream.state, symbols: this.watching.length, units: Object.fromEntries(this.divisors) };
  }

  /** Watch exactly these symbols (non-Indian ones are ignored by the caller). */
  async watch(symbols: string[]) {
    const uniq = [...new Set(symbols)].sort();
    if (uniq.join() === this.watching.join()) return;
    this.watching = uniq;
    await Promise.all(
      uniq
        .filter((s) => !this.keyOf.has(s))
        .map(async (s) => {
          const r = await this.resolve(s).catch(() => null);
          const key = r ? { exchangeType: EXCHANGE_TYPE[r.exchange], token: r.token } : null;
          this.keyOf.set(s, key);
          if (key) this.symbolOf.set(streamKeyId(key), s);
        }),
    );
    if (uniq.join() !== this.watching.join()) return; // a newer call took over
    this.stream.setKeys(uniq.map((s) => this.keyOf.get(s)).filter((k): k is StreamKey => Boolean(k)));
  }

  /** Latest streamed quote if it's recent enough. */
  get(sym: string, maxAgeMs = 15_000): LiveQuote | undefined {
    const q = this.live.get(sym);
    return q && Date.now() - q.at <= maxAgeMs && this.connected ? q : undefined;
  }

  private onTick(t: Tick) {
    const sym = this.symbolOf.get(`${t.exchangeType}:${t.token}`);
    if (!sym) return;
    let d = this.divisors.get(t.exchangeType);
    if (!d) {
      const picked = chooseDivisor(t.ltp, this.reference(sym));
      if (!picked) return; // wait until there's a known price to compare with
      d = picked;
      this.divisors.set(t.exchangeType, d);
    }
    const q = toLiveQuote(t, d, Date.now());
    this.live.set(sym, q);
    this.emit('quote', sym, q);
  }
}
