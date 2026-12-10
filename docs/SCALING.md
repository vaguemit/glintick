# Scaling StockPulse

StockPulse is built so that most of the work runs on each user's phone, so more users cost the owner very little. This page covers what holds today, what's already in place for growth, and what to change at each stage. Make a change when the signal for it shows up, not before.

## How the load is split today

| Part | Runs on | Cost per extra user |
|---|---|---|
| Prices, charts, indicators, screener, news | Each phone, straight to Yahoo / Google News | None |
| Triggers checked every 15 s (app open) / ~15 min (background) | Each phone | None |
| Accounts and sync | Supabase (one JSON row per user, Row Level Security) | Tiny |
| Instant alerts, push, live NSE/BSE, AI summaries | The StockPulse server (optional) | Small: one quote fetch per *symbol*, not per user |

## Already in place

- **Server storage behind an interface** (`server/store.ts`). Today it's a JSON file with atomic writes, flushed on shutdown. A database version only has to implement `DeviceStore`.
- **Push batching** (`server/push.ts`): Expo's 100-per-request limit, batches sent 4 at a time, and dead tokens are removed.
- **Per-client rate limits** (`server/ratelimit.ts`):
  - AI summaries: 6 per minute (they share one Groq quota)
  - Quotes: 120 per minute
  - Device sync: 30 per minute
- **Alert loop can be split off** from the API: `RUN_ALERTS=false` on extra API copies.
- **Public-server mode:**
  - `WEB_PROXY=off` closes the preview proxy.
  - `TRUST_PROXY=true` makes rate limits use the real client address behind a load balancer.
- **Parallel quote batches:** 50 symbols per Yahoo request, 4 requests at once.
- **Streaming prices** (`server/angelStream.ts`, `server/prices.ts`, `src/stream.ts`):
  - One Angel One WebSocket watches only the Indian symbols that have triggers or are on someone's screen; when nothing is watched it disconnects.
  - Phones get batched updates over one `/stream` socket each (twice a second, up to 100 symbols, 5 sockets per user).
  - The alert loop runs every second while streaming, reading prices from memory.
  - It reconnects with backoff, re-subscribes, and refreshes Angel credentials after repeated failures.
- **Sync conflicts can't silently overwrite:** each write is checked against the row's version, and clashes go through a three-way merge (`src/cloud/merge.ts`).
- **Container** (`Dockerfile`): runs on any host. The image holds no secrets; data lives in a volume.
- **Per-user server login** (`server/auth.ts`): the app sends its Supabase sign-in token, and the server checks it locally against the project's public keys (or asks Supabase Auth on legacy projects).
  - An account's triggers are stored once (`/me`) and notify all its phones, up to 10.
  - Rate limits apply per account.
  - `REQUIRE_LOGIN=true` closes the server to signed-out callers.

## Signals to watch

- **`/health` → `lastTick.ms`:** when it gets near `intervalMs` (1000 while streaming, else 5000), the alert loop can't keep up.
- **`/health` → `stream`:** `connected`, `reconnects` climbing, `error`, `tokens` against `ANGEL_STREAM_MAX_TOKENS`.
- **AI summary requests getting 429 errors:** the Groq daily quota is used up.
- **Supabase dashboard:** database size, monthly active users, Realtime connections against the free-tier limits.
- **`devices` count in `/health`:** past a few thousand, move off the JSON file.

## Stage 1: one always-on server (now to ~1,000 devices)

1. Run the container on a free always-on VM (Oracle Cloud Always Free, or any small VPS):
   `docker run -d --restart unless-stopped -p 8787:8787 --env-file server/.env -v stockpulse-data:/data stockpulse-server`
2. Put it behind HTTPS (Caddy or Cloudflare Tunnel).
3. Set `SERVER_KEY`, `WEB_PROXY=off`, and `TRUST_PROXY=true` if it sits behind a proxy.

## Stage 2: many users (~1,000 to 50,000)

1. **Postgres store.** Implement `DeviceStore` on Supabase Postgres:
   - a `devices` table (id, push_token, updated_at);
   - an `alerts` table (device_id, symbol, rule jsonb, active, fired_at), indexed on `(active, symbol)`;
   - `withActiveAlerts()` becomes one query.
2. **Read triggers straight from `user_data`.** Per-user login is in place. Next, the alert worker can read signed-in users' triggers from the synced `user_data` rows (with a service key) instead of each phone uploading them to `/me`.
3. **Shared rate limits** in Redis (e.g. Upstash's free tier) once more than one API process runs.
4. **Split roles:**
   - N stateless API copies with `RUN_ALERTS=false`;
   - exactly one alert worker. Add a database advisory lock so a second worker can't fire alerts twice.
5. **Per-user AI quota** (e.g. 3 a day free) so one user can't use up the shared Groq quota.

## Stage 3: large scale or paid plans (50,000+)

1. **One price service.** Streaming is in place, but each server process opens its own Angel One connection. With several API copies, move the stream into one service that fans prices out (e.g. Redis pub/sub), and point every API copy's `/stream` at that.
2. **Shard alert workers by symbol** (hash of symbol → worker), so each worker watches a fixed slice of the market. Evaluate a symbol's triggers when its tick arrives instead of scanning every trigger each second.
3. **Licensed market data** before charging money. Yahoo's terms don't allow commercial use, and redistributing NSE data needs a licence. The alternative is each user connecting their own broker account.
4. **Push receipts:** check Expo receipts (or send through FCM directly) to catch delivery failures.
5. **Observability:** Sentry (app and server), structured logs, uptime checks, and CI running typecheck, lint and tests on every push.
