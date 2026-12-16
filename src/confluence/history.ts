// Confluence score history: replays the streams that can be rebuilt from past prices (trend, market
// regime, breadth & sector, global backdrop) for each of the last ~180 sessions, with the same
// no-lookahead rules as server/confluence-eval.ts: a reading on day D uses only data known at D's
// close; for Indian stocks the US, FX, crude, yield and dollar factors use the last close BEFORE D
// (they trade after India closes) and Asia uses D itself. News is left out: past headlines aren't
// archived, so this is the same four-stream score the 10-year test measured.
// Pure except loadConfluenceHistory, which fetches through the injected ConfluenceIO.
import type { Candle } from '../api';
import { NIFTY50 } from '../market';
import { stockReport } from '../report';
import { candleDate } from '../ruleTest';
import { GLOBAL_SYMBOLS, SECTOR_INDEX, isIndianSymbol } from './build';
import { classifyRegime, regimeStream } from './regime';
import { breadthStream, combineStreams, globalStream, trendStream } from './streams';
import type { ConfluenceIO, Direction, GlobalInput, StreamKey, StreamReading } from './types';

/** Daily candles the app reads for "today" (one year): each replayed day sees the same window. */
export const HISTORY_LOOKBACK = 252;
/** Fewest past bars a replayed day needs (the 200-day average). */
const MIN_BARS = 200;
/** A factor whose last bar is older than this is treated as missing (data gap). */
const MAX_STALE_DAYS = 7;

// ------------------------------------------------------------------ dated series
export type DatedSeries = { dates: string[]; candles: Candle[] };

/** One bar per UTC calendar date (the last one wins), oldest first, positive closes only. */
export function datedSeries(cs: Candle[]): DatedSeries {
  const m = new Map<string, Candle>();
  for (const c of [...cs].sort((a, b) => a.t - b.t)) if (Number.isFinite(c.c) && c.c > 0) m.set(candleDate(c.t), c);
  const dates = [...m.keys()].sort();
  return { dates, candles: dates.map((d) => m.get(d)!) };
}

/** Index of the last bar on or before `date` (strict: strictly before), or -1. */
export function barAt(s: DatedSeries, date: string, strict = false): number {
  let lo = 0;
  let hi = s.dates.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (strict ? s.dates[mid] < date : s.dates[mid] <= date) {
      ans = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return ans;
}

/** % change of bar i vs bar i-1. */
export const dayChangeAt = (s: DatedSeries, i: number): number | undefined => (i >= 1 && i < s.candles.length ? (s.candles[i].c / s.candles[i - 1].c - 1) * 100 : undefined);

const daysBetween = (a: string, b: string) => Math.abs(Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000;

// ------------------------------------------------------------------ global backdrop on a past day
export type GlobalSeries = Partial<Record<(typeof GLOBAL_SYMBOLS)[number], DatedSeries>>;

/**
 * The global input as it was known at the close of `date`. For Indian stocks the US index, rupee,
 * crude, US 10-year and dollar use the last bar strictly before `date`; Asia uses `date` itself.
 * For US stocks every factor uses `date` (Asia and the US both close by then).
 */
export function globalInputAt(g: GlobalSeries, date: string, isIndian: boolean): GlobalInput | null {
  const pct = (sym: (typeof GLOBAL_SYMBOLS)[number], strict: boolean) => {
    const s = g[sym];
    if (!s) return undefined;
    const i = barAt(s, date, strict);
    if (i < 1 || daysBetween(s.dates[i], date) > MAX_STALE_DAYS) return undefined;
    return dayChangeAt(s, i);
  };
  const late = isIndian; // factors that trade after the Indian close
  const asia = [pct('^N225', false), pct('^HSI', false)].filter((x): x is number => x != null);
  let us10yChangeBp: number | undefined;
  const tnx = g['^TNX'];
  if (tnx) {
    const i = barAt(tnx, date, late);
    if (i >= 1 && daysBetween(tnx.dates[i], date) <= MAX_STALE_DAYS) us10yChangeBp = Math.round((tnx.candles[i].c - tnx.candles[i - 1].c) * 1000) / 10;
  }
  const input: GlobalInput = {
    isIndian,
    usIndexPct: pct('^GSPC', late),
    asiaPct: asia.length ? asia.reduce((a, b) => a + b, 0) / asia.length : undefined,
    usdinrPct: isIndian ? pct('USDINR=X', true) : undefined,
    crudePct: isIndian ? pct('CL=F', true) : undefined,
    us10yChangeBp,
    dollarIndexPct: pct('DX-Y.NYB', late),
  };
  return Object.entries(input).some(([k, v]) => k !== 'isIndian' && v != null) ? input : null;
}

// ------------------------------------------------------------------ one past session
export type ReplayInput = {
  symbol: string;
  isIndian: boolean;
  /** "Nifty 50" or "S&P 500". */
  indexLabel: string;
  stock: DatedSeries;
  index: DatedSeries;
  vix?: DatedSeries;
  sector?: { label: string; series: DatedSeries };
  globals?: GlobalSeries;
  /** Count of rising/falling index members on a date, when known (the 10-year eval has it; the app doesn't). */
  breadthAt?: (date: string) => { advancing: number; declining: number } | undefined;
};

const NEWS_OFF: StreamReading = { key: 'news', label: 'News sentiment', direction: 'neutral', score: 0, reason: 'Past headlines are not archived.', available: false };

/** The five stream readings for the stock's bar `i` (news always unavailable), or null when there is too little history. */
export function replayAt(input: ReplayInput, i: number): { date: string; close: number; streams: StreamReading[] } | null {
  const { stock, index } = input;
  if (i < MIN_BARS - 1 || i >= stock.candles.length) return null;
  const date = stock.dates[i];
  const c = stock.candles[i];
  const changePct = dayChangeAt(stock, i) ?? 0;

  const trend = trendStream(
    stockReport({
      snapshot: { symbol: input.symbol, name: input.symbol, exchange: input.isIndian ? 'NSE' : 'US', currency: input.isIndian ? 'INR' : 'USD', type: 'EQUITY', price: c.c, change: 0, changePct, high: c.h, low: c.l, marketState: 'CLOSED', time: c.t * 1000 },
      daily: stock.candles.slice(Math.max(0, i + 1 - HISTORY_LOOKBACK), i + 1),
      now: c.t * 1000,
    }),
  );

  const breadth = input.breadthAt?.(date);
  const ii = barAt(index, date);
  const sameDayIndex = ii >= 0 && index.dates[ii] === date;
  let regime: StreamReading;
  try {
    if (ii < 0) throw new Error('no index');
    const vi = input.vix ? barAt(input.vix, date) : -1;
    const vixHist = vi >= 0 ? input.vix!.candles.slice(Math.max(0, vi + 1 - 252), vi + 1).map((x) => x.c) : [];
    const vixNow = vi >= 0 && input.vix!.dates[vi] === date ? input.vix!.candles[vi].c : undefined;
    regime = regimeStream(
      classifyRegime({ index: index.candles.slice(Math.max(0, ii + 1 - 260), ii + 1), indexLabel: input.indexLabel, vix: vixNow, vixHistory: vixHist.length ? vixHist : undefined, breadth }),
    );
  } catch {
    regime = { key: 'regime', label: 'Market regime', direction: 'neutral', score: 0, reason: 'Not enough index history.', available: false };
  }

  let sector: { label: string; changePct: number; vs50dPct?: number } | undefined;
  if (input.sector) {
    const ss = input.sector.series;
    const si = barAt(ss, date);
    const sp = si >= 0 && ss.dates[si] === date ? dayChangeAt(ss, si) : undefined;
    if (sp != null) {
      const s50 = si >= 49 ? ss.candles.slice(si - 49, si + 1).reduce((a, x) => a + x.c, 0) / 50 : undefined;
      sector = { label: input.sector.label, changePct: sp, vs50dPct: s50 ? (ss.candles[si].c / s50 - 1) * 100 : undefined };
    }
  }
  const breadthReading = breadthStream({
    breadth,
    sector,
    stockChangePct: changePct,
    indexChangePct: sameDayIndex ? dayChangeAt(index, ii) : undefined,
    indexLabel: input.indexLabel,
  });
  const global = globalStream(input.globals ? globalInputAt(input.globals, date, input.isIndian) : null);
  return { date, close: c.c, streams: [trend, NEWS_OFF, regime, breadthReading, global] };
}

// ------------------------------------------------------------------ the history
export type HistoryPoint = {
  /** YYYY-MM-DD. */
  date: string;
  close: number;
  score: number;
  direction: Direction;
  aligned: number;
  of: number;
  coherence: number;
  /** Each replayed stream's score that session (−100..100), null when it had no data. News is never replayed. */
  streams: Record<'trend' | 'regime' | 'breadth' | 'global', number | null>;
};

export type ConfluenceHistory = {
  points: HistoryPoint[];
  /** How the latest direction has held up: same-direction sessions among the last `window`, and the current run. */
  stability: { window: number; same: number; direction: Direction; streak: number } | null;
  /** One plain sentence about stability, or '' when there are too few points. */
  stabilitySentence: string;
  /** What was replayed and what was left out. */
  note: string;
};

const STABILITY_WINDOW = 20;

export function stabilityOf(points: HistoryPoint[], window = STABILITY_WINDOW): ConfluenceHistory['stability'] {
  if (points.length < 2) return null;
  const last = points[points.length - 1];
  const recent = points.slice(-window);
  const same = recent.filter((p) => p.direction === last.direction).length;
  let streak = 0;
  for (let k = points.length - 1; k >= 0 && points[k].direction === last.direction; k--) streak++;
  return { window: recent.length, same, direction: last.direction, streak };
}

export function stabilitySentence(st: ConfluenceHistory['stability']): string {
  if (!st) return '';
  const lean = st.direction === 'neutral' ? 'read neutral' : `leaned ${st.direction}`;
  const run = st.streak >= 2 ? `, including the last ${st.streak} in a row` : '; the session before read differently';
  return `The price-based score has ${lean} on ${st.same} of the last ${st.window} sessions${run}.`;
}

/** Replays the last `sessions` bars of the stock. */
export function confluenceHistory(input: ReplayInput, opts?: { sessions?: number }): ConfluenceHistory {
  const sessions = Math.max(2, Math.round(opts?.sessions ?? 180));
  const n = input.stock.candles.length;
  const points: HistoryPoint[] = [];
  for (let i = Math.max(MIN_BARS - 1, n - sessions); i < n; i++) {
    const day = replayAt(input, i);
    if (!day) continue;
    const s = combineStreams(day.streams);
    const lane = (k: StreamKey) => {
      const r = day.streams.find((x) => x.key === k);
      return r && r.available ? r.score : null;
    };
    points.push({
      date: day.date,
      close: day.close,
      score: s.score,
      direction: s.direction,
      aligned: s.aligned,
      of: s.of,
      coherence: s.coherence.value,
      streams: { trend: lane('trend'), regime: lane('regime'), breadth: lane('breadth'), global: lane('global') },
    });
  }
  const stability = stabilityOf(points);
  const breadthNote = input.breadthAt ? '' : ` Breadth uses the sector index and the stock vs the ${input.indexLabel}; the daily count of rising index stocks isn't rebuilt.`;
  const note = points.length
    ? `Rebuilt from past prices with trend, market regime, breadth & sector and global backdrop. News isn't included because past headlines aren't archived, so today's score can differ.${breadthNote}`
    : 'Not enough price history to rebuild past readings.';
  return { points, stability, stabilitySentence: stabilitySentence(stability), note };
}

/** Daily count of rising/falling members from their own candles (needs at least 10 members on a date, like the eval). */
export function breadthFromMembers(members: DatedSeries[]): (date: string) => { advancing: number; declining: number } | undefined {
  const byDate = new Map<string, { advancing: number; declining: number }>();
  for (const m of members)
    for (let i = 1; i < m.candles.length; i++) {
      const p = dayChangeAt(m, i)!;
      const b = byDate.get(m.dates[i]) ?? { advancing: 0, declining: 0 };
      if (p > 0) b.advancing++;
      else if (p < 0) b.declining++;
      byDate.set(m.dates[i], b);
    }
  return (date) => {
    const b = byDate.get(date);
    return b && b.advancing + b.declining >= 10 ? b : undefined;
  };
}

/** Runs `fn` over `items` with at most `limit` in flight. */
async function pool<T, R>(items: T[], limit: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const k = next++;
      out[k] = await fn(items[k]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

// ------------------------------------------------------------------ fetching
/**
 * Fetches what the replay needs through `io`: about 2 years for the stock, index and volatility
 * index; 1 year for the sector index, the global factors and (Indian stocks) each Nifty 50 member,
 * whose daily moves give the count of rising index stocks, as in the 10-year test.
 */
export async function loadConfluenceHistory(symbol: string, io: ConfluenceIO, opts?: { sessions?: number }): Promise<ConfluenceHistory> {
  const sym = symbol.trim().toUpperCase();
  const india = isIndianSymbol(sym);
  const bench = india ? '^NSEI' : '^GSPC';
  const vixSym = india ? '^INDIAVIX' : '^VIX';
  const long = (s: string) => (io.history ? io.history(s) : io.daily(s)).catch(() => [] as Candle[]);
  const short = (s: string) => io.daily(s).catch(() => [] as Candle[]);
  const globalSyms = GLOBAL_SYMBOLS.filter((g) => india || (g !== 'USDINR=X' && g !== 'CL=F'));

  const [stock, index, vix, sectorName, ...globalCandles] = await Promise.all([
    long(sym),
    sym === bench ? Promise.resolve<Candle[]>([]) : long(bench),
    long(vixSym),
    india && io.sector ? io.sector(sym).catch(() => undefined) : Promise.resolve<string | undefined>(undefined),
    ...globalSyms.map((g) => (g === bench ? Promise.resolve<Candle[]>([]) : short(g))),
  ]);
  const stockS = datedSeries(stock);
  const indexS = sym === bench ? stockS : datedSeries(index);
  const globals: GlobalSeries = {};
  globalSyms.forEach((g, k) => {
    const cs = g === bench ? (sym === bench ? stock : index) : globalCandles[k];
    if (cs.length) globals[g] = datedSeries(cs);
  });
  const sectorMap = sectorName ? SECTOR_INDEX[sectorName] : undefined;
  const [sectorCandles, members] = await Promise.all([
    sectorMap ? short(sectorMap.symbol) : Promise.resolve<Candle[]>([]),
    india ? pool(NIFTY50, 6, (m) => (m === sym ? Promise.resolve(stock) : short(m))) : Promise.resolve<Candle[][]>([]),
  ]);
  const memberSeries = members.filter((m) => m.length > 20).map(datedSeries);
  return confluenceHistory(
    {
      symbol: sym,
      isIndian: india,
      indexLabel: india ? 'Nifty 50' : 'S&P 500',
      stock: stockS,
      index: indexS,
      vix: vix.length ? datedSeries(vix) : undefined,
      sector: sectorMap && sectorCandles.length > 60 ? { label: sectorMap.label, series: datedSeries(sectorCandles) } : undefined,
      globals,
      breadthAt: memberSeries.length >= 10 ? breadthFromMembers(memberSeries) : undefined,
    },
    opts,
  );
}
