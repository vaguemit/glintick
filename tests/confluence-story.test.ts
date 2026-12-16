// Coherence, the 180-session history replay, the cited narrative and its checker, the track record
// and the server's AI narrative endpoint helpers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { coherenceOf } from '../src/confluence/streams.ts';
import { barAt, breadthFromMembers, confluenceHistory, datedSeries, globalInputAt, loadConfluenceHistory, stabilityOf, type HistoryPoint } from '../src/confluence/history.ts';
import { checkNarrative, hasActionWords, narrativeFacts, numbersBacked, ruleNarrative } from '../src/confluence/narrative.ts';
import { SCORECARD, scorecardSentence } from '../src/confluence/scorecard.ts';
import { buildConfluence } from '../src/confluence/build.ts';
import { aiNarrative, narrativeRequest, parseFacts } from '../server/narrative.ts';
import { pickSearchHit } from '../src/market.ts';
import type { Candle, Snapshot } from '../src/api.ts';
import type { ConfluenceIO, StreamReading } from '../src/confluence/types.ts';

const DAY_S = 86_400;
const T0_S = Date.UTC(2024, 0, 1) / 1000;

const st = (key: StreamReading['key'], score: number, available = true): StreamReading => ({
  key,
  label: key,
  score,
  direction: score >= 15 ? 'bullish' : score <= -15 ? 'bearish' : 'neutral',
  reason: 'x.',
  available,
});

/** n daily candles (epoch seconds), every calendar day, a drift and a wiggle. */
function candles(start: number, drift: number, n: number, wiggle = 0.01): Candle[] {
  const out: Candle[] = [];
  let c = start;
  for (let i = 0; i < n; i++) {
    c = c * (1 + drift + wiggle * Math.sin(i * 1.3) + 0.5 * wiggle * Math.cos(i * 0.7));
    out.push({ t: T0_S + i * DAY_S, o: c, h: c * 1.01, l: c * 0.99, c, v: 1000 });
  }
  return out;
}

// ------------------------------------------------------------------ coherence
test('coherence: agreement weighted by strength, graded A–D', () => {
  const all = coherenceOf([st('trend', 60), st('news', 50), st('regime', 40), st('breadth', 30), st('global', 20)]);
  assert.equal(all.value, 100);
  assert.equal(all.grade, 'A');
  assert.equal(all.agreement, 100);
  assert.equal(all.strength, 40);
  assert.match(all.sentence, /100% .* leans bullish: they agree closely/);

  const split = coherenceOf([st('trend', 60), st('news', -60), st('regime', 40), st('breadth', -40)]);
  assert.equal(split.value, 0);
  assert.equal(split.grade, 'D');
  assert.match(split.sentence, /cancel out/);

  const faint = coherenceOf([st('trend', 6), st('news', 5), st('regime', 4)]);
  assert.equal(faint.agreement, 100, 'all on one side…');
  assert.ok(faint.value < 25, '…but too weak to count as coherent');
  assert.match(faint.sentence, /weak/);

  const lean = coherenceOf([st('trend', 70), st('news', 40), st('regime', -20)]);
  assert.equal(lean.agreement, 85);
  assert.equal(lean.value, Math.round((90 / 130) * 100));
  assert.equal(lean.grade, 'B');

  const narrow = coherenceOf([st('trend', 60), st('news', 4), st('regime', 73), st('breadth', -12), st('global', 5)]);
  assert.equal(narrow.agreement, 92);
  assert.equal(narrow.value, Math.round(((60 + 4 + 73 + 5 - 12) / (60 + 4 + 73 + 5 + 12)) * 100 * (2 / 3)), 'two of five streams is not broad agreement');
  assert.equal(narrow.grade, 'B');
  assert.match(narrow.sentence, /only 2 of 5 streams carry it/);

  assert.equal(coherenceOf([st('trend', 80, false)]).sentence, 'No streams have data.');
  assert.equal(coherenceOf([st('trend', 0), st('news', 0)]).grade, 'D');
});

// ------------------------------------------------------------------ history
test('history: dated series, bar lookup and global inputs respect the India close', () => {
  const s = datedSeries(candles(100, 0.001, 10));
  assert.equal(s.dates.length, 10);
  assert.equal(barAt(s, s.dates[3]), 3);
  assert.equal(barAt(s, s.dates[3], true), 2);
  assert.equal(barAt(s, '2000-01-01'), -1);

  // S&P 500 bars: up 1% on day 5, down 2% on day 6.
  const spx = candles(5000, 0, 8, 0);
  spx[5] = { ...spx[5], c: spx[4].c * 1.01 };
  spx[6] = { ...spx[6], c: spx[5].c * 0.98 };
  const g = { '^GSPC': datedSeries(spx) };
  const d6 = datedSeries(spx).dates[6];
  const india = globalInputAt(g, d6, true)!;
  const us = globalInputAt(g, d6, false)!;
  assert.ok(Math.abs(india.usIndexPct! - 1) < 1e-9, 'an Indian reading on day 6 sees the US close of day 5');
  assert.ok(Math.abs(us.usIndexPct! + 2) < 1e-9, 'a US reading on day 6 sees day 6');
  assert.equal(globalInputAt({}, d6, true), null);
  // A factor whose last bar is weeks old is treated as missing.
  assert.equal(globalInputAt(g, '2030-01-01', true), null);
});

test('history: replays ~180 sessions without looking ahead', () => {
  const stock = candles(1000, 0.0015, 520);
  const index = candles(20000, 0.0008, 520);
  const vix = candles(14, 0, 520, 0.03);
  const input = { symbol: 'TEST.NS', isIndian: true, indexLabel: 'Nifty 50', stock: datedSeries(stock), index: datedSeries(index), vix: datedSeries(vix) };
  const h = confluenceHistory(input, { sessions: 180 });
  assert.equal(h.points.length, 180);
  for (const p of h.points) {
    assert.ok(p.score >= 0 && p.score <= 100);
    assert.ok(p.of >= 1 && p.of <= 4, 'news is never replayed');
    assert.ok(p.coherence >= 0 && p.coherence <= 100);
    assert.deepEqual(Object.keys(p.streams).sort(), ['breadth', 'global', 'regime', 'trend']);
    const live = Object.values(p.streams).filter((v) => v != null).length;
    assert.equal(live, p.of, 'one lane per stream that had data');
  }
  assert.match(h.note, /News isn't included/);
  assert.match(h.note, /count of rising index stocks isn't rebuilt/);
  assert.ok(h.stability && h.stability.window === 20);

  // Rewrite the last 30 bars wildly: every point before them must not change.
  const tampered = stock.map((c, i) => (i >= 490 ? { ...c, c: c.c * (i % 2 ? 0.5 : 1.7) } : c));
  const h2 = confluenceHistory({ ...input, stock: datedSeries(tampered) }, { sessions: 180 });
  const cut = h.points.findIndex((p) => p.date >= datedSeries(stock).dates[490]);
  assert.ok(cut > 100);
  assert.deepEqual(h2.points.slice(0, cut), h.points.slice(0, cut));

  // Too little history: no points, a plain note.
  const short = confluenceHistory({ ...input, stock: datedSeries(stock.slice(0, 150)) });
  assert.equal(short.points.length, 0);
  assert.match(short.note, /Not enough price history/);
});

test('history: breadth from member candles needs at least 10 members on a date', () => {
  const up = (n: number) => datedSeries(candles(100, 0.01, 5, 0));
  const down = () => datedSeries(candles(100, -0.01, 5, 0));
  const members = [...Array.from({ length: 7 }, up), ...Array.from({ length: 4 }, down)];
  const at = breadthFromMembers(members);
  const d = members[0].dates[2];
  assert.deepEqual(at(d), { advancing: 7, declining: 4 });
  assert.equal(at(members[0].dates[0]), undefined, 'no change on the first bar');
  assert.equal(breadthFromMembers(members.slice(0, 9))(d), undefined);
});

test('history: stability counts the latest direction and its run', () => {
  const pt = (direction: HistoryPoint['direction']): HistoryPoint => ({ date: '2026-01-01', close: 1, score: 50, direction, aligned: 0, of: 4, coherence: 0, streams: { trend: 0, regime: 0, breadth: 0, global: 0 } });
  const pts = [...Array(12).fill(pt('neutral')), ...Array(5).fill(pt('bearish')), pt('bullish'), pt('bullish'), pt('bullish')];
  assert.deepEqual(stabilityOf(pts), { window: 20, same: 3, direction: 'bullish', streak: 3 });
  assert.equal(stabilityOf([pt('bullish')]), null);
});

test('history: loadConfluenceHistory fetches through the injected io', async () => {
  const asked: string[] = [];
  const long = candles(1000, 0.001, 500);
  const io: ConfluenceIO = {
    quotes: async () => ({}),
    daily: async (s) => {
      asked.push(`daily ${s}`);
      return candles(100, 0.0005, 260);
    },
    history: async (s) => {
      asked.push(`history ${s}`);
      return long;
    },
    news: async () => [],
    sector: async () => 'Technology',
  };
  const h = await loadConfluenceHistory('infy.ns', io, { sessions: 60 });
  assert.equal(h.points.length, 60);
  assert.ok(asked.includes('history INFY.NS') && asked.includes('history ^NSEI') && asked.includes('history ^INDIAVIX'));
  assert.ok(asked.includes('daily ^CNXIT'), 'the sector index for Technology');
  assert.ok(asked.includes('daily USDINR=X') && asked.includes('daily ^GSPC'));
  assert.ok(asked.includes('daily RELIANCE.NS') && asked.includes('daily HDFCBANK.NS'), 'Nifty 50 members give the daily breadth');
  assert.doesNotMatch(h.note, /isn't rebuilt/);

  const usAsked: string[] = [];
  await loadConfluenceHistory('AAPL', { ...io, daily: async (s) => (usAsked.push(s), candles(100, 0, 260)), history: async () => long }, { sessions: 10 });
  assert.ok(!usAsked.includes('USDINR=X') && !usAsked.includes('CL=F'), 'rupee and crude are not read for US stocks');
  assert.ok(!usAsked.includes('^GSPC'), 'the benchmark is reused, not fetched twice');
});

// ------------------------------------------------------------------ narrative
async function sampleResult() {
  const daily = candles(3000, 0.0012, 260);
  const snap = (symbol: string, price: number, changePct: number): Snapshot => ({
    symbol, name: symbol === 'TCS.NS' ? 'Tata Consultancy Services Limited' : symbol, exchange: '', currency: 'INR', type: 'EQUITY', price, change: 0, changePct, marketState: 'REGULAR', time: Date.now(),
  });
  const io: ConfluenceIO = {
    quotes: async (symbols) => Object.fromEntries(symbols.map((s) => [s, snap(s, s === 'TCS.NS' ? daily.at(-1)!.c : 1000, s.startsWith('^') ? 0.4 : 1.1)])),
    daily: async () => daily,
    news: async () => [
      { title: 'Tata Consultancy Services wins large deal', source: 'Wire', link: 'https://example.com/a', time: Date.now() - 3_600_000 },
      { title: 'TCS profit rises on strong demand', source: 'Desk', link: 'https://example.com/b', time: Date.now() - 7_200_000 },
    ],
  };
  return buildConfluence('TCS.NS', io, { simulate: true, backtest: false });
}

test('narrative: rules narrative cites real facts in every sentence and never gives an action', async () => {
  const r = await sampleResult();
  const n = ruleNarrative(r);
  assert.equal(n.method, 'rules');
  assert.ok(n.sentences.length >= 3 && n.sentences.length <= 6);
  const ids = new Set(n.facts.map((f) => f.id));
  for (const x of n.sentences) {
    assert.ok(x.cites.length >= 1);
    for (const c of x.cites) assert.ok(ids.has(c));
    assert.equal(hasActionWords(x.text), false, x.text);
  }
  // It passes its own checker unchanged.
  assert.equal(checkNarrative({ sentences: n.sentences }, n.facts).length, n.sentences.length);
  // Facts: numbered from 1, headlines keep their links, the track record is always there.
  assert.deepEqual(n.facts.map((f) => f.id), n.facts.map((_, i) => i + 1));
  assert.ok(n.facts.some((f) => f.kind === 'headline' && f.link === 'https://example.com/a'));
  assert.ok(n.facts.some((f) => f.kind === 'scorecard'));
  assert.ok(n.sentences.at(-1)!.text.includes('did not predict returns'));
  // Timeframes, when present, are a fact and get a sentence.
  const tf = n.facts.find((f) => f.kind === 'timeframes');
  assert.ok(tf && /^Timeframes: /.test(tf.text));
  assert.ok(n.sentences.some((x) => x.cites.includes(tf.id)));
});

test('narrative: facts include the history when it is loaded', async () => {
  const r = await sampleResult();
  const stock = candles(1000, 0.0015, 520);
  const h = confluenceHistory({ symbol: 'TCS.NS', isIndian: true, indexLabel: 'Nifty 50', stock: datedSeries(stock), index: datedSeries(candles(20000, 0.0008, 520)) });
  const facts = narrativeFacts(r, h);
  const hf = facts.find((f) => f.kind === 'history');
  assert.ok(hf && hf.text.startsWith('Over the last 180 sessions'));
  assert.ok(ruleNarrative(r, h).sentences.some((x) => x.cites.includes(hf.id)));
});

test('narrative checker: drops uncited, unbacked and action sentences', () => {
  const facts = [
    { id: 1, kind: 'summary' as const, text: '3 of 5 streams lean bullish. Confluence score 64 of 100 (50 means no edge).' },
    { id: 2, kind: 'stream' as const, text: 'Trend: bullish (+62). Uptrend: 9.7% above the 50-day average.' },
  ];
  const out = checkNarrative(
    {
      sentences: [
        { text: 'Three of five streams lean bullish, for a score of 64 out of 100 [1].', cites: [1] },
        { text: 'The trend is strongest, about 10% above its 50-day average.', cites: [2] },
        { text: 'The stock rose 14% last quarter.', cites: [2] },
        { text: 'Investors should buy on dips while the score is 64.', cites: [1] },
        { text: 'Nothing here is cited at all, which is not allowed.', cites: [] },
        { text: 'A citation to a fact that does not exist.', cites: [9] },
        { text: 'Trend reads bullish with the Nifty 50 holding up.', cites: [2] },
        'junk',
      ],
    },
    facts,
  );
  assert.deepEqual(out.map((x) => x.text), [
    'Three of five streams lean bullish, for a score of 64 out of 100.',
    'The trend is strongest, about 10% above its 50-day average.',
    'Trend reads bullish with the Nifty 50 holding up.',
  ]);
  assert.deepEqual(checkNarrative(null, facts), []);
  assert.deepEqual(checkNarrative({ sentences: 'nope' }, facts), []);
});

test('narrative: number backing and action words', () => {
  assert.ok(numbersBacked('up 9.7% vs 9.72', ['moved 9.72 and 9.7%']));
  assert.ok(numbersBacked('roughly 10%', ['9.7%']));
  assert.ok(!numbersBacked('roughly 12%', ['9.7%']));
  assert.ok(numbersBacked('the 200-day average in 2026 for the S&P 500', ['no numbers here']));
  assert.ok(numbersBacked('₹1,234.50 close', ['closed at 1234.5']));
  for (const bad of ['You should buy now', 'Avoid this stock', 'Time to sell', 'price target of 500', 'book profits here', 'We recommend holding']) assert.ok(hasActionWords(bad), bad);
  for (const ok of ['Streams lean bearish', 'Selling pressure from the index', 'Buyers stepped in', 'a sell-off in IT stocks', 'the company announced a buy-back']) assert.equal(hasActionWords(ok), false, ok);
});

// ------------------------------------------------------------------ track record
test('scorecard: states plainly that the score did not predict returns', () => {
  const t = scorecardSentence();
  assert.match(t, /did not lead to better 20-day returns/);
  assert.match(t, /21,078 readings/);
  assert.match(t, /not a forecast/);
  assert.ok(SCORECARD.rankCorrelation < 0.02 && SCORECARD.topMinusBottomPct < 0.1, 'update the wording if a new run finds an edge');
});

// ------------------------------------------------------------------ server: AI narrative
test('server narrative: facts are validated, the reply is checked, failures are errors', async () => {
  assert.equal(parseFacts([]), null);
  assert.equal(parseFacts([{ id: 0, text: 'x' }]), null);
  assert.equal(parseFacts([{ id: 1, text: 'a' }, { id: 1, text: 'b' }]), null);
  assert.equal(parseFacts([{ id: 1, text: 'x'.repeat(501) }]), null);
  assert.equal(parseFacts(Array.from({ length: 31 }, (_, i) => ({ id: i + 1, text: 'x' }))), null);
  const facts = parseFacts([
    { id: 1, kind: 'summary', text: '3 of 5 streams lean bullish. Confluence score 64 of 100.' },
    { id: 2, kind: 'stream', text: 'Trend: bullish (+62). 9.7% above the 50-day average.' },
  ])!;
  assert.equal(facts.length, 2);

  const body = narrativeRequest('openai/gpt-oss-20b', 'p');
  assert.deepEqual(body.response_format, { type: 'json_object' });
  assert.equal(body.reasoning_effort, 'low');

  const reply = (content: string, status = 200) =>
    (async () => new Response(JSON.stringify({ model: 'm1', choices: [{ message: { content } }] }), { status })) as unknown as typeof fetch;
  const good = JSON.stringify({ sentences: [
    { text: 'Three of five streams lean bullish, a score of 64.', cites: [1] },
    { text: 'Trend leads, 9.7% above its 50-day average.', cites: [2] },
    { text: 'Investors should buy.', cites: [1] },
  ] });
  const r = await aiNarrative('TCS.NS', 'TCS', facts, { apiKey: 'k', fetchImpl: reply(good) });
  assert.equal(r.model, 'm1');
  assert.equal(r.sentences.length, 2, 'the advice sentence is dropped');
  const again = await aiNarrative('TCS.NS', 'TCS', facts, { apiKey: 'k', fetchImpl: reply('{}') });
  assert.equal(again.cached, true);

  const other = [{ ...facts[0], text: `${facts[0].text} ` + 'More.' }, facts[1]];
  await assert.rejects(aiNarrative('INFY.NS', 'Infosys', other, { apiKey: 'k', fetchImpl: reply(JSON.stringify({ sentences: [{ text: 'Score is 99 today, very high.', cites: [1] }] })) }), /citation check/);
  await assert.rejects(aiNarrative('X.NS', 'X', facts, { apiKey: 'k', fetchImpl: reply('{}', 401) }), /key rejected/);
});

// ------------------------------------------------------------------ terminal command line
test('terminal: a typed name or ticker picks the NSE listing first', () => {
  const hits = [{ symbol: 'INFY' }, { symbol: 'INFY.NS' }, { symbol: 'INFY.BO' }];
  assert.equal(pickSearchHit('infosys', hits), 'INFY.NS');
  assert.equal(pickSearchHit('INFY', hits), 'INFY.NS');
  assert.equal(pickSearchHit('aapl', [{ symbol: 'AAPL' }, { symbol: 'AAPL.MX' }]), 'AAPL');
  assert.equal(pickSearchHit('apple', [{ symbol: 'AAPL' }, { symbol: 'APLE' }]), 'AAPL');
  assert.equal(pickSearchHit('reliance', [{ symbol: 'RELI' }, { symbol: '500325.BO' }]), '500325.BO');
  assert.equal(pickSearchHit('tcs.ns', []), 'TCS.NS');
  assert.equal(pickSearchHit('^nsei', []), '^NSEI');
  assert.equal(pickSearchHit('zzz', []), null);
});

test('scorecard: the range record is stated with its numbers and the rejected variant', async () => {
  const { rangeScorecardSentence } = await import('../src/confluence/scorecard.ts');
  const t = rangeScorecardSentence();
  assert.match(t, /5,293 times/);
  assert.match(t, /86\.3% of the time in its 90% band/);
  assert.match(t, /did worse \(84\.2%\)/);
});

test('scorecard: coherence and timeframes are reported as adding nothing', async () => {
  const { extrasScorecardSentence } = await import('../src/confluence/scorecard.ts');
  const t = extrasScorecardSentence();
  assert.match(t, /added nothing/);
  assert.match(t, /\+0\.49%/);
  assert.match(t, /not significant/);
});
