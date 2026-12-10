// StockPulse server: instant alerts with push notifications, live NSE/BSE quotes (Angel One),
// AI "why is it moving" briefings (free Groq model), and a CORS proxy for the web preview.
// Run: npm run server   (reads server/.env; see server/.env.example)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FileDeviceStore, mergeIncomingAlerts, pushTokensOf, withPushToken, type Device } from './store.ts';
import { SupabaseAuth, bearer, type AuthUser } from './auth.ts';
import { sendPush, type PushMessage } from './push.ts';
import { RateLimiter, clientKey } from './ratelimit.ts';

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

// Node's fetch has no cookie jar; Yahoo's crumb session needs one (the phone's fetch keeps cookies itself).
const jar = new Map<string, string>();
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: any, init: any = {}) => {
  const url = typeof input === 'string' ? input : input.url ?? String(input);
  if (!/yahoo\.com/.test(url)) return realFetch(input, init);
  const headers = new Headers(init.headers ?? {});
  if (jar.size) headers.set('Cookie', [...jar].map(([k, v]) => `${k}=${v}`).join('; '));
  const res = await realFetch(input, { ...init, headers, redirect: 'follow' });
  for (const c of res.headers.getSetCookie?.() ?? []) {
    const [kv] = c.split(';');
    const i = kv.indexOf('=');
    if (i > 0) jar.set(kv.slice(0, i).trim(), kv.slice(i + 1).trim());
  }
  return res;
}) as typeof fetch;

const { fetchCandles, fetchNews, fetchSnapshots, fetchSummary } = await import('../src/api.ts');
const { evaluateAlert, alertNeedsCandles, describe } = await import('../src/alertsEngine.ts');
const { AngelFeed, isIndianSymbol } = await import('./angel.ts');
const { aiBriefing, aiEnabled } = await import('./briefing.ts');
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

// ---------------------------------------------------------------- storage
const store = new FileDeviceStore(DATA_FILE);

// ---------------------------------------------------------------- limits (per client, per minute)
const limits = {
  briefing: new RateLimiter(6, 6), // AI summaries share one Groq quota
  quotes: new RateLimiter(120, 30),
  devices: new RateLimiter(30, 10),
};

// ---------------------------------------------------------------- quotes
type LiveSnap = Snapshot & { source: 'angel' | 'yahoo' };

/** Indian symbols from Angel One when configured (real time); everything else, and any gaps, from Yahoo. */
async function liveQuotes(symbols: string[]): Promise<Record<string, LiveSnap>> {
  const uniq = [...new Set(symbols)].filter(Boolean);
  const out: Record<string, LiveSnap> = {};
  const live: Record<string, Partial<Snapshot> & { price: number }> = angel ? await angel.quotes(uniq.filter(isIndianSymbol)).catch(() => ({})) : {};
  const rest = uniq.filter((s) => !(s in live));
  const yahoo = rest.length ? await fetchSnapshots(rest).catch(() => ({} as Record<string, Snapshot>)) : {};
  // Yahoo carries the descriptive fields; Angel overrides the price fields where it has them.
  const base: Record<string, Snapshot> = Object.keys(live).length ? await fetchSnapshots(Object.keys(live)).catch(() => ({} as Record<string, Snapshot>)) : {};
  for (const [sym, q] of Object.entries(live)) {
    const b = base[sym];
    out[sym] = { ...(b ?? { symbol: sym, name: sym, exchange: '', currency: 'INR', type: '', marketState: '', time: Date.now() }), ...q, source: 'angel' } as LiveSnap;
  }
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

// ---------------------------------------------------------------- alert loop
const isLive = (a: Alert) => a.active || !!a.repeatMinutes;
let lastTick = { at: 0, symbols: 0, fired: 0, ms: 0 };
let ticking = false;
async function tick() {
  if (ticking || !RUN_ALERTS) return;
  ticking = true;
  const t0 = Date.now();
  try {
    const devices = await store.withActiveAlerts();
    const active = devices.flatMap(([, d]) => d.alerts.filter(isLive));
    const symbols = [...new Set(active.map((a) => a.symbol))];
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
if (RUN_ALERTS) setInterval(tick, TICK_MS);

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
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-StockPulse-Key, Authorization');
  res.setHeader('Access-Control-Allow-Methods', 'GET, PUT, POST, DELETE, OPTIONS');
  if (req.method === 'OPTIONS') return res.writeHead(204).end();
  const url = new URL(req.url ?? '/', `http://localhost:${PORT}`);

  try {
    // Web preview proxy (no key: it only reaches public market pages).
    if (WEB_PROXY && url.pathname === '/' && url.searchParams.has('url')) {
      const target = url.searchParams.get('url')!;
      if (!PROXY_ALLOWED.test(target)) return send(res, 400, { error: 'host not allowed' });
      const up = await fetch(target, { headers: { 'User-Agent': 'Mozilla/5.0 (Linux; Android 14) StockPulse' } });
      const body = Buffer.from(await up.arrayBuffer());
      return res.writeHead(up.status, { 'Content-Type': up.headers.get('content-type') ?? 'text/plain' }).end(body);
    }

    if (url.pathname === '/health') {
      const st = await store.stats();
      return send(res, 200, {
        ok: true,
        live: angel ? { provider: 'angel-one', error: angel.lastError || null } : null,
        ai: aiEnabled(),
        devices: st.devices,
        alerts: st.activeAlerts,
        intervalMs: TICK_MS,
        alertsRunning: RUN_ALERTS,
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
    if (!user && SERVER_KEY && req.headers['x-stockpulse-key'] !== SERVER_KEY) return send(res, 401, { error: 'bad key' });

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
        tick();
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
        tick();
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

    send(res, 404, { error: 'not found' });
  } catch (e) {
    send(res, 500, { error: (e as Error).message });
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`StockPulse server on http://0.0.0.0:${PORT}`);
  console.log(`  live NSE/BSE: ${angel ? 'Angel One SmartAPI' : 'off (Yahoo, may be delayed) - set ANGEL_* in server/.env'}`);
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
    server.close();
    await store.flush().catch((e) => console.warn('flush failed', (e as Error).message));
    process.exit(0);
  });
}
