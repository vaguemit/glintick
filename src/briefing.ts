// "Why is it moving?" — a rules-based briefing built from data the app already has.
// Free, instant, works offline from cache. The server can upgrade it to an AI-written
// summary (server/briefing.ts) using these same facts as its input.
import type { NewsItem, Snapshot } from './api';

export type BriefingInput = {
  symbol: string;
  name: string;
  snap: Snapshot;
  /** the market benchmark for this listing: Nifty 50 for India, S&P 500 otherwise */
  index?: { label: string; changePct: number };
  avgVolume?: number;
  nextEarnings?: number; // epoch seconds
  news: NewsItem[];
};

export type Fact = { kind: 'move' | 'volume' | 'range' | 'catalyst' | 'news'; text: string };

const pct = (n: number) => `${n >= 0 ? '+' : '−'}${Math.abs(n).toFixed(2)}%`;
const daysUntil = (sec: number) => Math.round((sec * 1000 - Date.now()) / 86_400_000);

export function briefingFacts(b: BriefingInput): Fact[] {
  const facts: Fact[] = [];
  const { snap } = b;
  const dir = snap.changePct > 0.05 ? 'up' : snap.changePct < -0.05 ? 'down' : 'flat';
  const who = b.name.replace(/\b(Limited|Ltd|Inc|Corp|Corporation)\.?$/i, '').trim() || b.symbol;

  if (b.index) {
    const gap = snap.changePct - b.index.changePct;
    const relation =
      Math.abs(gap) < 0.6
        ? `in line with the ${b.index.label} (${pct(b.index.changePct)}), so the market is doing most of the work`
        : `against the ${b.index.label}'s ${pct(b.index.changePct)}, so most of the move is specific to the stock`;
    facts.push({ kind: 'move', text: dir === 'flat' ? `${who} is flat today, ${relation}.` : `${who} is ${dir} ${pct(snap.changePct).replace(/^[+−]/, '')} today, ${relation}.` });
  } else {
    facts.push({ kind: 'move', text: `${who} is ${dir === 'flat' ? 'flat' : `${dir} ${Math.abs(snap.changePct).toFixed(2)}%`} today.` });
  }

  const avg = b.avgVolume ?? snap.avgVolume;
  if (avg && snap.volume) {
    const rel = snap.volume / avg;
    if (rel >= 1.5) facts.push({ kind: 'volume', text: `Volume is ${rel.toFixed(1)}× its 3-month average, so the move has real participation behind it.` });
    else if (rel <= 0.6) facts.push({ kind: 'volume', text: `Volume is light (${rel.toFixed(1)}× average), so the move may not stick.` });
  }

  if (snap.wk52High && snap.wk52Low && snap.wk52High > snap.wk52Low) {
    const fromHigh = ((snap.price - snap.wk52High) / snap.wk52High) * 100;
    const fromLow = ((snap.price - snap.wk52Low) / snap.wk52Low) * 100;
    if (fromHigh > -2) facts.push({ kind: 'range', text: `It's trading at its 52-week high.` });
    else if (fromLow < 3) facts.push({ kind: 'range', text: `It's near its 52-week low.` });
    else facts.push({ kind: 'range', text: `It sits ${Math.abs(fromHigh).toFixed(0)}% below its 52-week high.` });
  }

  if (b.nextEarnings) {
    const d = daysUntil(b.nextEarnings);
    if (d >= 0 && d <= 14) facts.push({ kind: 'catalyst', text: d === 0 ? 'Results are due today.' : `Results are due in ${d} day${d === 1 ? '' : 's'}, which often moves positioning.` });
  }

  const top = b.news[0];
  if (top) facts.push({ kind: 'news', text: `Top headline: “${top.title}”${top.source ? ` (${top.source})` : ''}.` });
  return facts;
}

export const briefingText = (b: BriefingInput) => briefingFacts(b).map((f) => f.text).join(' ');
