// Live NSE/BSE quotes from Angel One SmartAPI (free for Angel One account holders).
// Routes and headers follow Angel One's official smartapi-javascript SDK (config/api.js).
// Logs in unattended with client code + MPIN + the TOTP secret from the SmartAPI 2FA setup,
// re-logs in when the session expires, and polls the batch Quote endpoint.
import { createHmac } from 'node:crypto';
import type { Snapshot } from '../src/api.ts';

// ANGEL_API_ROOT exists only to point the server at a local stand-in during testing.
const ROOT = process.env.ANGEL_API_ROOT || 'https://apiconnect.angelone.in';
const LOGIN = '/rest/auth/angelbroking/user/v1/loginByPassword';
const QUOTE = '/rest/secure/angelbroking/market/v1/quote';
const SEARCH = '/rest/secure/angelbroking/order/v1/searchScrip';

export type AngelConfig = { apiKey: string; clientCode: string; mpin: string; totpSecret: string };

// Index tokens Angel One publishes for the main Indian indices.
const INDEX_TOKENS: Record<string, { exchange: 'NSE' | 'BSE'; token: string }> = {
  '^NSEI': { exchange: 'NSE', token: '99926000' },
  '^NSEBANK': { exchange: 'NSE', token: '99926009' },
  '^BSESN': { exchange: 'BSE', token: '99919000' },
};

/** RFC 6238 TOTP (SHA-1, 30 s, 6 digits) from a base32 secret. */
export function totp(secretBase32: string, now = Date.now()): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const clean = secretBase32.replace(/[\s=-]/g, '').toUpperCase();
  let bits = '';
  for (const ch of clean) {
    const v = alphabet.indexOf(ch);
    if (v < 0) throw new Error('TOTP secret is not base32');
    bits += v.toString(2).padStart(5, '0');
  }
  const key = Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(now / 1000 / 30)));
  const h = createHmac('sha1', key).update(counter).digest();
  const off = h[h.length - 1] & 0xf;
  const code = ((h.readUInt32BE(off) & 0x7fffffff) % 1_000_000).toString();
  return code.padStart(6, '0');
}

export const isIndianSymbol = (sym: string) => /\.(NS|BO)$/.test(sym) || sym in INDEX_TOKENS;

export class AngelFeed {
  private jwt: string | null = null;
  private feedToken: string | null = null;
  private loggingIn: Promise<void> | null = null;
  private tokens = new Map<string, { exchange: 'NSE' | 'BSE'; token: string } | null>();
  lastError = '';

  private cfg: AngelConfig;
  constructor(cfg: AngelConfig) {
    this.cfg = cfg;
  }

  private headers(auth: boolean): Record<string, string> {
    const h: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'X-UserType': 'USER',
      'X-SourceID': 'WEB',
      'X-ClientLocalIP': '127.0.0.1',
      'X-ClientPublicIP': '127.0.0.1',
      'X-MACAddress': '00:00:00:00:00:00',
      'X-PrivateKey': this.cfg.apiKey,
    };
    if (auth && this.jwt) h.Authorization = `Bearer ${this.jwt}`;
    return h;
  }

  private async login() {
    if (this.loggingIn) return this.loggingIn;
    this.loggingIn = (async () => {
      const res = await fetch(ROOT + LOGIN, {
        method: 'POST',
        headers: this.headers(false),
        body: JSON.stringify({ clientcode: this.cfg.clientCode, password: this.cfg.mpin, totp: totp(this.cfg.totpSecret) }),
      });
      const json: any = await res.json().catch(() => ({}));
      if (!json?.status || !json?.data?.jwtToken) throw new Error(`Angel login failed: ${json?.message ?? res.status}`);
      this.jwt = json.data.jwtToken;
      this.feedToken = json.data.feedToken ?? null;
    })();
    try {
      await this.loggingIn;
    } finally {
      this.loggingIn = null;
    }
  }

  private async post(path: string, body: unknown, retry = true): Promise<any> {
    if (!this.jwt) await this.login();
    const res = await fetch(ROOT + path, { method: 'POST', headers: this.headers(true), body: JSON.stringify(body) });
    const json: any = await res.json().catch(() => ({}));
    const expired = res.status === 401 || res.status === 403 || json?.errorcode === 'AG8001' || json?.errorCode === 'AG8001' || /invalid token/i.test(json?.message ?? '');
    if (expired && retry) {
      this.jwt = null;
      return this.post(path, body, false);
    }
    if (!json?.status) throw new Error(json?.message || `HTTP ${res.status}`);
    return json.data;
  }

  /** RELIANCE.NS -> { NSE, "2885" } via searchScrip, cached for the life of the process. */
  /** Credentials for the live price stream (logs in first if needed; `fresh` forces a new session). */
  async streamCredentials(fresh = false): Promise<{ jwt: string; feedToken: string; apiKey: string; clientCode: string }> {
    if (fresh) this.jwt = null;
    if (!this.jwt || !this.feedToken) await this.login();
    if (!this.jwt || !this.feedToken) throw new Error('Angel login gave no feed token');
    return { jwt: this.jwt, feedToken: this.feedToken, apiKey: this.cfg.apiKey, clientCode: this.cfg.clientCode };
  }

  /** Angel One's exchange and token for a symbol (cached), or null if it isn't listed. */
  async tokenOf(sym: string) {
    return this.tokenFor(sym);
  }

  private async tokenFor(sym: string) {
    if (INDEX_TOKENS[sym]) return INDEX_TOKENS[sym];
    if (this.tokens.has(sym)) return this.tokens.get(sym)!;
    const exchange: 'NSE' | 'BSE' = sym.endsWith('.BO') ? 'BSE' : 'NSE';
    const name = sym.replace(/\.(NS|BO)$/, '');
    let found: { exchange: 'NSE' | 'BSE'; token: string } | null = null;
    try {
      const rows: any[] = (await this.post(SEARCH, { exchange, searchscrip: name })) ?? [];
      const want = exchange === 'NSE' ? `${name}-EQ` : name;
      const hit = rows.find((r) => r.tradingsymbol === want) ?? rows.find((r) => String(r.tradingsymbol).startsWith(name));
      if (hit?.symboltoken) found = { exchange, token: String(hit.symboltoken) };
    } catch (e) {
      this.lastError = (e as Error).message;
    }
    this.tokens.set(sym, found);
    return found;
  }

  /** Live quotes for Indian symbols. Symbols it can't map are left out (caller falls back to Yahoo). */
  async quotes(symbols: string[]): Promise<Record<string, Partial<Snapshot> & { price: number; source: 'angel' }>> {
    const out: Record<string, Partial<Snapshot> & { price: number; source: 'angel' }> = {};
    const mapped: { sym: string; exchange: 'NSE' | 'BSE'; token: string }[] = [];
    for (const sym of symbols.filter(isIndianSymbol)) {
      const t = await this.tokenFor(sym);
      if (t) mapped.push({ sym, ...t });
    }
    for (let i = 0; i < mapped.length; i += 50) {
      const chunk = mapped.slice(i, i + 50);
      const exchangeTokens: Record<string, string[]> = {};
      for (const m of chunk) (exchangeTokens[m.exchange] ??= []).push(m.token);
      try {
        const data = await this.post(QUOTE, { mode: 'FULL', exchangeTokens });
        for (const q of data?.fetched ?? []) {
          const m = chunk.find((c) => c.token === String(q.symbolToken) && c.exchange === q.exchange);
          if (!m || typeof q.ltp !== 'number') continue;
          out[m.sym] = {
            symbol: m.sym,
            price: q.ltp,
            open: q.open,
            high: q.high,
            low: q.low,
            prevClose: q.close,
            change: q.netChange ?? q.ltp - q.close,
            changePct: q.percentChange ?? ((q.ltp - q.close) / q.close) * 100,
            volume: q.tradeVolume,
            wk52High: q['52WeekHigh'],
            wk52Low: q['52WeekLow'],
            time: Date.parse(q.exchFeedTime) || Date.now(),
            source: 'angel',
          };
        }
        this.lastError = '';
      } catch (e) {
        this.lastError = (e as Error).message;
      }
    }
    return out;
  }
}
