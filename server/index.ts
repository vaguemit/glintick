// Glintick server: instant alerts with push notifications, live NSE/BSE quotes (Angel One),
// AI "why is it moving" briefings (free Groq model), and a CORS proxy for the web preview.
// Run: npm run server   (reads server/.env; see server/.env.example)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FileDeviceStore, mergeIncomingAlerts, pushTokensOf, withPushToken, type Device } from './store.ts';
import { SupabaseAuth, bearer, type AuthUser } from './auth.ts';
import { WebSocketServer, type WebSocket } from 'ws';
import { AngelStream } from './angelStream.ts';
import { PriceHub, type LiveQuote } from './prices.ts';
import { sendPush, type PushMessage } from './push.ts';
import { RateLimiter, clientKey } from './ratelimit.ts';
import { installYahooCookieJar } from './yahoo.ts';

const here = path.dirname(fileURLToPath(import.meta.url));

// ---------------------------------------------------------------- env
function loadEnv(file: string) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}
loadEnv(path.join(here, '.env'));

installYahooCookieJar();

const { fetchCandles, fetchNews, fetchSnapshots, fetchSummary } = await import('../src/api.ts');
const { evaluateAlert, alertNeedsCandles, describe } = await import('../src/alertsEngine.ts');
const { AngelFeed, isIndianSymbol } = await import('./angel.ts');
const { aiBriefing, aiEnabled } = await import('./briefing.ts');
const { aiNarrative, parseFacts } = await import('./narrative.ts');
const { INVESTING_IDS, equityPanditHistory, investingHistory } = await import('./history-sources.ts');
const { compareCloses } = await import('../src/dataCheck.ts');
type Alert = import('../src/alertsEngine.ts').Alert;
type Snapshot = import('../src/api.ts').Snapshot;
type Candle = import('../src/api.ts').Candle;

const PORT = Number(process.env.PORT ?? 8787);
const SERVER_KEY = process.env.SERVER_KEY ?? '';
const TICK_MS = Math.max(2000, Number(process.env.ALERT_INTERVAL_MS ?? 5000));
const DATA_FILE = process.env.DATA_FILE || path.join(here, 'data.json');
// Scaling switches (docs/SCALING.md). Run exactly one process with RUN_ALERTS on, or alerts fire twice.
const RUN_ALERTS = process.env.RUN_ALERTS !== 'false';
// The open proxy only exists for the browser preview; turn it off on a public server.
const WEB_PROXY = process.env.WEB_PROXY !== 'off';
// Behind a load balancer or reverse proxy, trust X-Forwarded-For for the client address.
const TRUST_PROXY = process.env.TRUST_PROXY === 'true';
// Accounts: with the project's URL set, the server accepts the app's Supabase sign-in token and
// keeps each account's triggers and phones together (route /me). REQUIRE_LOGIN closes everything
// else to signed-out callers, which is what a public server should do.
const SUPABASE_URL = (process.env.SUPABASE_URL ?? '').trim();
const auth = /^https:\/\//.test(SUPABASE_URL) ? new SupabaseAuth({ url: SUPABASE_URL, apiKey: process.env.SUPABASE_PUBLISHABLE_KEY }) : null;
const REQUIRE_LOGIN = process.env.REQUIRE_LOGIN === 'true';
if (REQUIRE_LOGIN && !auth) throw new Error('REQUIRE_LOGIN=true needs SUPABASE_URL (and SUPABASE_PUBLISHABLE_KEY) in server/.env');
const userKey = (u: AuthUser) => `u:${u.id}`;

const angel =
  process.env.ANGEL_API_KEY && process.env.ANGEL_CLIENT_CODE && process.env.ANGEL_MPIN && process.env.ANGEL_TOTP_SECRET
    ? new AngelFeed({ apiKey: process.env.ANGEL_API_KEY, clientCode: process.env.ANGEL_CLIENT_CODE, mpin: process.env.ANGEL_MPIN, totpSecret: process.env.ANGEL_TOTP_SECRET })
    : null;

// Live ticks for Indian symbols over Angel One's WebSocket (when Angel One is configured).
// Snapshot cache: Yahoo's descriptive fields for 60 s; Yahoo prices for non-streamed symbols for 4 s,
// so a 1-second alert loop doesn't turn into a request per second.
const snapCache = new Map<string, { at: number; snap: Snapshot }>();
async function snapshotsCached(symbols: string[], maxAgeMs: number): Promise<Record<string, Snapshot>> {
  const now = Date.now();
  const out: Record<string, Snapshot> = {};
  const need: string[] = [];
  for (const s of new Set(symbols)) {
    const hit = snapCache.get(s);
    if (hit && now - hit.at <= maxAgeMs) out[s] = hit.snap;
    else need.push(s);
  }
  if (need.length) {
    const fresh = await fetchSnapshots(need).catch(() => ({} as Record<string, Snapshot>));
    for (const [k, v] of Object.entries(fresh)) {
      snapCache.set(k, { at: now, snap: v });
      out[k] = v;
    }
  }
  if (snapCache.size > 20_000) for (const [k, v] of snapCache) if (now - v.at > 120_000) snapCache.delete(k);
  return out;
}

const stream = angel ? new AngelStream((fresh) => angel.streamCredentials(fresh), { divisor: () => 1 }) : null;
const hub = angel && stream ? new PriceHub(stream, (s) => angel.tokenOf(s), (s) => snapCache.get(s)?.snap.price) : null;
const STREAM_TICK_MS = 1000;

// ---------------------------------------------------------------- storage
const store = new FileDeviceStore(DATA_FILE);

// ---------------------------------------------------------------- limits (per client, per minute)
const limits = {
  briefing: new RateLimiter(6, 6), // AI summaries share one Groq quota
  quotes: new RateLimiter(120, 30),
  devices: new RateLimiter(30, 10),
  stream: new RateLimiter(30, 10), // subscribe messages on the app socket
  history: new RateLimiter(60, 20), // index history (cached a day, so mostly served from disk)
};

// ---------------------------------------------------------------- quotes
type LiveSnap = Snapshot & { source: 'angel' | 'yahoo' };

const streamFields = (q: LiveQuote): Partial<Snapshot> & { price: number } => ({
  price: q.price,
  change: q.change,
  changePct: q.changePct,
  ...(q.prevClose ? { prevClose: q.prevClose } : {}),
  ...(q.open ? { open: q.open } : {}),
  ...(q.high ? { high: q.high } : {}),
  ...(q.low ? { low: q.low } : {}),
  ...(q.volume ? { volume: q.volume } : {}),
});

/**
 * Indian symbols: the live stream when it has a recent tick, else Angel One's quote API.
 * Everything else, and any gaps, from Yahoo (briefly cached).
 */
async function liveQuotes(symbols: string[]): Promise<Record<string, LiveSnap>> {
  const uniq = [...new Set(symbols)].filter(Boolean);
  const out: Record<string, LiveSnap> = {};
  const streamed: Record<string, Partial<Snapshot> & { price: number }> = {};
  if (hub) for (const s of uniq) if (isIndianSymbol(s)) {
    const q = hub.get(s);
    if (q) streamed[s] = streamFields(q);
  }
  const needRest = angel ? uniq.filter((s) => isIndianSymbol(s) && !(s in streamed)) : [];
  const rest: Record<string, Partial<Snapshot> & { price: number }> = needRest.length ? await angel!.quotes(needRest).catch(() => ({})) : {};
  const live = { ...rest, ...streamed };
  // Yahoo carries the descriptive fields; Angel overrides the price fields where it has them.
  const base = Object.keys(live).length ? await snapshotsCached(Object.keys(live), 60_000) : {};
  for (const [sym, q] of Object.entries(live)) {
    const b = base[sym];
    out[sym] = { ...(b ?? { symbol: sym, name: sym, exchange: '', currency: 'INR', type: '', marketState: '', time: Date.now() }), ...q, source: 'angel' } as LiveSnap;
  }
  const others = uniq.filter((s) => !(s in out));
  const yahoo = others.length ? await snapshotsCached(others, 4_000) : {};
  for (const [sym, q] of Object.entries(yahoo)) out[sym] = { ...q, source: 'yahoo' };
  return out;
}

const candleCache = new Map<string, { at: number; candles: Candle[] }>();
async function dailyCandles(sym: string) {
  const hit = candleCache.get(sym);
  if (hit && Date.now() - hit.at < 30 * 60_000) return hit.candles;
  const { candles } = await fetchCandles(sym, '1y');
  candleCache.set(sym, { at: Date.now(), candles });
  return candles;
}

// ---------------------------------------------------------------- live stream subscriptions
// The stream watches Indian symbols that have triggers or are open on a phone's screen.
const appClients = new Set<AppClient>();
const subscribers = new Map<string, Set<AppClient>>();
let alertSymbols: string[] = [];
let refreshTimer: NodeJS.Timeout | null = null;
function refreshStream() {
  if (!hub || refreshTimer) return;
  refreshTimer = setTimeout(async () => {
    refreshTimer = null;
    const syms = [...new Set([...alertSymbols, ...subscribers.keys()])].filter(isIndianSymbol);
    await snapshotsCached(syms, 60_000).catch(() => undefined); // reference prices for unit detection
    await hub.watch(syms).catch((e) => console.warn('stream watch failed', (e as Error).message));
  }, 300);
}

// ---------------------------------------------------------------- alert loop
// Every ALERT_INTERVAL_MS normally; every second while the live stream is connected, since
// streamed prices come from memory and Yahoo prices are cached.
const isLive = (a: Alert) => a.active || !!a.repeatMinutes;
let lastTick = { at: 0, symbols: 0, fired: 0, ms: 0 };
let ticking = false;
let lastRunAt = 0;
async function tick(force = false) {
  if (ticking || !RUN_ALERTS) return;
  if (!force && !hub?.connected && Date.now() - lastRunAt < TICK_MS - 50) return;
  ticking = true;
  lastRunAt = Date.now();
  const t0 = Date.now();
  try {
    const devices = await store.withActiveAlerts();
    const active = devices.flatMap(([, d]) => d.alerts.filter(isLive));
    const symbols = [...new Set(active.map((a) => a.symbol))];
    if (symbols.join() !== alertSymbols.join()) {
      alertSymbols = symbols;
      refreshStream();
    }
    if (!symbols.length) return;
    // One quote fetch per symbol, however many users watch it.
    const quotes = await liveQuotes(symbols);
    const techSyms = [...new Set(active.filter(alertNeedsCandles).map((a) => a.symbol))];
    const candles: Record<string, Candle[]> = {};
    await Promise.all(techSyms.map(async (s) => (candles[s] = await dailyCandles(s).catch(() => []))));

    const outgoing: PushMessage[] = [];
    const changed: [string, Device][] = [];
    let fired = 0;
    for (const [id, d] of devices) {
      let hit = false;
      const alerts = d.alerts.map((a) => {
        const snap = quotes[a.symbol];
        if (!snap) return a;
        const r = evaluateAlert(a, { snapshot: snap, candles: candles[a.symbol] });
        if (!r.fired) return a;
        hit = true;
        fired++;
        for (const to of pushTokensOf(d)) {
          outgoing.push({
            to,
            title: `${a.symbol.replace(/\.(NS|BO)$/, '')} trigger hit`,
            body: `${describe(a)} · now ${snap.price.toFixed(2)} (${snap.changePct >= 0 ? '+' : ''}${snap.changePct.toFixed(2)}%)`,
            data: { symbol: a.symbol, alertId: a.id },
          });
        }
        return r.nextAlert;
      });
      if (hit) changed.push([id, { ...d, alerts }]);
    }
    await store.saveAlerts(changed);
    await store.forgetPushTokens(await sendPush(outgoing));
    lastTick = { at: Date.now(), symbols: symbols.length, fired, ms: Date.now() - t0 };
  } catch (e) {
    console.warn('tick failed', (e as Error).message);
  } finally {
    ticking = false;
  }
}
if (RUN_ALERTS) setInterval(() => tick(), STREAM_TICK_MS);

// ---------------------------------------------------------------- http
const PROXY_ALLOWED = /^https:\/\/(query1\.finance\.yahoo\.com|query2\.finance\.yahoo\.com|fc\.yahoo\.com|news\.google\.com)(\/|$)/;

const send = (res: http.ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(body));
};
const readBody = (req: http.IncomingMessage) =>
  new Promise<any>((resolve) => {
    let raw = '';
    req.on('data', (c) => {
      raw += c;
      if (raw.length > 1_000_000) req.destroy();
    });
    req.on('end', () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        resolve({});
      }
    });
  });

const server = http.createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Glintick-Key, X-StockPulse-Key, Authorization');
  res.setHeader('Access-Control-Allow-Methods', 'GET, PUT, POST, DELETE, OPTIONS');
  if (req.method === 'OPTIONS') return res.writeHead(204).end();
  const url = new URL(req.url ?? '/', `http://localhost:${PORT}`);

  try {
    // Web preview proxy (no key: it only reaches public market pages).
    if (WEB_PROXY && url.pathname === '/' && url.searchParams.has('url')) {
      const target = url.searchParams.get('url')!;
      if (!PROXY_ALLOWED.test(target)) return send(res, 400, { error: 'host not allowed' });
      const up = await fetch(target, { headers: { 'User-Agent': 'Mozilla/5.0 (Linux; Android 14) Glintick' } });
      const body = Buffer.from(await up.arrayBuffer());
      return res.writeHead(up.status, { 'Content-Type': up.headers.get('content-type') ?? 'text/plain' }).end(body);
    }

    if (url.pathname === '/health') {
      const st = await store.stats();
      return send(res, 200, {
        ok: true,
        live: angel ? { provider: 'angel-one', error: angel.lastError || null } : null,
        ai: aiEnabled(),
        indexHistory: true,
        dataCheck: true,
        devices: st.devices,
        alerts: st.activeAlerts,
        intervalMs: hub?.connected ? STREAM_TICK_MS : TICK_MS,
        alertsRunning: RUN_ALERTS,
        stream: hub ? { ...hub.status(), clients: appClients.size } : null,
        lastTick,
        auth: Boolean(SERVER_KEY),
        login: Boolean(auth),
        loginRequired: REQUIRE_LOGIN,
      });
    }

    // Who is calling: a verified account if the app sent a sign-in token, else just an address.
    const token = bearer(req.headers.authorization);
    const user = token && auth ? await auth.verify(token) : null;
    if (token && auth && !user) return send(res, 401, { error: 'Sign-in expired, please sign in again' });
    const who = user ? userKey(user) : clientKey(req.socket.remoteAddress, req.headers['x-forwarded-for'], TRUST_PROXY);
    const limited = (limiter: RateLimiter, key: string) => {
      const wait = limiter.take(key);
      if (!wait) return false;
      res.setHeader('Retry-After', String(wait));
      send(res, 429, { error: `Too many requests, try again in ${wait}s` });
      return true;
    };

    // A signed-in account is enough; otherwise the shared key (if set). REQUIRE_LOGIN: accounts only.
    if (REQUIRE_LOGIN && !user) return send(res, 401, { error: 'Sign in to use this server' });
    // X-StockPulse-Key is the header older app versions send.
    const sentKey = req.headers['x-glintick-key'] ?? req.headers['x-stockpulse-key'];
    if (!user && SERVER_KEY && sentKey !== SERVER_KEY) return send(res, 401, { error: 'bad key' });

    // The signed-in account's triggers and phones.
    if (url.pathname === '/me' || url.pathname === '/me/push') {
      if (!user) return send(res, 401, { error: 'Sign in first' });
      const id = userKey(user);
      if (limited(limits.devices, id)) return;
      const prev = await store.get(id);
      if (url.pathname === '/me' && req.method === 'GET') return send(res, 200, { alerts: prev?.alerts ?? [] });
      if (url.pathname === '/me' && req.method === 'PUT') {
        const body = await readBody(req);
        const alerts = mergeIncomingAlerts(prev?.alerts, body.alerts, body.rearmed);
        const pushTokens = withPushToken(prev ? pushTokensOf(prev) : [], typeof body.pushToken === 'string' ? body.pushToken : undefined);
        await store.put(id, { pushTokens, alerts, updatedAt: Date.now() });
        // This phone used to sync as a signed-out device: drop that copy so alerts don't fire twice.
        if (typeof body.deviceId === 'string' && /^[\w-]{8,64}$/.test(body.deviceId)) await store.delete(body.deviceId);
        tick(true);
        return send(res, 200, { alerts, push: pushTokens.length > 0, phones: pushTokens.length });
      }
      if (url.pathname === '/me/push' && req.method === 'DELETE') {
        // Signing out on a phone: stop sending this account's alerts to it.
        const body = await readBody(req);
        if (prev && typeof body.pushToken === 'string') {
          await store.put(id, { ...prev, pushTokens: pushTokensOf(prev).filter((t) => t !== body.pushToken), pushToken: undefined });
        }
        return send(res, 200, { ok: true });
      }
      return send(res, 405, { error: 'method not allowed' });
    }

    if (url.pathname === '/quotes' && req.method === 'GET') {
      if (limited(limits.quotes, who)) return;
      const symbols = (url.searchParams.get('symbols') ?? '').split(',').map((s) => s.trim()).filter(Boolean).slice(0, 200);
      return send(res, 200, await liveQuotes(symbols));
    }

    // NSE index history from Investing.com (used with permission, credited in the app): 10 years
    // of daily bars for the indices Yahoo covers badly (NIFTY FIN SERVICE has one day there).
    if (url.pathname === '/indices/history' && req.method === 'GET') {
      if (limited(limits.history, who)) return;
      const symbol = (url.searchParams.get('symbol') ?? '').trim().toUpperCase();
      const years = Math.min(10, Math.max(1, Math.round(Number(url.searchParams.get('years') ?? 2)) || 2));
      if (!INVESTING_IDS[symbol]) return send(res, 400, { error: `symbol must be one of ${Object.keys(INVESTING_IDS).join(', ')}` });
      try {
        const candles = await investingHistory(symbol, years);
        return send(res, 200, { symbol, source: 'Investing.com', candles });
      } catch (e) {
        return send(res, 502, { error: (e as Error).message });
      }
    }

    // Cross-source price check for an NSE stock: Yahoo's recent closes vs EquityPandit's (used
    // with permission, credited in the app). EquityPandit pages are cached a day on the server.
    if (url.pathname === '/datacheck' && req.method === 'GET') {
      if (limited(limits.history, who)) return;
      const symbol = (url.searchParams.get('symbol') ?? '').trim().toUpperCase();
      if (INVESTING_IDS[symbol]) {
        // Indian indices: Yahoo checked against Investing.com.
        try {
          const [yahoo, ref] = await Promise.all([fetchCandles(symbol, '6mo').then((r) => r.candles), investingHistory(symbol, 1)]);
          return send(res, 200, { symbol, primary: 'Yahoo', reference: 'Investing.com', ...compareCloses(yahoo, ref, { referenceName: 'Investing.com' }) });
        } catch (e) {
          return send(res, 502, { error: (e as Error).message });
        }
      }
      if (!/^[A-Z0-9&-]{1,20}\.NS$/.test(symbol)) return send(res, 400, { error: 'symbol must be an NSE stock (e.g. TCS.NS) or an Indian index Glintick reads from Investing.com (e.g. ^NSEI)' });
      try {
        const [yahoo, ref] = await Promise.all([fetchCandles(symbol, '6mo').then((r) => r.candles), equityPanditHistory(symbol)]);
        if (!ref.length) return send(res, 404, { error: `EquityPandit has no history page for ${symbol}` });
        return send(res, 200, { symbol, primary: 'Yahoo', reference: 'EquityPandit', ...compareCloses(yahoo, ref) });
      } catch (e) {
        return send(res, 502, { error: (e as Error).message });
      }
    }

    const dev = url.pathname.match(/^\/devices\/([\w-]{8,64})$/);
    if (dev) {
      // Signed-out phones: one record per phone.
      const id = dev[1];
      if (limited(limits.devices, id)) return;
      if (req.method === 'GET') return send(res, 200, { alerts: (await store.get(id))?.alerts ?? [] });
      if (req.method === 'PUT') {
        const body = await readBody(req);
        const prev = await store.get(id);
        const merged = mergeIncomingAlerts(prev?.alerts, body.alerts, body.rearmed);
        const pushTokens = typeof body.pushToken === 'string' ? [body.pushToken] : prev ? pushTokensOf(prev) : [];
        await store.put(id, { pushTokens, alerts: merged, updatedAt: Date.now() });
        tick(true);
        return send(res, 200, { alerts: merged, push: pushTokens.length > 0 });
      }
    }

    if (url.pathname === '/briefing' && req.method === 'POST') {
      if (!aiEnabled()) return send(res, 501, { error: 'AI briefings are off: set GROQ_API_KEY on the server (free key at console.groq.com/keys)' });
      if (limited(limits.briefing, who)) return;
      const { symbol } = await readBody(req);
      if (typeof symbol !== 'string' || !symbol) return send(res, 400, { error: 'symbol required' });
      const india = isIndianSymbol(symbol);
      const bench = india ? '^NSEI' : '^GSPC';
      const [quotes, summary] = await Promise.all([liveQuotes([symbol, bench]), fetchSummary(symbol).catch(() => null)]);
      const snap = quotes[symbol];
      if (!snap) return send(res, 404, { error: 'no quote' });
      const name = snap.name || symbol;
      const news = await fetchNews(`${name.replace(/\b(Ltd|Limited|Inc|Corp|Corporation)\.?$/i, '').trim()} stock`, india ? 'IN' : 'US', 8).catch(() => []);
      const out = await aiBriefing({
        symbol,
        name,
        snap,
        index: quotes[bench] ? { label: india ? 'Nifty 50' : 'S&P 500', changePct: quotes[bench].changePct } : undefined,
        avgVolume: summary?.stats.avgVolume,
        nextEarnings: summary?.nextEarnings,
        news,
      });
      return send(res, 200, out);
    }

    if (url.pathname === '/narrative' && req.method === 'POST') {
      // Cited Confluence summary: the app sends the numbered facts it shows; every sentence that
      // comes back cites them and passes the number and no-advice checks (server/narrative.ts).
      if (!aiEnabled()) return send(res, 501, { error: 'AI summaries are off: set GROQ_API_KEY on the server (free key at console.groq.com/keys)' });
      if (limited(limits.briefing, who)) return;
      const body = await readBody(req);
      const symbol = typeof body.symbol === 'string' ? body.symbol.trim().slice(0, 30) : '';
      const name = typeof body.name === 'string' ? body.name.trim().slice(0, 120) : symbol;
      const facts = parseFacts(body.facts);
      if (!symbol || !facts) return send(res, 400, { error: 'symbol and facts (up to 30 numbered facts) required' });
      try {
        return send(res, 200, await aiNarrative(symbol, name || symbol, facts));
      } catch (e) {
        return send(res, 502, { error: (e as Error).message });
      }
    }

    send(res, 404, { error: 'not found' });
  } catch (e) {
    send(res, 500, { error: (e as Error).message });
  }
});

// ---------------------------------------------------------------- app socket: live prices to phones
// ws(s)://<server>/stream?token=<sign-in token>&key=<SERVER_KEY>; same access rules as HTTP.
// The phone sends {"type":"subscribe","symbols":[...]} (Indian symbols, up to 100); the server
// sends {"type":"quotes","data":{SYMBOL:{p,c,cp,pc,o,h,l,v,s}}} at most twice a second.
type AppClient = { ws: WebSocket; who: string; symbols: Set<string>; pending: Map<string, LiveSnapWire>; alive: boolean };
type LiveSnapWire = { p: number; c: number; cp: number; pc?: number; o?: number; h?: number; l?: number; v?: number; s: 'angel' | 'yahoo' };
const MAX_APP_SYMBOLS = 100;
const MAX_SOCKETS_PER_CLIENT = 5;
const socketsPer = new Map<string, number>();
const wire = (q: Partial<Snapshot> & { price: number; change?: number; changePct?: number }, s: 'angel' | 'yahoo'): LiveSnapWire => ({
  p: q.price,
  c: q.change ?? 0,
  cp: q.changePct ?? 0,
  ...(q.prevClose ? { pc: q.prevClose } : {}),
  ...(q.open ? { o: q.open } : {}),
  ...(q.high ? { h: q.high } : {}),
  ...(q.low ? { l: q.low } : {}),
  ...(q.volume ? { v: q.volume } : {}),
  s,
});
const wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 });

function setSubscriptions(c: AppClient, next: Set<string>) {
  for (const s of c.symbols) if (!next.has(s)) {
    const set = subscribers.get(s);
    set?.delete(c);
    if (set && !set.size) subscribers.delete(s);
  }
  for (const s of next) if (!c.symbols.has(s)) subscribers.set(s, (subscribers.get(s) ?? new Set()).add(c));
  c.symbols = next;
  refreshStream();
}

server.on('upgrade', async (req, socket, head) => {
  const deny = (code: number, text: string) => {
    socket.write(`HTTP/1.1 ${code} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    socket.destroy();
  };
  try {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname !== '/stream') return deny(404, 'Not Found');
    if (!hub) return deny(503, 'Service Unavailable');
    const token = url.searchParams.get('token');
    const user = token && auth ? await auth.verify(token) : null;
    if ((token && auth && !user) || (REQUIRE_LOGIN && !user)) return deny(401, 'Unauthorized');
    if (!user && SERVER_KEY && url.searchParams.get('key') !== SERVER_KEY) return deny(401, 'Unauthorized');
    const who = user ? userKey(user) : clientKey(req.socket.remoteAddress, req.headers['x-forwarded-for'], TRUST_PROXY);
    if ((socketsPer.get(who) ?? 0) >= MAX_SOCKETS_PER_CLIENT) return deny(429, 'Too Many Requests');
    wss.handleUpgrade(req, socket, head, (ws) => onAppClient(ws, who));
  } catch {
    deny(400, 'Bad Request');
  }
});

function onAppClient(ws: WebSocket, who: string) {
  const c: AppClient = { ws, who, symbols: new Set(), pending: new Map(), alive: true };
  appClients.add(c);
  socketsPer.set(who, (socketsPer.get(who) ?? 0) + 1);
  ws.on('pong', () => (c.alive = true));
  ws.on('message', async (raw) => {
    if (limits.stream.take(who)) return;
    let msg: { type?: string; symbols?: unknown };
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }
    if (msg.type !== 'subscribe' || !Array.isArray(msg.symbols)) return;
    const next = new Set(msg.symbols.filter((s): s is string => typeof s === 'string' && isIndianSymbol(s)).slice(0, MAX_APP_SYMBOLS));
    const added = [...next].filter((s) => !c.symbols.has(s));
    setSubscriptions(c, next);
    // Current prices right away, before the next tick arrives.
    if (added.length) {
      const now = await liveQuotes(added).catch(() => ({} as Record<string, LiveSnap>));
      const data = Object.fromEntries(Object.entries(now).map(([k, v]) => [k, wire(v, v.source)]));
      if (ws.readyState === ws.OPEN && Object.keys(data).length) ws.send(JSON.stringify({ type: 'quotes', data }));
    }
  });
  ws.on('close', () => {
    setSubscriptions(c, new Set());
    appClients.delete(c);
    const n = (socketsPer.get(who) ?? 1) - 1;
    if (n > 0) socketsPer.set(who, n);
    else socketsPer.delete(who);
  });
  ws.on('error', () => undefined);
  ws.send(JSON.stringify({ type: 'hello', streaming: Boolean(hub?.connected) }));
}

hub?.on('quote', (sym: string, q: LiveQuote) => {
  const subs = subscribers.get(sym);
  if (!subs) return;
  const w = wire(streamFields(q), 'angel');
  for (const c of subs) c.pending.set(sym, w);
});
setInterval(() => {
  for (const c of appClients) {
    if (!c.pending.size || c.ws.readyState !== c.ws.OPEN) continue;
    c.ws.send(JSON.stringify({ type: 'quotes', data: Object.fromEntries(c.pending) }));
    c.pending.clear();
  }
}, 500);
setInterval(() => {
  for (const c of appClients) {
    if (!c.alive) {
      c.ws.terminate();
      continue;
    }
    c.alive = false;
    c.ws.ping();
  }
}, 30_000);

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Glintick server on http://0.0.0.0:${PORT}`);
  console.log(`  live NSE/BSE: ${angel ? 'Angel One SmartAPI (streaming)' : 'off (Yahoo, may be delayed) - set ANGEL_* in server/.env'}`);
  console.log(`  AI briefings: ${aiEnabled() ? 'on' : 'off - set GROQ_API_KEY in server/.env (free)'}`);
  console.log(`  alerts: ${RUN_ALERTS ? `checked every ${TICK_MS / 1000}s` : 'off in this process (RUN_ALERTS=false)'}`);
  console.log(`  accounts: ${auth ? `Supabase sign-in${REQUIRE_LOGIN ? ' (required)' : ''}` : 'off - set SUPABASE_URL in server/.env'}`);
  if (!WEB_PROXY) console.log('  web-preview proxy: off');
});

// Save pending writes before exiting (Ctrl+C, docker stop, systemd stop).
let stopping = false;
for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, async () => {
    if (stopping) return;
    stopping = true;
    stream?.stop();
    for (const c of appClients) c.ws.close(1001, 'server stopping');
    server.close();
    await store.flush().catch((e) => console.warn('flush failed', (e as Error).message));
    process.exit(0);
  });
}
