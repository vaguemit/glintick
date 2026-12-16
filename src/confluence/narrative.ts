// Cited narrative: a short plain-English reading of a Confluence result where every sentence names
// the numbered facts it rests on. Two writers share one set of facts:
// - ruleNarrative: deterministic, free, on-device;
// - an AI writer on the server (server/narrative.ts), whose output must pass checkNarrative:
//   every sentence cites at least one real fact, every number in it appears in a cited fact, and
//   no sentence tells anyone to buy, sell, hold or avoid anything.
// Pure: no network, no clock.
import type { ConfluenceHistory } from './history';
import { rangeSentence } from './montecarlo';
import { scorecardSentence } from './scorecard';
import type { ConfluenceResult, StreamReading } from './types';

export type NarrativeFactKind = 'summary' | 'coherence' | 'timeframes' | 'stream' | 'headline' | 'regime' | 'range' | 'history' | 'scorecard';
export type NarrativeFact = { id: number; kind: NarrativeFactKind; text: string; source?: string; link?: string };
export type NarrativeSentence = { text: string; cites: number[] };
export type Narrative = { sentences: NarrativeSentence[]; facts: NarrativeFact[]; method: 'rules' | 'llm'; model?: string };

/** Most facts sent anywhere (keeps prompts small and the sources list readable). */
export const MAX_FACTS = 30;
const MAX_HEADLINES = 4;

const signed = (n: number) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${Math.abs(Math.round(n))}`;
const dropDot = (s: string) => s.replace(/[.\s]+$/, '');

/** The numbered facts behind a Confluence result (and its history, when loaded). */
export function narrativeFacts(r: ConfluenceResult, history?: ConfluenceHistory | null): NarrativeFact[] {
  const facts: Omit<NarrativeFact, 'id'>[] = [];
  const sm = r.summary;
  facts.push({ kind: 'summary', text: `${dropDot(sm.headline)}. Confluence score ${sm.score} of 100 (50 means no edge).` });
  facts.push({ kind: 'coherence', text: `Coherence ${sm.coherence.value} of 100, grade ${sm.coherence.grade}: ${sm.coherence.sentence}` });
  if (r.timeframes?.readings.length)
    facts.push({ kind: 'timeframes', text: `Timeframes: ${r.timeframes.sentence} ${r.timeframes.readings.map((t) => `${t.timeframe[0].toUpperCase()}${t.timeframe.slice(1)}: ${t.detail}.`).join(' ')}` });
  for (const st of r.streams) {
    facts.push({ kind: 'stream', text: st.available ? `${st.label}: ${st.direction} (${signed(st.score)}). ${st.reason}` : `${st.label}: no data. ${st.reason}` });
  }
  const news = r.streams.find((x) => x.key === 'news');
  if (news?.available)
    for (const e of (news.evidence ?? []).slice(0, MAX_HEADLINES))
      facts.push({ kind: 'headline', text: `Headline: "${e.text}"${e.source ? ` (${e.source})` : ''}`, source: e.source, link: e.link });
  if (r.regime) facts.push({ kind: 'regime', text: `Market regime: ${r.regime.description}` });
  if (r.range) {
    try {
      facts.push({ kind: 'range', text: `Simulated 30-day range: ${rangeSentence(r.range, r.currency)}${r.calibration ? ` ${r.calibration.sentence}` : ''}` });
    } catch {
      /* no range fact */
    }
  }
  if (history && history.points.length >= 20) {
    const scores = history.points.map((p) => p.score);
    facts.push({
      kind: 'history',
      text: `Over the last ${history.points.length} sessions the price-based score ranged from ${Math.min(...scores)} to ${Math.max(...scores)}. ${history.stabilitySentence}`.trim(),
    });
  }
  facts.push({ kind: 'scorecard', text: scorecardSentence() });
  return facts.slice(0, MAX_FACTS).map((f, i) => ({ ...f, id: i + 1 }));
}

const idOf = (facts: NarrativeFact[], pred: (f: NarrativeFact) => boolean) => facts.find(pred)?.id;
const streamFact = (facts: NarrativeFact[], st: StreamReading) => idOf(facts, (f) => f.kind === 'stream' && f.text.startsWith(`${st.label}:`));

/** The deterministic narrative: 3 to 5 sentences, each citing the facts it restates. */
export function ruleNarrative(r: ConfluenceResult, history?: ConfluenceHistory | null, facts = narrativeFacts(r, history)): Narrative {
  const out: NarrativeSentence[] = [];
  const add = (text: string, ...ids: (number | undefined)[]) => {
    const cites = [...new Set(ids.filter((x): x is number => x != null))];
    if (cites.length) out.push({ text, cites });
  };
  const sm = r.summary;
  const summaryId = idOf(facts, (f) => f.kind === 'summary');
  add(`${dropDot(sm.headline)}, for a Confluence score of ${sm.score} out of 100.`, summaryId);

  const live = r.streams.filter((s) => s.available && s.direction !== 'neutral');
  const strongest = [...live].sort((a, b) => Math.abs(b.score) - Math.abs(a.score))[0];
  if (strongest) {
    add(`The strongest reading is ${strongest.label.toLowerCase()}, ${strongest.direction} at ${signed(strongest.score)}: ${strongest.reason[0].toLowerCase()}${strongest.reason.slice(1)}`, streamFact(facts, strongest));
    const against = live.filter((s) => s.direction !== strongest.direction).sort((a, b) => Math.abs(b.score) - Math.abs(a.score))[0];
    if (against) add(`Pulling the other way, ${against.label.toLowerCase()} reads ${against.direction} at ${signed(against.score)}.`, streamFact(facts, against));
  } else {
    add('No stream reads clearly bullish or bearish today.', summaryId);
  }
  if (r.timeframes?.readings.length) add(r.timeframes.sentence, idOf(facts, (f) => f.kind === 'timeframes'));
  add(`Coherence is ${sm.coherence.grade} (${sm.coherence.value} of 100): ${sm.coherence.sentence[0].toLowerCase()}${sm.coherence.sentence.slice(1)}`, idOf(facts, (f) => f.kind === 'coherence'));
  if (history?.stabilitySentence) add(history.stabilitySentence, idOf(facts, (f) => f.kind === 'history'));
  add('In a 10-year test the score did not predict returns, so it describes today rather than forecasting.', idOf(facts, (f) => f.kind === 'scorecard'));
  return { sentences: out, facts, method: 'rules' };
}

// ------------------------------------------------------------------ checking an AI-written narrative
/** Action words a Confluence narrative must never use (it is not research advice). */
const ACTION = /\b(buy(?![- ]?back)|sell(?![- ]?off)|avoid|accumulate|exit|go long|go short|short (?:it|the stock)|book (?:profits?|gains)|price target|target price|stop[- ]loss|should (?:you |investors |traders )?(?:buy|sell|hold|invest)|recommend\w*|strong (?:buy|sell)|outperform rating|underperform rating)\b/i;

/** True when a sentence reads as an instruction to trade. */
export const hasActionWords = (text: string) => ACTION.test(text);

/** Names that contain numbers ("Nifty 50", "S&P 500", "US 10-year") don't count as claims. */
const NAMES = /\b(?:nifty|s&p|sensex|nikkei|ftse|dax|nasdaq|dow)\s*\d+|\b\d+-(?:year|day|week|month|session)s?\b|\b20\d\d\b/gi;
const NUM = /\d[\d,]*(?:\.\d+)?/g;

function numbersIn(text: string): { value: number; decimals: number }[] {
  return (text.replace(NAMES, ' ').match(NUM) ?? []).map((t) => {
    const clean = t.replace(/,/g, '');
    const dot = clean.indexOf('.');
    return { value: Number(clean), decimals: dot < 0 ? 0 : clean.length - dot - 1 };
  });
}

/** Every number in `sentence` must be (a rounding of) a number in one of the cited facts. */
export function numbersBacked(sentence: string, citedTexts: string[]): boolean {
  const pool = citedTexts.flatMap((t) => (t.match(NUM) ?? []).map((x) => Number(x.replace(/,/g, ''))));
  return numbersIn(sentence).every(({ value, decimals }) => {
    if (!Number.isFinite(value)) return true;
    const tol = 0.5 * 10 ** -decimals + 1e-9;
    return pool.some((p) => Math.abs(p - value) <= tol);
  });
}

/**
 * Keeps the sentences that pass: at least one citation to a real fact, every number backed by a
 * cited fact, no action words, sensible length. Citation markers inside the text are removed.
 */
export function checkNarrative(raw: unknown, facts: NarrativeFact[]): NarrativeSentence[] {
  const byId = new Map(facts.map((f) => [f.id, f]));
  const list = raw && typeof raw === 'object' && Array.isArray((raw as { sentences?: unknown }).sentences) ? (raw as { sentences: unknown[] }).sentences : [];
  const out: NarrativeSentence[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const { text, cites } = item as { text?: unknown; cites?: unknown };
    if (typeof text !== 'string' || !Array.isArray(cites)) continue;
    const ids = [...new Set(cites.filter((c): c is number => typeof c === 'number' && Number.isInteger(c) && byId.has(c)))].sort((a, b) => a - b);
    const clean = text.replace(/\s*\[\d+(?:\s*,\s*\d+)*\]/g, '').replace(/\*\*|__|`/g, '').replace(/\s+/g, ' ').trim();
    if (!ids.length || clean.length < 12 || clean.length > 400) continue;
    if (hasActionWords(clean)) continue;
    if (!numbersBacked(clean, ids.map((id) => byId.get(id)!.text))) continue;
    out.push({ text: clean, cites: ids });
    if (out.length >= 8) break;
  }
  return out;
}
