// Daily history for the offline scripts (the Confluence evaluation and the model trainer), cached on
// disk so a rerun does not hit Yahoo again.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Candle } from '../src/api.ts';

export const EVAL_CACHE = process.env.GLINTICK_EVAL_CACHE ?? join(homedir(), '.glintick', 'eval-cache');

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Yahoo daily candles (split-adjusted), cached per symbol and range. Empty on failure. */
export async function yahooDaily(symbol: string, years: number, cache = EVAL_CACHE): Promise<Candle[]> {
  mkdirSync(cache, { recursive: true });
  const file = join(cache, `${symbol.replace(/[^A-Za-z0-9.&-]/g, '_')}-${years}y.json`);
  if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8'));
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1d&range=${years}y`;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const r = (await res.json())?.chart?.result?.[0];
      const q = r?.indicators?.quote?.[0] ?? {};
      const out: Candle[] = [];
      (r?.timestamp ?? []).forEach((t: number, i: number) => {
        const c = q.close?.[i];
        if (c == null || !(c > 0)) return;
        const o = q.open?.[i] ?? c;
        out.push({ t, o, h: q.high?.[i] ?? Math.max(o, c), l: q.low?.[i] ?? Math.min(o, c), c, v: q.volume?.[i] ?? 0 });
      });
      writeFileSync(file, JSON.stringify(out));
      return out;
    } catch (e) {
      if (attempt === 2) {
        console.error(`  ${symbol}: ${e instanceof Error ? e.message : e}`);
        return [];
      }
      await sleep(1500 * (attempt + 1));
    }
  }
  return [];
}
