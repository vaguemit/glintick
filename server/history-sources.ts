// Extra historical sources for research (the Confluence evaluation), used with the sites' permission
// for research and reproduction on condition that Glintick credits them (see DATA_CREDITS in
// src/credits.ts):
// - EquityPandit (equitypandit.com): about 5 years of daily NSE stock prices per company page.
// - Investing.com (in.investing.com): 10+ years of daily NSE index levels (sector indices, India VIX).
// Polite by design: one request at a time with a pause between them, an honest user agent, results
// cached on disk, and no retries against a refusal. A refusal or a "checking your browser" page
// stops the run with a message; it is never worked around.
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { Candle } from '../src/api.ts';
import { candleDate } from '../src/ruleTest.ts';

const run = promisify(execFile);
export const RESEARCH_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) GlintickResearch/1.0 (+https://github.com/vaguemit/glintick)';
const PAUSE_MS = 2000;
const CACHE = process.env.GLINTICK_SOURCE_CACHE ?? join(homedir(), '.glintick', 'source-cache');

/** Investing.com instrument ids for the NSE indices the evaluation reads (checked against Yahoo's latest closes). */
export const INVESTING_IDS: Record<string, number> = {
  '^NSEI': 17940,
  '^INDIAVIX': 17942,
  '^CNXIT': 17955,
  '^CNXPHARMA': 17959,
  '^CNXFMCG': 17953,
  '^CNXAUTO': 17951,
  '^CNXMETAL': 17957,
  '^CNXENERGY': 17952,
  '^CNXREALTY': 17962,
  '^CNXFIN': 17964,
};

/** Thrown when a site refuses or challenges a request: stop, don't retry. */
export class SourceBlocked extends Error {}

let last = 0;
async function politely<T>(fn: () => Promise<T>): Promise<T> {
  const wait = last + PAUSE_MS - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  try {
    return await fn();
  } finally {
    last = Date.now();
  }
}

function cached(file: string, maxAgeMs: number): Candle[] | null {
  const path = join(CACHE, file);
  if (!existsSync(path)) return null;
  const { at, candles } = JSON.parse(readFileSync(path, 'utf8')) as { at: number; candles: Candle[] };
  return Date.now() - at < maxAgeMs ? candles : null;
}
function store(file: string, candles: Candle[]) {
  mkdirSync(CACHE, { recursive: true });
  writeFileSync(join(CACHE, file), JSON.stringify({ at: Date.now(), candles }));
}
const DAY_MS = 86_400_000;

// ------------------------------------------------------------------ EquityPandit
const MONTHS: Record<string, number> = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };
const num = (s: string) => Number(s.replace(/<[^>]+>/g, '').replace(/[,%\s]/g, ''));

/** Rows of an EquityPandit historical-data page: Date | Price | Open | High | Low | Volume | Change(%). Oldest first. */
export function parseEquityPandit(html: string): Candle[] {
  const out: Candle[] = [];
  const row = /<tr><td>(\d{1,2}) ([A-Z][a-z]{2}) (\d{4})<\/td>((?:<td[^>]*>.*?<\/td>){6})<\/tr>/g;
  for (const m of html.matchAll(row)) {
    const cells = [...m[4].matchAll(/<td[^>]*>(.*?)<\/td>/g)].map((c) => c[1]);
    const [c, o, h, l, v] = cells.slice(0, 5).map(num);
    const month = MONTHS[m[2]];
    if (month == null || !(c > 0)) continue;
    // Stamped 03:45 UTC (09:15 IST), like Yahoo's NSE bars, so candleDate gives the trading date.
    const t = Date.UTC(Number(m[3]), month, Number(m[1]), 3, 45) / 1000;
    out.push({ t, o: o > 0 ? o : c, h: h > 0 ? h : Math.max(o, c), l: l > 0 ? l : Math.min(o, c), c, v: Number.isFinite(v) ? v : 0 });
  }
  return out.sort((a, b) => a.t - b.t);
}

/** NSE symbol (TCS.NS) -> the EquityPandit page name (TCS). */
export const equityPanditName = (symbol: string) => symbol.replace(/\.NS$/i, '').toUpperCase();

export async function equityPanditHistory(symbol: string, opts?: { maxAgeMs?: number }): Promise<Candle[]> {
  const name = equityPanditName(symbol);
  const file = `ep-${name.replace(/[^A-Z0-9-]/g, '_')}.json`;
  const hit = cached(file, opts?.maxAgeMs ?? DAY_MS);
  if (hit) return hit;
  const url = `https://www.equitypandit.com/historical-data/${encodeURIComponent(name)}`;
  const html = await politely(async () => {
    const r = await fetch(url, { headers: { 'User-Agent': RESEARCH_UA, Accept: 'text/html' } });
    const text = await r.text();
    if (r.status === 403 || r.status === 429 || /captcha|just a moment/i.test(text.slice(0, 4000)))
      throw new SourceBlocked(`EquityPandit refused ${url} (HTTP ${r.status}). Open it in a browser, clear any check, and run again later.`);
    if (!r.ok) throw new Error(`EquityPandit ${url}: HTTP ${r.status}`);
    return text;
  });
  const candles = parseEquityPandit(html);
  store(file, candles);
  return candles;
}

// ------------------------------------------------------------------ Investing.com
type InvestingRow = { rowDateTimestamp: string; last_closeRaw: string; last_openRaw: string; last_maxRaw: string; last_minRaw: string; volumeRaw?: number };

export function parseInvesting(json: unknown): Candle[] {
  const data = (json as { data?: InvestingRow[] } | null)?.data;
  if (!Array.isArray(data)) return [];
  const out: Candle[] = [];
  for (const r of data) {
    const day = Date.parse(r.rowDateTimestamp);
    const c = Number(r.last_closeRaw);
    if (!Number.isFinite(day) || !(c > 0)) continue;
    const o = Number(r.last_openRaw) || c;
    out.push({ t: day / 1000 + 3 * 3600 + 45 * 60, o, h: Number(r.last_maxRaw) || Math.max(o, c), l: Number(r.last_minRaw) || Math.min(o, c), c, v: r.volumeRaw ?? 0 });
  }
  return out.sort((a, b) => a.t - b.t);
}

/**
 * Daily history of an NSE index from Investing.com. Fetched with curl, which the site serves
 * normally; any refusal or challenge page stops the run (SourceBlocked) instead of being retried.
 */
export async function investingHistory(symbol: string, years: number, opts?: { maxAgeMs?: number }): Promise<Candle[]> {
  const id = INVESTING_IDS[symbol];
  if (!id) throw new Error(`No Investing.com id for ${symbol}`);
  const file = `inv-${id}-${years}y.json`;
  const hit = cached(file, opts?.maxAgeMs ?? DAY_MS);
  if (hit) return hit;
  const end = new Date();
  const start = new Date(end.getTime() - years * 365.25 * DAY_MS);
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  const url = `https://api.investing.com/api/financialdata/historical/${id}?start-date=${iso(start)}&end-date=${iso(end)}&time-frame=Daily&add-missing-rows=false`;
  const body = await politely(async () => {
    const { stdout } = await run('curl', ['-s', '-m', '60', '-w', '\n%{http_code}', '-A', RESEARCH_UA, '-H', 'domain-id: in', '-H', 'Accept: application/json', url], { maxBuffer: 64 * 1024 * 1024 });
    const cut = stdout.lastIndexOf('\n');
    const status = Number(stdout.slice(cut + 1));
    const text = stdout.slice(0, cut);
    if (status === 403 || status === 429 || /just a moment|captcha/i.test(text.slice(0, 2000)))
      throw new SourceBlocked(`Investing.com refused ${symbol} (HTTP ${status}). Open in.investing.com in a browser, clear any check, and run again later.`);
    if (status !== 200) throw new Error(`Investing.com ${symbol}: HTTP ${status}`);
    return text;
  });
  const candles = parseInvesting(JSON.parse(body));
  store(file, candles);
  return candles;
}

// ------------------------------------------------------------------ cross-checking two sources
const median = (xs: number[]) => {
  const v = [...xs].sort((a, b) => a - b);
  const m = v.length >> 1;
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
};

/**
 * Repairs isolated bad bars in `base` (Yahoo: split- and demerger-adjusted, 10 years) using `ref`
 * (EquityPandit: raw exchange prices, ~5 years). The two differ by a slowly changing factor (the
 * adjustments), so a day is repaired only when its ratio breaks from the local factor while the
 * days on both sides agree with it: a stale or wrong single bar, not a corporate action. The
 * repaired bar is the reference bar divided by the local factor, so the adjustment is kept.
 */
export function repairWithReference(base: Candle[], ref: Candle[], tol = 0.004): { candles: Candle[]; repaired: string[]; overlap: number } {
  const refBy = new Map(ref.map((c) => [candleDate(c.t), c]));
  const out = base.map((c) => ({ ...c }));
  const ratio: (number | null)[] = out.map((c) => {
    const r = refBy.get(candleDate(c.t));
    return r && c.c > 0 ? r.c / c.c : null;
  });
  const overlap = ratio.filter((x) => x != null).length;
  const repaired: string[] = [];
  const near = (a: number | null, f: number) => a != null && Math.abs(a / f - 1) <= tol;
  for (let i = 1; i < out.length - 1; i++) {
    const r = ratio[i];
    if (r == null) continue;
    const around = [];
    for (let k = Math.max(0, i - 5); k <= Math.min(out.length - 1, i + 5); k++) if (k !== i && ratio[k] != null) around.push(ratio[k]!);
    if (around.length < 4) continue;
    const f = median(around);
    if (near(r, f) || !near(ratio[i - 1], f) || !near(ratio[i + 1], f)) continue;
    const rc = refBy.get(candleDate(out[i].t))!;
    out[i] = { t: out[i].t, o: rc.o / f, h: rc.h / f, l: rc.l / f, c: rc.c / f, v: rc.v || out[i].v };
    repaired.push(candleDate(out[i].t));
  }
  return { candles: out, repaired, overlap };
}

/**
 * Puts raw EquityPandit candles on the same split- and demerger-adjusted basis as Yahoo, while
 * keeping EquityPandit's own prices and volume between corporate actions. The ratio Yahoo/EquityPandit
 * is flat except where a split, bonus or demerger happened; a centred 5-day median of it is walked
 * from newest to oldest and a new factor starts only where it moves by more than `step`. Each bar is
 * scaled by its factor relative to the newest one (volume the other way), so recent prices are exact
 * EquityPandit prices. Bars before Yahoo's overlap keep the oldest factor found.
 */
export function adjustForSplits(raw: Candle[], adjusted: Candle[], step = 0.02): { candles: Candle[]; actions: string[] } {
  const yBy = new Map(adjusted.map((c) => [candleDate(c.t), c]));
  const cs = [...raw].sort((a, b) => a.t - b.t);
  const r: (number | null)[] = cs.map((c) => {
    const y = yBy.get(candleDate(c.t));
    return y && c.c > 0 ? y.c / c.c : null;
  });
  const smooth: (number | null)[] = r.map((_, i) => {
    const w: number[] = [];
    for (let k = Math.max(0, i - 2); k <= Math.min(r.length - 1, i + 2); k++) if (r[k] != null) w.push(r[k]!);
    return r[i] != null && w.length >= 3 ? median(w) : null;
  });
  const factor = new Array<number>(cs.length).fill(NaN);
  const actions: string[] = [];
  let f: number | null = null;
  for (let i = cs.length - 1; i >= 0; i--) {
    const m = smooth[i];
    if (m != null) {
      if (f == null) f = m;
      else if (Math.abs(m / f - 1) > step) {
        actions.push(candleDate(cs[i + 1].t));
        f = m;
      }
    }
    if (f != null) factor[i] = f;
  }
  if (f == null) return { candles: cs, actions: [] };
  // Bars newer than the last overlap (none usually) take the newest factor.
  for (let i = cs.length - 1; i >= 0 && !Number.isFinite(factor[i]); i--) factor[i] = factor.findLast((x) => Number.isFinite(x))!;
  // Each stretch between corporate actions gets the median of its own daily ratios, so day-to-day
  // noise between the two sources averages out instead of leaking into the scale.
  for (let i = 0; i < cs.length; ) {
    let j = i;
    while (j + 1 < cs.length && factor[j + 1] === factor[i]) j++;
    const rs = r.slice(i, j + 1).filter((x): x is number => x != null);
    const m = rs.length ? median(rs) : factor[i];
    for (let k = i; k <= j; k++) factor[k] = m;
    i = j + 1;
  }
  const newest = factor[cs.length - 1];
  const out = cs.map((c, i) => {
    const k = factor[i] / newest;
    return { t: c.t, o: c.o * k, h: c.h * k, l: c.l * k, c: c.c * k, v: k > 0 ? c.v / k : c.v };
  });
  return { candles: out, actions: actions.reverse() };
}
