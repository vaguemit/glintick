# Glintick
Terminal-style mobile app (Expo / React Native + Expo Router) for NSE, BSE, NYSE, Nasdaq, global indices, FX, commodities and crypto, with portfolio tracking, technical screening, and multi-condition triggers.

## Screens
- **Markets**: India and US index cards with sparklines, Nifty 50 breadth, NSE sector heatmap strip, Nifty 50 market-cap heatmap, India and US gainers / losers / most active, world indices, currencies, commodities, crypto and rates, India and Wall St headlines. A scrolling ticker tape sits on top.
- **Watch**: Multiple named watchlists (long-press to rename/delete), sparklines, day change, 52-week and day range bars, sort by your order, % move or A-Z.
- **Portfolio**: Multi-currency (INR / USD via live `USDINR=X`) lot tracking, Day & Total P&L, annualized XIRR, allocation heatmap, CSV import/export.
- **Scan**: Instant symbol search + Trending IN/US, technical & fundamental Screener (Nifty 50 or your Watchlist/Portfolio by Pulse Score, RSI, relative volume, 52W highs, 50/200 SMA, P/E & ROE), Confluence scan (Agree), the Nifty 50 ranked by the learned model (Model), and upcoming Earnings & Ex-Dividend dates (Dates).
- **Detail** (`/stock/[symbol]`): Overview (touch-to-scrub chart, line or candles, SMA 20/50/200, EMA 20, Bollinger, volume, % comparison mode, active trigger lines, key stats, Glintick signal, related symbols, quick `+ Position` lot entry) · Technicals (Trading Central outlook, support/resistance, RSI, MACD, ATR, rel. volume, 50/200 cross, performance, volatility, 20d signal check, volatility cone, learned model, seasonality, drawdowns, price behaviour) · Financials · Analysts · News · Profile · Options (US) · Alerts.
- **Triggers**: Price, change, volume, rel. volume, RSI (14), Pulse Score, SMA distance, trend reading, volatility percentile, days in a row and distance-from-peak triggers with compound `AND`/`OR` rules and optional 60m cooldown repeats. Checked every 15s in the app and ~15 min in the background; tapping a notification opens the symbol directly.

## New in this version
- **First-run setup**: pick India / US / Global macro and the stocks to watch; it builds your lists.
- **Tablet layout**: on screens 768dp and wider the list stays on the left and the stock opens on the right.
- **Charts**: pinch to zoom, two-finger pan, double-tap to reset, and a full-screen landscape chart (fullscreen icon above the chart).
- **Why it's moving**: a free, rules-based briefing on every stock (move vs the index, volume, 52-week position, results date, top headline); an AI-written summary when the server has a free Groq key.
- **Instant alerts**: connect the Glintick server (Triggers tab) and triggers are checked every 5 s, with a push notification the moment one fires, app open or closed.
- **Real-time NSE/BSE, streamed**: with Angel One SmartAPI keys on the server, it holds one Angel One WebSocket and pushes Indian stocks and Nifty / Bank Nifty / Sensex to the app as they trade (about twice a second, marked REAL-TIME). While streaming, triggers are checked every second instead of every 5.
- **Home-screen widget** (Android): your first watchlist with live prices; tap a row to open that stock.
- **Confluence** (stock page, terminal and Claude): five independent readings of a stock, each with its reason and numbers: trend, news sentiment (headlines scored by a finance word list, or by AI on the server), market regime (index trend plus VIX), breadth & sector, and the global backdrop (US, Asia, rupee, crude, yields). Around them:
  - **Coherence** (A–D): how strongly the streams agree, not just how many.
  - **Timeframes**: the trend on the daily, weekly and monthly charts, and whether they agree.
  - **Cited summary**: every sentence names the numbered facts it uses; an AI version (Groq, on the server) is checked so no sentence cites nothing, invents a number, or says buy/sell/avoid.
  - **Score history and resonance lanes**: the price-based score for each of the last 180 sessions next to the price, and one lane per stream showing when the readings lined up.
  - **Simulated 30-day range** with its own **calibration**: how often that range held the real price at past dates.
  - **Price check**: Yahoo's last 20 closes compared with EquityPandit's.
  - **Track record**, shown with every reading: on 10 years of the Nifty 50 the score did **not** predict returns; coherence and timeframe alignment, tested the same way, added nothing either; the range held the real price 86.3% of the time against a 90% target. Data, not advice.
- **Market brief** (top of Markets, terminal `M`, and Claude): a short cited summary of the Indian market: the Nifty 50's move, regime, timeframes, breadth, the global backdrop and the leading and lagging sectors.
- **New triggers**: *Trend reading* (Confluence's trend stream, −100 to 100, so "above 15" fires when the trend turns bullish) and *Volatility percentile*, checked like every other trigger.
- **Confluence scan** (Scan → Agree, and Claude): every Nifty 50 stock's reading, sorted by score, with coherence and timeframes.
- **Terminal mode** (`/terminal`, web and desktop): a dense dark view with a command line (type a name, or `vs INFY` to compare two stocks) and keyboard shortcuts (`/` `R` `A` `J` `K` `M` `?`).
- **Breadth over time** (Markets and Claude): the share of Nifty 50 stocks above their 50- and 200-day averages for a year, and the advance/decline line.
- **Volatility cone** (Technicals and Claude): today's 10/20/60/120-day volatility against the stock's own two-year range.
- **Moving together** (Portfolio and Claude): how closely your holdings' daily moves are correlated, and the most and least related pair.
- **Learned model** (Technicals, Scan → Model, terminal and Claude): a ridge regression on 13 price and volume features, trained on EquityPandit's five years of daily prices and volume for the Nifty 50 (put on a split-adjusted basis) and Investing.com's Nifty 50. It ranks stocks by the 20-day return relative to the Nifty 50 average that it sees, and shows the features behind each reading. Tested walk-forward with a purge gap so every test prediction was made on data the model had not seen: over 715 test days its rank correlation with real returns was −0.008 (t −0.1), and 0.001 at 5 days and 0.014 at 60, so **it has no reliable edge**, and every reading says so. Retrain with `npm run model:train`.
- **Seasonality** (Markets, Technicals and Claude): each calendar month's average return, share of years up and t-statistic (Investing.com's ten years for indices, Yahoo's full monthly history for stocks), or every month on a year-by-month grid. The sentence warns that with 12 months tested one or two will look strong by chance.
- **Drawdowns** (Technicals and Claude): how far below its peak a stock is, an underwater chart, and its deepest falls with how many sessions each took to fall and to win back.
- **Price behaviour** (Technicals and Claude): the current run of higher or lower closes and what followed past runs that long, how often it opens 1% away from the last close and fills the gap the same day, and the average move per weekday.
- **Fear and what followed** (Markets and Claude): India VIX ranked against its past year, in fifths, with the Nifty's next 20 sessions after each. Since 2017 the swing rose from 10% to 20% a year from calmest to most fearful; average returns were mixed.
- **Portfolio risk** (Portfolio): today's holdings replayed over a year: annual swing, beta to the Nifty 50 (or S&P 500 for US holdings), worst day, deepest fall and each holding's share of the swings.
- **More triggers**: *Days in a row* (+ up, − down) and *From 1-year peak* (%).
- **Accounts & cloud sync** (optional): sign in with an emailed 6-digit code (no password) and your watchlists, portfolio, triggers and currency setting are backed up and kept in step across phones and tablets. New phone? “Sign in to restore” on the first screen brings everything back. Account icon at the top right.
- **Sector rotation** (Markets, terminal and Claude): every NSE sector's relative strength against the Nifty 50 as a map, trend (vs its 50-day average) against momentum (10-session change), with 10-week tails, sorted into leading, weakening, lagging and improving. Index history comes from Investing.com through the Glintick server. A description of the past few weeks, not a forecast.

## Run & Verify
```bash
npm install
npx expo start                                   # app (Expo Go or a dev build)
npm run server                                   # Glintick server on :8787 (also the web-preview data proxy)
npm run typecheck                                # app + server TypeScript
npm run lint
npm test                                         # unit tests (indicators, portfolio, alerts, sync, server, Confluence, rotation, breadth, volatility, data sources)
npm run confluence:eval                          # the 10-year test behind the track record (a few minutes)
npm run mcp:smoke                                # MCP server: every tool against live data
node --experimental-strip-types scripts/smoke.ts # live check of every data source
```

## The server (instant alerts, live NSE/BSE, AI briefings)
1. `copy server\.env.example server\.env` and fill in what you want (all optional).
2. `npm run server` on your PC (phone on the same Wi-Fi), or on an always-on host with Docker:
   `docker build -t glintick-server .` then `docker run -d --restart unless-stopped -p 8787:8787 --env-file server/.env -v glintick-data:/data glintick-server`.
   Avoid hosts whose free tier sleeps when idle; alerts need it awake. Growth plan and switches: [docs/SCALING.md](docs/SCALING.md).
   With accounts on (`SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` in `server/.env`, same project as the app), signed-in phones are recognised by their sign-in token: an account's triggers are kept once and notify every phone signed in to it. Set `REQUIRE_LOGIN=true` on a public server so only signed-in users can use it.
3. In the app: **Triggers → Connect server** → `http://<your-PC-IP>:8787` (set `SERVER_KEY` in `.env` and in the app if it's reachable from the internet).

| Feature | What it needs | Cost |
|---|---|---|
| Alerts every 5 s | the server running | free |
| Push notifications | the installed APK (Expo Go on Android can't receive push) | free (Expo push) |
| Real-time NSE/BSE | Angel One account + SmartAPI app: `ANGEL_API_KEY`, `ANGEL_CLIENT_CODE`, `ANGEL_MPIN`, `ANGEL_TOTP_SECRET` (the text under the TOTP QR code) | free with an Angel One account |
| AI briefings | `GROQ_API_KEY` (console.groq.com/keys) | free plan (about 30 req/min, 1,000/day on gpt-oss-20b) |

### Data sources: what's free
No single free API covers everything. Glintick combines:
- **Yahoo Finance** (no key): global quotes, charts, fundamentals, analysts, US options, screeners. NSE/BSE can lag up to ~15 min.
- **Angel One SmartAPI** (free with an account): real-time NSE/BSE quotes. Alternatives: Upstox API (free with an account, daily browser login), Zerodha Kite Connect (₹500/mo for market data), Dhan Data API (~₹499/mo).
- **Google News RSS** (no key): headlines.

Research data for the Confluence track record (`npm run confluence:eval`), used with permission and credited in the app (Account → Data sources):
- **[EquityPandit](https://www.equitypandit.com)**: about 5 years of daily NSE stock prices, used to check Yahoo's history and repair its bad days (Yahoo sometimes repeats the previous close; 60 such days were fixed).
- **[Investing.com](https://in.investing.com)**: 10 years of NSE index levels and India VIX, including NIFTY FIN SERVICE, which Yahoo lacks.

The importer (`server/history-sources.ts`) is polite: one request every 2 seconds, results cached for a day, an identifying user agent, and it stops if a site refuses or challenges a request. `npm run confluence:eval -- --sources yahoo` reruns with Yahoo only.

## Use Glintick from Claude (MCP server)
`server/mcp.ts` is an MCP server, so Claude (Desktop or Claude Code) can use Glintick's data and maths. Ask things like *"How's the Indian market today?"*, *"Analyse TCS"*, *"How did HDFC Bank do after RSI fell below 30?"*, *"I have ₹5 lakh, want to risk 1%, buying Reliance at 1280 with a stop at 1240: size it and check it"*, or *"Paper-buy 10 Infosys"*.

| Tool | What it does |
|---|---|
| `glintick_search_symbols` | Name → symbol (`HDFC Bank` → `HDFCBANK.NS`) |
| `glintick_get_quotes` | Prices, day range, volume, 52-week range for up to 25 symbols |
| `glintick_market_overview` | India (indices, sectors, Nifty 50 breadth, top movers), US (indices, gainers/losers/active) or global |
| `glintick_confluence` | Five independent readings (trend, news sentiment, market regime, breadth & sector, global backdrop), how many agree, coherence, timeframes, a cited summary, a simulated 30-day range with its calibration, optional 180-session history and the 10-year track record |
| `glintick_confluence_scan` | Confluence for the Nifty 50 (or a list), sorted by score |
| `glintick_market_brief` | Cited brief on the Indian market, with its numbered facts |
| `glintick_sector_rotation` | Every NSE sector as leading, weakening, lagging or improving against the Nifty 50 |
| `glintick_breadth_history` | Share of Nifty 50 stocks above their 50/200-day averages and the advance/decline line over time |
| `glintick_volatility` | Volatility cone: today's volatility per window against the stock's own two-year range |
| `glintick_correlation` | How closely 2–12 stocks' daily moves are correlated |
| `glintick_data_check` | An NSE stock's recent closes from Yahoo checked against EquityPandit |
| `glintick_model` | The learned model's reading for one stock, or the Nifty 50 ranked, always with its out-of-sample record |
| `glintick_seasonality` | Average return, share up and t-statistic for each calendar month |
| `glintick_drawdowns` | Distance from the peak and the deepest falls with their recovery times |
| `glintick_price_behaviour` | Streaks, opening gaps and weekday averages |
| `glintick_vix_regime` | The Nifty's next 20 sessions after each fifth of India VIX |
| `glintick_stock_report` | Why it's moving, trend, RSI/MACD, ATR, volume, range, returns, support/resistance, valuation, analysts, results date, signal score, notes, headlines |
| `glintick_price_history` | Daily/weekly OHLCV candles |
| `glintick_screen` | Screen the Nifty 50 (or your list) by RSI, volume spike, distance from 52-week high, trend, score |
| `glintick_news` | Headlines for a company or topic |
| `glintick_test_rule` | Replay a trigger rule over the past year: how often it fired, returns 1/5/20 days later vs normal |
| `glintick_position_size` | Quantity from capital, risk % and stop; 1R/2R/3R levels |
| `glintick_trade_plan` | Check a trade against the stock's data: reference levels, reward-to-risk, stop vs ATR, results date, concentration |
| `glintick_paper_order` / `_portfolio` / `_reset` | Practice trading with ₹10,00,000 and $10,000 of paper money (stored in `~/.glintick/paper.json`) |

It **never places real orders**: real trades happen in your broker app. Everything it returns is data and rule-based calculation, not investment advice.

**Claude Desktop:** Settings → Developer → Edit Config, and add (adjust the paths if the project lives elsewhere):
```json
{
  "mcpServers": {
    "glintick": {
      "command": "node",
      "args": ["--import", "file:///C:/Users/Mit/StockPulse/tests/register.mjs", "--experimental-strip-types", "--no-warnings", "C:/Users/Mit/StockPulse/server/mcp.ts"]
    }
  }
}
```
Restart Claude Desktop.

**Claude Code:**
```
claude mcp add glintick -- node --import file:///C:/Users/Mit/StockPulse/tests/register.mjs --experimental-strip-types --no-warnings C:/Users/Mit/StockPulse/server/mcp.ts
```

Optional: set `GLINTICK_SERVER_URL` (and `GLINTICK_SERVER_KEY`) in the server's `env` to get quotes through your Glintick server, real-time for NSE/BSE when it has Angel One keys. Run `npm run mcp:smoke` to check every tool against live data.

## Accounts & cloud sync (Supabase, free tier)
Without this the app is fully on-device, as before. To turn it on:
1. Create a free project at supabase.com.
2. **SQL Editor → New query**: paste [`supabase/schema.sql`](supabase/schema.sql) and run it. It creates one `user_data` row per user, locked with Row Level Security so each user can only reach their own row, plus a `delete_my_account` function (Google Play requires account deletion).
3. **Authentication → Emails**: in both the *Magic link* and *Confirm signup* templates, show the code instead of a link, e.g. `<h2>Your Glintick code</h2><p>{{ .Token }}</p>`.
4. **Project Settings → API keys**: copy the project URL and the *publishable* key into `.env.local` (git-ignored), then restart `npx expo start`:
   ```
   EXPO_PUBLIC_SUPABASE_URL=https://YOUR-PROJECT.supabase.co
   EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY=sb_publishable_...
   ```
   Both are meant to be public. Never put the secret/service-role key in the app. For EAS builds, add the same two as EAS environment variables.
5. Supabase's built-in email sender is limited to a few emails an hour; for real users set up custom SMTP (Authentication → Emails → SMTP), e.g. Resend or Brevo free tiers.

How sync works: it syncs on sign-in, about 2 s after any change, when the app returns to the foreground, and instantly when another device writes (Realtime). Each write names the version it started from, so two devices can't silently overwrite each other; on a clash it re-reads and does a three-way merge (deletions stick, both sides' additions are kept, this device wins a true conflict). Logic and tests: `src/cloud/merge.ts`, `tests/cloud.test.ts`.

## Build the APK (needed for push and the widget)
```bash
npx eas-cli@latest login        # your Expo account (create one free at expo.dev)
npx eas-cli@latest init         # links the project, adds the project id push needs
npx eas-cli@latest build -p android --profile preview   # APK download link when done
```
Then long-press your home screen → Widgets → Glintick watchlist.

## Next
1. **NSE F&O option chains** through the Angel One feed (Yahoo only has US options).
2. **More broker adapters** (Upstox, Kite) behind the same `server/angel.ts` interface.
3. **Streaming instead of polling** (Angel One WebSocket v2) once many symbols are watched.
4. **Hosted server**: a one-click deploy (Render / Fly) so alerts run without a PC switched on.
