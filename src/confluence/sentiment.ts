// News sentiment from headlines, with every score traceable to the words that produced it.
// OWNER: sentiment agent. Contract in ./types.ts.
// Pure: no network, no React Native. Data and rule-based reading only, never buy/sell advice.
import type { Direction, Headline, ScoredHeadline, SentimentResult, StreamReading } from './types';

// ------------------------------------------------------------------ lexicon
// Each entry: [pattern, weight, theme]. A pattern is space-separated tokens; "a|b" means either
// word at that position. Text is lower-cased and split on anything that isn't a letter, digit or %,
// so "52-week high" is the three tokens "52 week high". Longer phrases are matched first and claim
// their words, so "net loss narrows" (+) wins over "net loss" (-), and "target cut" over "cut".
// Stronger verbs carry bigger weights; plain price moves sit around ±1.
type Entry = readonly [pattern: string, weight: number, theme: string];

const RESULT_NOUNS = 'profit|profits|pat|earnings|revenue|revenues|sales|income|ebitda|margin|margins';
const RESULT_UP = 'rises|rise|rose|jumps|jump|jumped|surges|surge|surged|soars|soared|grows|grew|climbs|climbed|increases|increased|up|doubles|doubled|beat|beats|improves|improved';
const RESULT_DOWN = 'falls|fall|fell|drops|drop|dropped|declines|decline|declined|slumps|slumped|plunges|plunged|dips|dipped|down|shrinks|shrank|slides|slid|tanks|tanked|halves|halved|miss|misses|missed';
const ESTIMATES = 'estimates|estimate|expectations|forecasts|forecast|street|consensus';
const OUTLOOK = 'guidance|outlook|forecast';

const LEXICON: readonly Entry[] = [
  // ---- price moves, up
  ['soars|soar|soared|soaring', 2.0, 'price gains'],
  ['skyrockets|skyrocketed|rockets|rocketed', 2.0, 'price gains'],
  ['surges|surge|surged|surging', 1.8, 'price gains'],
  ['zooms|zoomed|zoom', 1.8, 'price gains'],
  ['rallies|rallied|rally|rallying', 1.6, 'price gains'],
  ['jumps|jumped|jump|jumping', 1.5, 'price gains'],
  ['spurts|spurted|spurt', 1.4, 'price gains'],
  ['extends|extended gains|rally', 1.1, 'price gains'],
  ['rises|rise|rose|rising', 1.0, 'price gains'],
  ['climbs|climbed|climb|climbing', 1.0, 'price gains'],
  ['rebounds|rebounded|rebound', 1.0, 'price gains'],
  ['gains|gain|gained|gaining', 0.9, 'price gains'],
  ['recovers|recovered', 0.8, 'price gains'],
  ['advances|advanced', 0.7, 'price gains'],
  ['edges|edged|inches|inched higher|up', 0.5, 'price gains'],
  ['snaps|snapped|ends|breaks losing streak', 0.8, 'price gains'],
  ['winning streak', 0.8, 'price gains'],
  ['multibagger', 0.8, 'price gains'],
  // ---- price moves, down
  ['crashes|crashed|crash', -2.0, 'price falls'],
  ['plummets|plummeted|plummet', -2.0, 'price falls'],
  ['nosedives|nosedived|nosedive', -2.0, 'price falls'],
  ['plunges|plunged|plunge|plunging', -1.8, 'price falls'],
  ['tanks|tanked', -1.8, 'price falls'],
  ['slumps|slumped|slump', -1.6, 'price falls'],
  ['tumbles|tumbled|tumble', -1.6, 'price falls'],
  ['hammered|battered|pummelled|pummeled', -1.6, 'price falls'],
  ['sinks|sank|sink', -1.4, 'price falls'],
  ['sell off|selloff|selling pressure', -1.2, 'price falls'],
  ['extends|extended losses|decline|fall|slide', -1.1, 'price falls'],
  ['falls|fall|fell|falling', -1.0, 'price falls'],
  ['drops|drop|dropped|dropping', -1.0, 'price falls'],
  ['slides|slid|slide', -1.0, 'price falls'],
  ['declines|decline|declined|declining', -0.9, 'price falls'],
  ['sheds|shed|loses', -0.9, 'price falls'],
  ['slips|slipped|slip', -0.8, 'price falls'],
  ['losing streak', -0.8, 'price falls'],
  ['snaps|snapped|ends|breaks winning streak', -0.8, 'price falls'],
  ['dips|dipped|dip', -0.7, 'price falls'],
  ['edges|edged|inches|inched lower|down', -0.5, 'price falls'],
  ['under pressure', -0.7, 'price falls'],
  ['profit booking|taking', -0.6, 'price falls'],
  // ---- highs, lows, circuits (Indian price-band limits)
  ['record|lifetime high|highs', 1.5, 'record highs'],
  ['all time high|highs', 1.5, 'record highs'],
  ['52 week high|highs', 1.2, 'record highs'],
  ['fresh|new high|highs', 1.2, 'record highs'],
  ['upper circuit', 1.5, 'upper circuits'],
  ['record|lifetime low|lows', -1.5, 'new lows'],
  ['all time low|lows', -1.5, 'new lows'],
  ['52 week low|lows', -1.2, 'new lows'],
  ['multi year low|lows', -1.2, 'new lows'],
  ['fresh|new low|lows', -1.2, 'new lows'],
  ['lower circuit', -1.5, 'lower circuits'],
  // ---- results
  [`${RESULT_NOUNS} ${RESULT_UP}`, 1.4, 'strong results'],
  [`net ${RESULT_NOUNS} ${RESULT_UP}`, 1.4, 'strong results'],
  [`${RESULT_NOUNS} ${RESULT_DOWN}`, -1.4, 'weak results'],
  [`net ${RESULT_NOUNS} ${RESULT_DOWN}`, -1.4, 'weak results'],
  [`beats|beat|tops|topped|exceeds|exceeded|surpasses ${ESTIMATES}`, 1.5, 'results beating estimates'],
  [`beats|beat street ${ESTIMATES}`, 1.5, 'results beating estimates'],
  [`misses|miss|missed ${ESTIMATES}`, -1.5, 'results missing estimates'],
  [`misses|miss|missed street ${ESTIMATES}`, -1.5, 'results missing estimates'],
  ['falls|fell short of', -1.2, 'results missing estimates'],
  ['beats|beat', 0.8, 'results beating estimates'],
  ['misses|miss|missed', -0.8, 'results missing estimates'],
  ['record profit|profits|revenue|revenues|sales|earnings|income', 1.5, 'strong results'],
  ['highest ever', 1.0, 'strong results'],
  ['net loss|losses', -1.3, 'losses'],
  ['posts|reports|posted|reported loss|losses', -1.3, 'losses'],
  ['loss|losses widens|widen|widened', -1.4, 'losses'],
  ['net loss|losses widens|widen|widened', -1.4, 'losses'],
  ['loss|losses narrows|narrow|narrowed', 0.8, 'strong results'],
  ['net loss|losses narrows|narrow|narrowed', 0.8, 'strong results'],
  ['loss|losses', -0.7, 'losses'],
  ['margin|margins expansion', 1.0, 'strong results'],
  ['margin|margins pressure|contraction|squeeze', -1.0, 'weak results'],
  ['turnaround', 0.8, 'strong results'],
  ['debt free', 0.8, 'strong results'],
  ['stellar|blockbuster', 1.0, 'strong results'],
  ['disappoints|disappointing|disappointed', -1.0, 'weak results'],
  ['dismal', -1.2, 'weak results'],
  // ---- guidance and demand
  [`raises|raised|hikes|hiked|ups|lifts|lifted|upgrades ${OUTLOOK}`, 1.4, 'raised guidance'],
  [`${OUTLOOK} raised|hiked|upgraded`, 1.4, 'raised guidance'],
  [`cuts|cut|lowers|lowered|slashes|slashed|trims|trimmed ${OUTLOOK}`, -1.4, 'guidance cuts'],
  [`${OUTLOOK} cut|lowered|slashed|trimmed`, -1.4, 'guidance cuts'],
  ['strong|healthy demand', 1.0, 'strong demand'],
  ['robust demand', 1.1, 'strong demand'],
  ['demand surge|surges|boost', 1.0, 'strong demand'],
  ['weak|weaker|soft|tepid demand', -1.0, 'weak demand'],
  ['subdued|muted demand', -0.8, 'weak demand'],
  ['demand slowdown', -1.0, 'weak demand'],
  ['slowdown', -0.8, 'weak demand'],
  ['tailwinds|tailwind', 0.7, 'tailwinds'],
  ['headwinds|headwind', -0.7, 'headwinds'],
  // ---- analyst calls
  ['rating upgrade|upgraded', 1.4, 'rating upgrades'],
  ['upgrade|upgrades|upgraded', 1.2, 'rating upgrades'],
  ['rating downgrade|downgraded', -1.4, 'rating downgrades'],
  ['downgrade|downgrades|downgraded', -1.2, 'rating downgrades'],
  ['target|targets raised|hiked|increased', 1.0, 'target price raises'],
  ['target price raised|hiked|increased', 1.0, 'target price raises'],
  ['raises|raised|hikes|hiked|ups|lifts|lifted target|targets', 1.0, 'target price raises'],
  ['target|targets cut|lowered|slashed|reduced', -1.0, 'target price cuts'],
  ['target price cut|lowered|slashed|reduced', -1.0, 'target price cuts'],
  ['cuts|cut|lowers|lowered|slashes|slashed|trims|trimmed target|targets', -1.0, 'target price cuts'],
  ['buy rating|call', 0.8, 'buy ratings'],
  ['sell rating|call', -0.8, 'sell ratings'],
  ['outperform|outperforms|outperformed', 0.7, 'buy ratings'],
  ['underperform|underperforms|underperformed', -0.7, 'sell ratings'],
  ['overweight', 0.6, 'buy ratings'],
  ['underweight', -0.6, 'sell ratings'],
  ['bullish', 0.8, 'bullish calls'],
  ['bearish', -0.8, 'bearish calls'],
  // ---- orders and contracts (Indian headlines: "X bags Rs 500 crore order")
  ['receives|received|gets|bags|bagged|wins|won|secures|secured|lands|bag|win order|orders|contract|contracts', 1.3, 'order wins'],
  ['order win|wins', 1.2, 'order wins'],
  ['bags|bagged', 1.3, 'order wins'],
  ['new order|orders', 1.0, 'order wins'],
  ['order inflow|inflows', 1.0, 'order wins'],
  ['l1 bidder', 1.0, 'order wins'],
  ['lowest bidder', 1.0, 'order wins'],
  ['letter of award|intent', 1.0, 'order wins'],
  ['secures|secured', 0.9, 'order wins'],
  ['wins|won', 0.8, 'order wins'],
  ['order book', 0.4, 'order wins'],
  // ---- corporate actions and stakes
  ['buyback|buybacks', 1.2, 'buybacks'],
  ['buy back', 1.2, 'buybacks'],
  ['special dividend', 1.0, 'dividends'],
  ['dividend|dividends', 0.6, 'dividends'],
  ['bonus issue|shares', 1.0, 'bonus issues'],
  ['bonus', 0.4, 'bonus issues'],
  ['stock|share split', 0.6, 'stock splits'],
  ['rights issue', -0.3, 'rights issues'],
  ['offer for sale', -0.5, 'stake sales'],
  ['ofs', -0.5, 'stake sales'],
  ['block deal|deals', -0.4, 'block deals'],
  ['stake sale', -0.7, 'stake sales'],
  ['sells|sold|offloads|offloaded|dilutes|diluted|trims|trimmed|pares stake', -0.7, 'stake sales'],
  ['stake buy', 0.8, 'stake buys'],
  ['buys|bought|raises|raised|hikes|hiked|ups|increases|increased|acquires|acquired stake', 0.9, 'stake buys'],
  ['acquires|acquired|acquire', 0.7, 'acquisitions'],
  ['acquisition|acquisitions', 0.5, 'acquisitions'],
  ['demerger', 0.4, 'demergers'],
  ['merger', 0.3, 'mergers'],
  ['pledge|pledged|pledges', -0.6, 'share pledges'],
  ['revoke|revokes|revoked|release|releases|released|reduce|reduces|reduced pledge|pledges', 0.6, 'pledge releases'],
  ['pledge|pledges revoked|released|reduced', 0.6, 'pledge releases'],
  // ---- approvals, expansion
  ['approval|approvals', 1.0, 'approvals'],
  ['nod', 0.9, 'approvals'],
  ['approves|approved', 0.6, 'approvals'],
  ['zero observations', 1.0, 'approvals'],
  ['warning letter', -1.5, 'regulatory trouble'],
  ['import alert', -1.5, 'regulatory trouble'],
  ['form 483', -0.8, 'regulatory trouble'],
  ['capacity expansion', 1.0, 'expansion'],
  ['expansion|expands|expand|expanding', 0.7, 'expansion'],
  ['new plant|facility', 0.6, 'expansion'],
  ['launches|launch|launched', 0.4, 'launches'],
  ['partnership|partners|collaboration', 0.5, 'partnerships'],
  ['tie up|ups', 0.5, 'partnerships'],
  ['strikes|strike|struck|inks|inked|signs|signed deal|deals|pact|agreement', 0.6, 'partnerships'],
  ['ties up', 0.5, 'partnerships'],
  ['joint venture', 0.5, 'partnerships'],
  // ---- regulators, legal, governance
  ['sebi probe', -1.5, 'regulatory trouble'],
  ['sebi notice', -1.3, 'regulatory trouble'],
  ['show cause notice', -1.2, 'regulatory trouble'],
  ['sebi order|orders', -0.8, 'regulatory trouble'],
  ['probe|probes|probed|investigation', -1.2, 'regulatory trouble'],
  ['tax|gst demand|notice', -0.9, 'regulatory trouble'],
  ['raid|raids|raided', -1.4, 'raids'],
  ['fraud|frauds|fraudulent', -1.8, 'fraud or default'],
  ['scam', -1.8, 'fraud or default'],
  ['default|defaults|defaulted', -1.6, 'fraud or default'],
  ['insolvency|bankruptcy|bankrupt', -1.8, 'fraud or default'],
  ['nclt', -0.8, 'fraud or default'],
  ['resigns|resigned|resignation|quits|quit', -1.0, 'management exits'],
  ['steps|stepped down', -1.0, 'management exits'],
  ['layoffs|layoff|retrenchment', -0.8, 'layoffs'],
  ['lays|laid off', -0.8, 'layoffs'],
  ['job cuts', -0.8, 'layoffs'],
  ['recall|recalls|recalled', -1.0, 'recalls'],
  ['penalty|penalties|fined|fines|penalised|penalized', -0.9, 'penalties'],
  ['fine', -0.7, 'penalties'],
  ['ban|bans|banned', -1.1, 'bans'],
  ['lawsuit|lawsuits|sued|sues|litigation', -0.8, 'lawsuits'],
  ['strike|strikes', -0.7, 'disruptions'],
  ['shutdown', -0.9, 'disruptions'],
  ['shut down', -0.9, 'disruptions'],
  ['catches fire', -1.0, 'disruptions'],
  // ---- tone
  ['strong|stronger|robust|solid', 0.5, 'strong fundamentals'],
  ['weak|weaker|weakness', -0.6, 'weakness'],
  ['muted|subdued', -0.4, 'weakness'],
  ['lifts|lifted|boosts|boosted|boost', 0.7, 'tailwinds'],
  ['drags|dragged|drag', -0.8, 'headwinds'],
  ['hurt|hurts', -0.8, 'headwinds'],
  ['optimistic|upbeat', 0.6, 'optimism'],
  ['pessimistic|gloomy', -0.6, 'worries'],
  ['concern|concerns|worries|worry|fears|fear', -0.6, 'worries'],
  ['uncertainty', -0.5, 'worries'],
];

/** Words that flip and dampen a term within 3 words after them ("fails to beat estimates"). */
const NEGATORS = new Set(['not', 'no', 'never', 'without', 'nor', 'denies', 'denied', 'deny', 'unlikely', 'fails', 'failed', 'fail', 'cannot', 'cant', 'dont', 'doesnt', 'didnt', 'wont', 'isnt', 'arent']);
/** Words that dampen a term within 4 words after them ("may announce buyback"). */
const HEDGES = new Set(['may', 'might', 'could', 'likely', 'possibly', 'reportedly', 'mulls', 'considers', 'considering', 'eyes', 'plans', 'seen', 'expected', 'rumour', 'rumor', 'speculation']);
const NEGATION_WINDOW = 3;
const HEDGE_WINDOW = 4;
const NEGATION_FACTOR = -0.5;
const HEDGE_FACTOR = 0.6;
const QUESTION_FACTOR = 0.7;
/** score = tanh(SQUASH × sum of weights): one plain move (±1) ≈ ±0.54, a strong verb (±2) ≈ ±0.83. */
const SQUASH = 0.6;

type Compiled = { alts: Set<string>[]; weight: number; theme: string };
const COMPILED: Compiled[] = LEXICON.map(([pattern, weight, theme]) => ({
  alts: pattern.split(' ').map((slot) => new Set(slot.split('|'))),
  weight,
  theme,
}))
  // Longest phrases first; among equals, the stronger weight.
  .sort((a, b) => b.alts.length - a.alts.length || Math.abs(b.weight) - Math.abs(a.weight));

/** Number of lexicon patterns, and of distinct words and phrases they expand to. */
export const LEXICON_SIZE = {
  patterns: LEXICON.length,
  forms: COMPILED.reduce((n, c) => n + c.alts.reduce((m, s) => m * s.size, 1), 0),
};

/** Lower-case word tokens: letters, digits and %, possessives and apostrophes removed. */
export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/['’]s\b/g, '')
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9%]+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean);
}

type Hit = { pos: number; text: string; weight: number; theme: string; negated: boolean; hedged: boolean };

/** Every lexicon term found in a title, with its weight after negation and hedging. */
function matchTitle(title: string): Hit[] {
  const toks = tokenize(title);
  const used = new Array<boolean>(toks.length).fill(false);
  const hits: Hit[] = [];
  for (const c of COMPILED) {
    const n = c.alts.length;
    for (let i = 0; i + n <= toks.length; i++) {
      let ok = true;
      for (let k = 0; k < n; k++) {
        if (used[i + k] || !c.alts[k].has(toks[i + k])) {
          ok = false;
          break;
        }
      }
      if (!ok) continue;
      for (let k = 0; k < n; k++) used[i + k] = true;
      const before = (w: number) => toks.slice(Math.max(0, i - w), i);
      const negated = before(NEGATION_WINDOW).some((t) => NEGATORS.has(t));
      const hedged = before(HEDGE_WINDOW).some((t) => HEDGES.has(t));
      let weight = c.weight;
      if (negated) weight *= NEGATION_FACTOR;
      if (hedged) weight *= HEDGE_FACTOR;
      hits.push({ pos: i, text: toks.slice(i, i + n).join(' '), weight, theme: c.theme, negated, hedged });
      i += n - 1;
    }
  }
  return hits.sort((a, b) => a.pos - b.pos);
}

const r3 = (x: number) => Math.round(x * 1000) / 1000 || 0;
const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

/** Scores one headline: -1..1 and the phrases that matched ("not beats estimates" when negated, "may buyback" when hedged). */
export function scoreHeadline(title: string): { score: number; matched: string[] } {
  const hits = matchTitle(title);
  if (!hits.length) return { score: 0, matched: [] };
  let sum = hits.reduce((a, h) => a + h.weight, 0);
  if (title.trim().endsWith('?')) sum *= QUESTION_FACTOR;
  const matched = hits.map((h) => (h.negated ? `not ${h.text}` : h.hedged ? `maybe ${h.text}` : h.text));
  return { score: r3(Math.tanh(SQUASH * sum)), matched };
}

// ------------------------------------------------------------------ filtering, de-duplication, weighting
const GENERIC: RegExp[] = [
  /\b(share|stock) price (today|live|target|chart|history|forecast|prediction)\b/i,
  /\bprice (today|live)\b/i,
  /\blive (updates?|blog|news)\b/i,
  /\boutlook for (the )?(week|day|month)\b/i,
  /\btop (gainers|losers)\b/i,
  /\bgainers (and|&) losers\b/i,
  /\b(stocks?|shares?) to (buy|watch|sell|trade)\b/i,
  /\bstocks? in (news|focus|the news)\b/i,
  /\bbuzzing stocks?\b/i,
  /\btrade set ?up\b/i,
  /\bstock market today\b/i,
  /\bmarket (live|wrap|closing bell)\b/i,
  /\bmost active (stocks|shares)\b/i,
];

/** True for quote pages, market round-ups and lists that say nothing about the company itself. */
export function isGenericTitle(title: string): boolean {
  return GENERIC.some((re) => re.test(title));
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Title without the " - Source" tail Google News appends. */
export function cleanTitle(h: Headline): string {
  let t = h.title.trim();
  if (h.source) t = t.replace(new RegExp(`\\s+[-–—|]\\s+${escapeRe(h.source.trim())}\\s*$`, 'i'), '');
  return t.trim();
}

const COMPANY_STOPWORDS = new Set(['the', 'ltd', 'limited', 'inc', 'corp', 'corporation', 'co', 'company', 'plc', 'and', 'of', 'group', 'ns', 'bo']);

/** First significant word of a company name ("The Tata Power Company Ltd" → "tata"), or undefined. */
export function companyKey(company: string | undefined): string | undefined {
  if (!company) return undefined;
  return tokenize(company).find((t) => t.length >= 2 && !COMPANY_STOPWORDS.has(t) && !/^\d+$/.test(t));
}

export type PreparedHeadline = { headline: Headline; text: string; weight: number };

export const DEFAULT_HALF_LIFE_HOURS = 36;
/** Weight of a headline with no timestamp. */
const UNDATED_WEIGHT = 0.5;
/** Weight factor for a headline that doesn't name the company. */
const OFF_TOPIC_FACTOR = 0.5;
/** Headlines sharing their first this-many words are treated as the same story. */
const DEDUPE_WORDS = 8;

/**
 * Drops generic titles, keeps the newest of near-identical headlines (same first 8 words after
 * normalising case and punctuation), and weights each one:
 *   recency: 0.5 ^ (age hours / half-life), 1 for future times, 0.5 when undated;
 *   company: ×0.5 when the title doesn't contain the company's first significant word.
 */
export function prepareHeadlines(headlines: Headline[], opts?: { company?: string; aliases?: string[]; now?: number; halfLifeHours?: number }): PreparedHeadline[] {
  const now = opts?.now ?? Date.now();
  const halfLife = opts?.halfLifeHours && opts.halfLifeHours > 0 ? opts.halfLifeHours : DEFAULT_HALF_LIFE_HOURS;
  const key = companyKey(opts?.company);
  // Other names that count as naming the company, e.g. the ticker ("TCS" for Tata Consultancy Services).
  const aliases = (opts?.aliases ?? []).map((a) => a.toLowerCase()).filter((a) => a.length >= 2);

  const kept: { headline: Headline; text: string }[] = [];
  const byKey = new Map<string, number>();
  for (const h of headlines) {
    if (!h || typeof h.title !== 'string') continue;
    const text = cleanTitle(h);
    const toks = tokenize(text);
    if (!toks.length || isGenericTitle(text)) continue;
    const dupKey = toks.slice(0, DEDUPE_WORDS).join(' ');
    const at = byKey.get(dupKey);
    if (at === undefined) {
      byKey.set(dupKey, kept.length);
      kept.push({ headline: h, text });
    } else {
      const old = kept[at].headline.time;
      const t = h.time;
      if (t != null && Number.isFinite(t) && (old == null || !Number.isFinite(old) || t > old)) kept[at] = { headline: h, text };
    }
  }

  const prepared = kept.map(({ headline, text }) => {
    const t = headline.time;
    let weight = UNDATED_WEIGHT;
    if (t != null && Number.isFinite(t)) {
      const ageH = Math.max(0, now - t) / 3_600_000;
      weight = Math.pow(0.5, ageH / halfLife);
    }
    const words = tokenize(text);
    const named = Boolean((key && words.some((w) => w === key || (key.length >= 4 && w.startsWith(key)))) || aliases.some((a) => words.includes(a)));
    if ((key || aliases.length) && !named) weight *= OFF_TOPIC_FACTOR;
    return { headline, text, weight, named };
  });
  // When enough headlines actually name the company, leave out the ones that don't (search results
  // often include peers' news); otherwise keep them at a discount.
  const onTopic = prepared.filter((p) => p.named);
  const use = (key || aliases.length) && onTopic.length >= 3 ? onTopic : prepared;
  return use.map(({ headline, text, weight }) => ({ headline, text, weight }));
}

// ------------------------------------------------------------------ aggregation
export const BULLISH_AT = 0.15;
/** Neutral headlines count at this share of their weight in the denominator: they pull the score toward 0 a little. */
const NEUTRAL_PULL = 0.5;

export function sentimentDirection(score: number): Direction {
  return score >= BULLISH_AT ? 'bullish' : score <= -BULLISH_AT ? 'bearish' : 'neutral';
}

/**
 * Weighted mean of headline scores. Every headline is in the mean: scored ones at their full weight,
 * neutral (score 0) ones at half their weight, so a pile of neutral news softens a lean without
 * erasing it. Headlines come back sorted by |score × weight|, most influential first.
 */
export function aggregateSentiment(items: { headline: Headline; score: number; matched: string[]; weight: number }[], method: SentimentResult['method']): SentimentResult {
  let num = 0;
  let den = 0;
  for (const it of items) {
    num += it.score * it.weight;
    den += it.score === 0 ? it.weight * NEUTRAL_PULL : it.weight;
  }
  const score = den > 0 ? r3(clamp(num / den, -1, 1)) : 0;
  const ranked = items
    .map((it, i) => ({ it, i, impact: Math.abs(it.score * it.weight) }))
    .sort((a, b) => b.impact - a.impact || a.i - b.i)
    .map(({ it }): ScoredHeadline => ({ ...it.headline, score: it.score, matched: it.matched }));
  return { score, direction: sentimentDirection(score), count: items.length, headlines: ranked, method };
}

/** Recency-weighted, de-duplicated sentiment across headlines (lexicon method). */
export function lexiconSentiment(headlines: Headline[], opts?: { company?: string; aliases?: string[]; now?: number; halfLifeHours?: number }): SentimentResult {
  const prepared = prepareHeadlines(headlines, opts);
  return aggregateSentiment(
    prepared.map((p) => ({ headline: p.headline, weight: p.weight, ...scoreHeadline(p.text) })),
    'lexicon',
  );
}

// ------------------------------------------------------------------ stream
const LABEL = 'News sentiment';
/** A headline counts as positive/negative in the reason above this |score|. */
const COUNT_AT = 0.1;

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);
const joinAnd = (xs: string[]) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);

/** The themes that drove a lexicon lean, strongest first ("order wins", "rating upgrades"). */
function leadThemes(result: SentimentResult, sign: 1 | -1): string[] {
  const totals = new Map<string, number>();
  for (const h of result.headlines) {
    if (Math.sign(h.score) !== sign) continue;
    for (const hit of matchTitle(cleanTitle(h))) {
      if (Math.sign(hit.weight) !== sign) continue;
      totals.set(hit.theme, (totals.get(hit.theme) ?? 0) + Math.abs(hit.weight) * Math.abs(h.score));
    }
  }
  return [...totals.entries()].sort((a, b) => b[1] - a[1]).slice(0, 2).map(([t]) => t);
}

/** Sentiment as a Confluence stream, citing the most influential headlines as evidence. */
export function sentimentStream(result: SentimentResult | null): StreamReading {
  if (!result || result.count <= 0 || !result.headlines.length) {
    return { key: 'news', label: LABEL, direction: 'neutral', score: 0, reason: 'No recent headlines to read.', available: false };
  }
  const score = Math.round(clamp(result.score * 100, -100, 100)) || 0;
  const direction = sentimentDirection(result.score);
  const pos = result.headlines.filter((h) => h.score > COUNT_AT).length;
  const neg = result.headlines.filter((h) => h.score < -COUNT_AT).length;
  const n = result.count;

  const subject = `${n} recent ${plural(n, 'headline', 'headlines')}`;
  let body: string;
  if (direction === 'bullish') body = `${subject} ${plural(n, 'leans', 'lean')} positive (${pos} positive, ${neg} negative)`;
  else if (direction === 'bearish') body = `${subject} ${plural(n, 'leans', 'lean')} negative (${pos} positive, ${neg} negative)`;
  else if (pos + neg === 0) body = `${subject} ${plural(n, 'reads', 'read')} neutral (none clearly positive or negative)`;
  else body = `${subject} ${plural(n, 'shows', 'show')} no clear lean (${pos} positive, ${neg} negative)`;

  let tail = '';
  if (result.method === 'llm') tail = ', scored by AI';
  else if (direction !== 'neutral') {
    const themes = leadThemes(result, direction === 'bullish' ? 1 : -1);
    if (themes.length) tail = `, led by ${joinAnd(themes)}`;
  }

  const evidence = result.headlines.slice(0, 3).map((h) => ({
    text: h.title,
    ...(h.source ? { source: h.source } : {}),
    ...(h.link ? { link: h.link } : {}),
    value: Math.round(h.score * 100) / 100 || 0,
  }));

  return { key: 'news', label: LABEL, direction, score, reason: `${body}${tail}.`, available: true, ...(evidence.length ? { evidence } : {}) };
}
