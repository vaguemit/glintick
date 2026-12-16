// A cited brief on the whole Indian market: the Nifty 50's regime and trend across timeframes, how
// many of its stocks are rising, the global backdrop, and which sectors lead or lag. Every sentence
// names the numbered facts it rests on, like the stock narrative. Pure: no network, no clock.
import type { BreadthHistory } from './breadthHistory';
import type { Narrative, NarrativeFact, NarrativeSentence } from './confluence/narrative';
import { scorecardShort } from './confluence/scorecard';
import type { ConfluenceResult } from './confluence/types';
import { QUADRANT_TEXT, type SectorRotation } from './rotation';

const list = (xs: string[]) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
const sg = (x: number) => `${x > 0 ? '+' : x < 0 ? '−' : ''}${Math.abs(x).toFixed(1)}`;

export function marketBrief(nifty: ConfluenceResult, rotation: SectorRotation[], breadth?: BreadthHistory | null): Narrative {
  const facts: Omit<NarrativeFact, 'id'>[] = [];
  const add = (f: Omit<NarrativeFact, 'id'>) => {
    facts.push(f);
    return facts.length; // the new fact's id
  };
  const sentences: NarrativeSentence[] = [];
  const say = (text: string, ...cites: (number | undefined)[]) => {
    const c = [...new Set(cites.filter((x): x is number => x != null))];
    if (c.length) sentences.push({ text, cites: c });
  };

  const move = `${nifty.name || 'Nifty 50'} ${nifty.changePct >= 0 ? '+' : ''}${nifty.changePct.toFixed(2)}% today at ${nifty.price.toLocaleString('en-IN', { maximumFractionDigits: 2 })}.`;
  const fMove = add({ kind: 'summary', text: move });
  const fRegime = nifty.regime ? add({ kind: 'regime', text: `Market regime (${nifty.regime.label}): ${nifty.regime.description}` }) : undefined;
  const fTf = nifty.timeframes?.readings.length ? add({ kind: 'timeframes', text: `Nifty 50 timeframes: ${nifty.timeframes.sentence}` }) : undefined;
  const breadthStream = nifty.streams.find((s) => s.key === 'breadth');
  const fBreadth = breadthStream?.available ? add({ kind: 'stream', text: `Breadth today: ${breadthStream.reason}` }) : undefined;
  const fBreadthHist = breadth?.points.length ? add({ kind: 'history', text: `Breadth over time: ${breadth.sentence}` }) : undefined;
  const globalStream = nifty.streams.find((s) => s.key === 'global');
  const fGlobal = globalStream?.available ? add({ kind: 'stream', text: `Global backdrop: ${globalStream.direction} (${sg(globalStream.score)}). ${globalStream.reason}` }) : undefined;
  const leading = rotation.filter((r) => r.quadrant === 'leading');
  const lagging = rotation.filter((r) => r.quadrant === 'lagging');
  const fRot = rotation.length
    ? add({ kind: 'stream', text: `Sector rotation vs the Nifty 50: ${rotation.map((r) => `${r.label} ${r.quadrant} (trend ${sg(r.trend)}%, momentum ${sg(r.momentum)}%)`).join('; ')}.` })
    : undefined;
  const fScore = add({ kind: 'scorecard', text: scorecardShort() });

  say(move, fMove);
  if (nifty.regime) say(`The market regime reads ${nifty.regime.label.replace(/-/g, ' ')}: ${nifty.regime.description[0].toLowerCase()}${nifty.regime.description.slice(1)}`, fRegime);
  if (nifty.timeframes?.readings.length) say(nifty.timeframes.sentence.replace(/^The /, 'For the Nifty 50, the '), fTf);
  if (breadthStream?.available) say(`Breadth today: ${breadthStream.reason[0].toLowerCase()}${breadthStream.reason.slice(1)}`, fBreadth);
  if (breadth?.points.length) say(breadth.sentence, fBreadthHist);
  if (globalStream?.available) say(`Overseas, the backdrop reads ${globalStream.direction}: ${globalStream.reason[0].toLowerCase()}${globalStream.reason.slice(1)}`, fGlobal);
  if (leading.length || lagging.length)
    say(
      [
        leading.length ? `${list(leading.map((r) => r.label))} ${leading.length === 1 ? 'is' : 'are'} leading (${QUADRANT_TEXT.leading})` : '',
        lagging.length ? `${list(lagging.map((r) => r.label))} ${lagging.length === 1 ? 'is' : 'are'} lagging` : '',
      ]
        .filter(Boolean)
        .join('; ') + '.',
      fRot,
    );
  say('These describe where the market stands, not where it is going.', fScore);
  return { sentences, facts: facts.map((f, i) => ({ ...f, id: i + 1 })), method: 'rules' };
}
