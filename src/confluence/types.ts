// Glintick Confluence: five independent readings of a stock's situation, and how many agree.
// This file is the shared contract between the modules in src/confluence/. Change it only
// deliberately: regime.ts, sentiment.ts, montecarlo.ts, streams.ts and build.ts all depend on it.
// Everything here is data and rule-based reading, never a buy/sell recommendation.
import type { Candle, NewsItem, Snapshot } from '../api';
import type { RangeCalibration } from './calibration';
import type { TimeframeAlignment } from './timeframes';

export type Direction = 'bullish' | 'bearish' | 'neutral';
export type StreamKey = 'trend' | 'news' | 'regime' | 'breadth' | 'global';

/** One stream's reading. Streams with available=false are shown but not counted. */
export type StreamReading = {
  key: StreamKey;
  /** Display name: "Trend", "News sentiment", "Market regime", "Breadth & sector", "Global backdrop". */
  label: string;
  direction: Direction;
  /** Signed strength, -100 (strongly bearish) to +100 (strongly bullish); 0 = neutral. */
  score: number;
  /** One plain sentence with the numbers behind the reading. */
  reason: string;
  available: boolean;
  /** Optional supporting items (headlines, indicator values) shown under the reason. */
  evidence?: { text: string; source?: string; link?: string; value?: number }[];
};

// ------------------------------------------------------------------ regime (regime.ts)
export type RegimeLabel = 'calm-uptrend' | 'volatile-uptrend' | 'calm-downtrend' | 'volatile-downtrend' | 'range-bound' | 'high-stress';

export type RegimeInput = {
  /** Daily candles of the benchmark index (Nifty 50 for Indian stocks, S&P 500 for US), oldest first, ~1 year. */
  index: Candle[];
  /** "Nifty 50" or "S&P 500", used in sentences. */
  indexLabel: string;
  /** Latest volatility-index level (India VIX or VIX), if known. */
  vix?: number;
  /** Past daily closes of that volatility index (~1 year), for percentile context. */
  vixHistory?: number[];
  /** Today's breadth of the index's members, if known. */
  breadth?: { advancing: number; declining: number };
};

export type Regime = {
  label: RegimeLabel;
  trend: 'up' | 'down' | 'sideways';
  volatility: 'low' | 'normal' | 'high';
  /** One or two plain sentences, e.g. "Nifty 50 is 4.2% above its 200-day average with India VIX at 13 (low)". */
  description: string;
  facts: {
    indexVs200dPct?: number;
    indexVs50dPct?: number;
    realizedVol20dPct?: number;
    realizedVolPercentile?: number;
    vix?: number;
    vixPercentile?: number;
    breadthPct?: number;
  };
};

// ------------------------------------------------------------------ news sentiment (sentiment.ts)
export type Headline = Pick<NewsItem, 'title'> & Partial<Pick<NewsItem, 'source' | 'link' | 'time'>>;
export type ScoredHeadline = Headline & { score: number; matched: string[] };

export type SentimentResult = {
  /** -1 (clearly negative) to +1 (clearly positive), recency-weighted average. */
  score: number;
  direction: Direction;
  /** Headlines used after de-duplication. */
  count: number;
  /** Scored headlines, most influential first. */
  headlines: ScoredHeadline[];
  method: 'lexicon' | 'llm';
};

// ------------------------------------------------------------------ price range simulation (montecarlo.ts)
export type MonteCarloResult = {
  days: number;
  paths: number;
  lookbackDays: number;
  start: number;
  /** Simulated price after `days` trading days. */
  percentiles: { p5: number; p25: number; p50: number; p75: number; p95: number };
  /** Share of paths ending above the start price (0..1). */
  probAbove: number;
  method: 'bootstrap';
  /** True when blocks were drawn only from days with volatility like today's. */
  volMatched?: boolean;
  seed: number;
};

// ------------------------------------------------------------------ inputs for the other streams (streams.ts)
export type BreadthInput = {
  /** Index members' breadth today. */
  breadth?: { advancing: number; declining: number };
  /** The stock's sector index today, if it maps to one (e.g. NIFTY IT). */
  /** `lastClose`: the move is from the latest daily close, not live today. */
  sector?: { label: string; changePct: number; vs50dPct?: number; lastClose?: boolean };
  stockChangePct?: number;
  indexChangePct?: number;
  indexLabel: string;
};

export type GlobalInput = {
  /** True for Indian listings: global factors are read for their effect on India. */
  isIndian: boolean;
  /** Day % changes; any may be missing. */
  usIndexPct?: number; // S&P 500 (or its futures when US is closed)
  asiaPct?: number; // Nikkei / Hang Seng average
  usdinrPct?: number; // + means rupee weaker
  crudePct?: number;
  us10yChangeBp?: number; // basis points
  dollarIndexPct?: number;
};

export type CoherenceGrade = 'A' | 'B' | 'C' | 'D';

/** How strongly the streams agree, not just how many: net agreement weighted by strength. */
export type Coherence = {
  /**
   * 0..100. Net agreement (|Σ scores| ÷ Σ |scores|, so 100 = every reading points one way and
   * 0 = they cancel out), discounted when the average strength is under 30.
   */
  value: number;
  /** A ≥ 75, B ≥ 50, C ≥ 25, D below. */
  grade: CoherenceGrade;
  /** Average absolute stream score, 0..100. */
  strength: number;
  /** Share of the combined strength on the leading side, 50..100 (0 when every reading is flat). */
  agreement: number;
  /** One plain sentence. */
  sentence: string;
};

export type ConfluenceSummary = {
  /** 0..100: 50 = no edge, higher = streams agree bullish, lower = agree bearish. */
  score: number;
  direction: Direction;
  /** How many available streams point the same way as `direction` (neutral streams don't count). */
  aligned: number;
  /** Available streams. */
  of: number;
  /** One sentence, e.g. "4 of 5 streams lean bullish: trend, news, regime and breadth." */
  headline: string;
  coherence: Coherence;
};

export type ConfluenceBacktest = {
  /** Rule tested, e.g. "price-based confluence ≥ 2 of 3 bullish". */
  rule: string;
  horizonDays: number;
  signals: number;
  avgReturnPct: number | null;
  upPct: number | null;
  baselineAvgPct: number | null;
  baselineUpPct: number | null;
  caveat: string;
};

export type ConfluenceResult = {
  symbol: string;
  name: string;
  currency: string;
  price: number;
  changePct: number;
  asOf: string;
  streams: StreamReading[];
  summary: ConfluenceSummary;
  regime?: Regime;
  range?: MonteCarloResult;
  /** How often this stock's simulated range held the real price at past dates. */
  calibration?: RangeCalibration;
  backtest?: ConfluenceBacktest;
  /** Trend on the daily, weekly and monthly charts and whether they agree (needs ~2 years of history). */
  timeframes?: TimeframeAlignment;
  disclaimer: string;
};

/** Data access injected into build.ts so the MCP server and the app can each supply their own. */
export type ConfluenceIO = {
  quotes: (symbols: string[]) => Promise<Record<string, Snapshot>>;
  daily: (symbol: string) => Promise<Candle[]>;
  news: (query: string, region: 'IN' | 'US') => Promise<Headline[]>;
  /** Optional: ~2 years of daily candles, used only by the historical check (falls back to `daily`). */
  history?: (symbol: string) => Promise<Candle[]>;
  /** Optional: company sector ("Technology", "Financial Services" ...) to pick a sector index. */
  sector?: (symbol: string) => Promise<string | undefined>;
  /** Optional LLM headline scoring (server only); falls back to the lexicon when absent or null. */
  llmSentiment?: (headlines: Headline[], company: string) => Promise<SentimentResult | null>;
};

export const CONFLUENCE_DISCLAIMER = 'Confluence shows how many independent readings agree. It is data and rule-based calculation, not investment advice or a forecast.';
