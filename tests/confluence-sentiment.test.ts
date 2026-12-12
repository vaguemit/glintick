import { test } from 'node:test';
import assert from 'node:assert/strict';
import { companyKey, isGenericTitle, lexiconSentiment, prepareHeadlines, scoreHeadline, sentimentStream } from '../src/confluence/sentiment.ts';
import { groqSentiment, parseScores } from '../server/sentimentGroq.ts';
import type { Headline, SentimentResult } from '../src/confluence/types.ts';

const HOUR = 3_600_000;
const NOW = Date.UTC(2026, 0, 15, 12);
const h = (title: string, hoursAgo?: number, extra: Partial<Headline> = {}): Headline => ({
  title,
  source: 'Mint',
  link: `https://example.com/${encodeURIComponent(title)}`,
  ...(hoursAgo === undefined ? {} : { time: NOW - hoursAgo * HOUR }),
  ...extra,
});

// ------------------------------------------------------------------ scoreHeadline
test('scoreHeadline: strong positive verbs and phrases score positive', () => {
  const r = scoreHeadline('Infosys shares surge 8% after Q2 profit beats estimates');
  assert.ok(r.score > 0.8, `got ${r.score}`);
  assert.deepEqual(r.matched, ['surge', 'beats estimates']);
  assert.ok(scoreHeadline('Stock soars to record high').score > scoreHeadline('Stock rises').score, 'stronger verb, bigger score');
});

test('scoreHeadline: negative headlines score negative, stronger verbs more so', () => {
  assert.ok(scoreHeadline('Tata Motors shares plunge as JLR sales slump').score < -0.8);
  assert.ok(scoreHeadline('Shares crash').score < scoreHeadline('Shares dip').score);
  assert.ok(scoreHeadline('Auditor flags fraud, lenders fear default').score < -0.9);
});

test('scoreHeadline: no lexicon words means exactly 0 and nothing matched', () => {
  assert.deepEqual(scoreHeadline('Reliance Industries announces AGM date'), { score: 0, matched: [] });
  assert.deepEqual(scoreHeadline(''), { score: 0, matched: [] });
});

test('scoreHeadline: scores stay within -1..1 however many terms pile up', () => {
  const r = scoreHeadline('Stock soars, surges, rallies, skyrockets to record high on buyback and upgrade');
  assert.ok(r.score <= 1 && r.score > 0.99);
  const n = scoreHeadline('Stock crashes, plunges, tanks on fraud, default and insolvency');
  assert.ok(n.score >= -1 && n.score < -0.99);
});

test('scoreHeadline: multi-word phrases win over their single words', () => {
  // "net loss" alone is negative, "net loss narrows" is a good result
  assert.ok(scoreHeadline('Yes Bank posts net loss').score < 0);
  const narrows = scoreHeadline('HDFC Life net loss narrows in Q3');
  assert.ok(narrows.score > 0);
  assert.deepEqual(narrows.matched, ['net loss narrows']);
  // "target cut" is one term, not "target" plus "cut"
  assert.deepEqual(scoreHeadline('Brokerage cuts target price on Titan').matched, ['cuts target']);
  // "strikes deal" is a partnership, not a labour strike
  assert.ok(scoreHeadline('Sun Pharma strikes deal with Moderna').score > 0);
  assert.ok(scoreHeadline('Workers strike at Maruti plant').score < 0);
  // word boundaries: "fine" does not match inside "finance"
  assert.equal(scoreHeadline('Bajaj Finance board meeting today').score, 0);
});

test('scoreHeadline: negation flips and dampens, hedging dampens', () => {
  const beat = scoreHeadline('Wipro beats estimates').score;
  const notBeat = scoreHeadline('Wipro fails to beat estimates');
  assert.ok(beat > 0 && notBeat.score < 0);
  assert.ok(Math.abs(notBeat.score) < beat, 'negated term is weaker than the plain one');
  assert.deepEqual(notBeat.matched, ['not beat estimates']);
  assert.ok(scoreHeadline('Company denies fraud allegations').score > 0);
  assert.ok(scoreHeadline('Merger unlikely to see approval').score < 0);
  assert.ok(scoreHeadline('No layoffs planned, says CEO').score > 0);

  const sure = scoreHeadline('Infosys announces buyback').score;
  const maybe = scoreHeadline('Infosys may announce buyback');
  assert.ok(maybe.score > 0 && maybe.score < sure);
  assert.deepEqual(maybe.matched, ['maybe buyback']);
  // negation only reaches 3 words back
  assert.ok(scoreHeadline('Not a good day elsewhere but Titan shares jump').score > 0);
});

test('scoreHeadline: Indian market vocabulary', () => {
  assert.ok(scoreHeadline('L&T bags Rs 7,000 crore order from NHAI').score > 0.4);
  assert.ok(scoreHeadline('BEL emerges L1 bidder for defence project').score > 0);
  assert.ok(scoreHeadline('Adani Ports hits upper circuit').score > 0.5);
  assert.ok(scoreHeadline('Paytm hits lower circuit').score < -0.5);
  assert.ok(scoreHeadline('SEBI notice to Zee promoters').score < -0.5);
  assert.ok(scoreHeadline('ED raid at company offices').score < -0.5);
  assert.ok(scoreHeadline('Promoter pledge on shares at 40%').score < 0);
  assert.ok(scoreHeadline('Promoters revoke pledge on shares').score > 0);
  assert.ok(scoreHeadline('Sun Pharma gets USFDA nod for generic').score > 0.4);
  assert.ok(scoreHeadline('USFDA issues warning letter to Halol plant').score < -0.5);
  assert.ok(scoreHeadline('Promoter stake sale via block deal').score < 0);
  assert.ok(scoreHeadline('Board approves bonus issue and stock split').score > 0.5);
  assert.ok(scoreHeadline('Stock at 52-week low').score < 0);
});

test('scoreHeadline: a question headline is dampened', () => {
  assert.ok(Math.abs(scoreHeadline('Will the stock crash?').score) < Math.abs(scoreHeadline('Will the stock crash').score));
});

// ------------------------------------------------------------------ filtering and weighting
test('generic titles are filtered out', () => {
  for (const t of [
    'Reliance Industries share price today live updates',
    'TCS stock price live: NSE quote',
    'Infosys share price target 2026',
    'Nifty outlook for the week ahead',
    'Top gainers and losers today: Tata Steel, HDFC Bank',
    'Stocks to buy today: 5 picks',
    'Stocks in news: Infosys, Wipro',
  ]) assert.ok(isGenericTitle(t), t);
  assert.equal(isGenericTitle('Infosys shares surge after results'), false);

  const r = lexiconSentiment([h('Infosys share price today live updates', 1), h('Infosys shares surge after results', 1)], { now: NOW });
  assert.equal(r.count, 1);
  assert.equal(r.headlines[0].title, 'Infosys shares surge after results');
});

test('near-identical headlines are de-duplicated, keeping the newest', () => {
  const items = [
    h('Infosys shares surge 8% after Q2 profit beats estimates; IT stocks rally', 10, { source: 'Mint' }),
    h('Infosys Shares Surge 8% After Q2 Profit Beats Estimates - CNBC', 2, { source: 'CNBC' }),
    h('Wipro slips on weak guidance', 5),
  ];
  const p = prepareHeadlines(items, { now: NOW });
  assert.equal(p.length, 2);
  assert.equal(p[0].headline.source, 'CNBC', 'newer copy kept');
  assert.equal(p[0].text, 'Infosys Shares Surge 8% After Q2 Profit Beats Estimates', 'source tail stripped');
  assert.equal(lexiconSentiment(items, { now: NOW }).count, 2);
});

test('recency: weight halves every half-life, undated headlines weigh 0.5', () => {
  const p = prepareHeadlines([h('Stock rises', 0), h('Shares fall today', 36), h('Shares drop sharply', 72), h('Shares jump on news')], { now: NOW });
  assert.deepEqual(p.map((x) => Math.round(x.weight * 1000) / 1000), [1, 0.5, 0.25, 0.5]);
  const custom = prepareHeadlines([h('Stock rises', 12)], { now: NOW, halfLifeHours: 12 });
  assert.equal(Math.round(custom[0].weight * 1000) / 1000, 0.5);
  // future timestamps are not over-weighted
  assert.equal(prepareHeadlines([h('Stock rises', -5)], { now: NOW })[0].weight, 1);
});

test('recency: a fresh positive outweighs a stale negative of equal strength', () => {
  const r = lexiconSentiment([h('Shares jump on news', 1), h('Shares plunge on news', 100)], { now: NOW });
  assert.ok(r.score > 0.15, `got ${r.score}`);
  assert.equal(r.direction, 'bullish');
  assert.equal(r.headlines[0].title, 'Shares jump on news', 'most influential first');
  const flipped = lexiconSentiment([h('Shares jump on news', 100), h('Shares plunge on news', 1)], { now: NOW });
  assert.equal(flipped.direction, 'bearish');
});

test('company weighting: headlines that do not name the company count half', () => {
  assert.equal(companyKey('The Tata Power Company Ltd'), 'tata');
  assert.equal(companyKey('RELIANCE.NS'), 'reliance');
  assert.equal(companyKey(''), undefined);
  const p = prepareHeadlines([h("Reliance's retail arm bags order", 0), h('Oil prices crash overnight', 0)], { company: 'Reliance Industries Ltd', now: NOW });
  assert.deepEqual(p.map((x) => x.weight), [1, 0.5]);
  const r = lexiconSentiment([h('Reliance shares rise', 0), h('Oil marketing stocks fall', 0)], { company: 'Reliance Industries', now: NOW });
  assert.ok(r.score > 0, 'the on-topic headline dominates');
});

test('lexiconSentiment: neutral headlines soften the lean without erasing it', () => {
  const alone = lexiconSentiment([h('Infosys shares jump', 1)], { now: NOW });
  const withNeutral = lexiconSentiment([h('Infosys shares jump', 1), h('Infosys to hold board meeting on Friday', 1), h('Infosys CEO speaks at conference', 1)], { now: NOW });
  assert.ok(withNeutral.score > 0 && withNeutral.score < alone.score);
  assert.equal(withNeutral.count, 3);
  assert.equal(withNeutral.method, 'lexicon');
  assert.deepEqual(lexiconSentiment([], { now: NOW }), { score: 0, direction: 'neutral', count: 0, headlines: [], method: 'lexicon' });
});

test('lexiconSentiment: direction thresholds at ±0.15', () => {
  const neutral = lexiconSentiment([h('Shares rise', 1), h('Shares fall', 1)], { now: NOW });
  assert.equal(neutral.direction, 'neutral');
  const bearish = lexiconSentiment([h('SEBI probe into promoters', 1), h('Rating downgrade by CRISIL', 2)], { now: NOW });
  assert.equal(bearish.direction, 'bearish');
});

// ------------------------------------------------------------------ stream
test('sentimentStream: null or empty is unavailable and neutral', () => {
  const expected = { key: 'news', label: 'News sentiment', direction: 'neutral', score: 0, reason: 'No recent headlines to read.', available: false };
  assert.deepEqual(sentimentStream(null), expected);
  assert.deepEqual(sentimentStream(lexiconSentiment([], { now: NOW })), expected);
});

test('sentimentStream: lexicon reading names the counts and what led it', () => {
  const r = lexiconSentiment(
    [
      h('L&T bags Rs 7,000 crore order from NHAI', 1, { source: 'ET', link: 'https://et.example/1' }),
      h('L&T wins new orders in Middle East', 3),
      h('Brokerage upgrades L&T to buy', 5),
      h('L&T shares slip in weak market', 8),
      h('L&T to hold analyst meet', 2),
    ],
    { now: NOW, company: 'Larsen & Toubro' },
  );
  const s = sentimentStream(r);
  assert.equal(s.available, true);
  assert.equal(s.direction, 'bullish');
  assert.equal(s.score, Math.round(r.score * 100));
  assert.match(s.reason, /^5 recent headlines lean positive \(3 positive, 1 negative\), led by order wins/);
  assert.ok(!s.reason.includes('AI'));
  assert.equal(s.evidence?.length, 3);
  // evidence follows the result's order (most influential first), with source, link and the 2-dp score
  assert.deepEqual(s.evidence?.map((e) => e.text), r.headlines.slice(0, 3).map((x) => x.title));
  const bags = s.evidence?.find((e) => e.text.startsWith('L&T bags'));
  assert.deepEqual(bags, { text: 'L&T bags Rs 7,000 crore order from NHAI', source: 'ET', link: 'https://et.example/1', value: Math.round(scoreHeadline('L&T bags Rs 7,000 crore order from NHAI').score * 100) / 100 });
});

test('sentimentStream: neutral and singular wording', () => {
  const none = sentimentStream(lexiconSentiment([h('Infosys to hold board meeting', 1)], { now: NOW }));
  assert.equal(none.reason, '1 recent headline reads neutral (none clearly positive or negative).');
  assert.equal(none.available, true);
  assert.equal(none.direction, 'neutral');
  const mixed = sentimentStream(lexiconSentiment([h('Shares rise', 1), h('Shares fall', 1)], { now: NOW }));
  assert.equal(mixed.reason, '2 recent headlines show no clear lean (1 positive, 1 negative).');
});

test('sentimentStream: llm results say they were scored by AI', () => {
  const llm: SentimentResult = {
    score: -0.42,
    direction: 'bearish',
    count: 3,
    method: 'llm',
    headlines: [
      { title: 'A', score: -0.8, matched: [] },
      { title: 'B', score: -0.5, matched: [] },
      { title: 'C', score: 0.05, matched: [] },
    ],
  };
  const s = sentimentStream(llm);
  assert.equal(s.score, -42);
  assert.equal(s.direction, 'bearish');
  assert.equal(s.reason, '3 recent headlines lean negative (0 positive, 2 negative), scored by AI.');
  assert.deepEqual(s.evidence?.map((e) => e.value), [-0.8, -0.5, 0.05]);
});

// ------------------------------------------------------------------ Groq (fake fetch only)
type Call = { url: string; init: RequestInit };
const fakeFetch = (respond: (call: Call) => Response) => {
  const calls: Call[] = [];
  const impl = (async (url: string | URL | Request, init?: RequestInit) => {
    const call = { url: String(url), init: init ?? {} };
    calls.push(call);
    return respond(call);
  }) as typeof fetch;
  return { impl, calls };
};
const groqReply = (content: string) => new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
const NEWS = [h('TCS wins large deal from UK insurer', 2), h('TCS shares slip after Accenture results', 6), h('TCS share price today live updates', 1)];

test('groqSentiment: valid JSON becomes an llm result with recency weighting', async () => {
  const f = fakeFetch(() => groqReply('{"scores":[{"i":0,"score":0.7},{"i":1,"score":-0.3}]}'));
  const r = await groqSentiment(NEWS, 'Tata Consultancy Services', { apiKey: 'test-key', fetchImpl: f.impl, now: NOW, model: 'openai/gpt-oss-20b' });
  assert.ok(r);
  assert.equal(r.method, 'llm');
  assert.equal(r.count, 2, 'generic title never sent or counted');
  assert.deepEqual(r.headlines.map((x) => [x.title, x.score, x.matched]), [
    ['TCS wins large deal from UK insurer', 0.7, []],
    ['TCS shares slip after Accenture results', -0.3, []],
  ]);
  const w0 = Math.pow(0.5, 2 / 36);
  const w1 = Math.pow(0.5, 6 / 36);
  // "TCS" titles don't contain "tata": both get the off-topic half weight, which cancels in the mean
  assert.equal(r.score, Math.round(((0.7 * w0 - 0.3 * w1) / (w0 + w1)) * 1000) / 1000);
  assert.equal(r.direction, 'bullish');

  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].url, 'https://api.groq.com/openai/v1/chat/completions');
  assert.equal((f.calls[0].init.headers as Record<string, string>).Authorization, 'Bearer test-key');
  const body = JSON.parse(String(f.calls[0].init.body)) as Record<string, unknown>;
  assert.equal(body.model, 'openai/gpt-oss-20b');
  assert.equal(body.temperature, 0);
  assert.deepEqual(body.response_format, { type: 'json_object' });
  assert.equal(body.reasoning_effort, 'low');
  assert.equal(body.include_reasoning, false);
  const prompt = (body.messages as { content: string }[])[1].content;
  assert.match(prompt, /Company: Tata Consultancy Services/);
  assert.match(prompt, /0\. TCS wins large deal from UK insurer\n1\. TCS shares slip after Accenture results/);
  assert.ok(!prompt.includes('live updates'));
});

test('groqSentiment: non-reasoning models get no reasoning fields', async () => {
  const f = fakeFetch(() => groqReply('{"scores":[{"i":0,"score":0.2}]}'));
  await groqSentiment(NEWS, 'TCS', { apiKey: 'k', fetchImpl: f.impl, now: NOW, model: 'llama-3.3-70b-versatile' });
  const body = JSON.parse(String(f.calls[0].init.body)) as Record<string, unknown>;
  assert.equal('reasoning_effort' in body, false);
  assert.equal('include_reasoning' in body, false);
});

test('groqSentiment: strict validation clamps scores and drops bad entries', async () => {
  const f = fakeFetch(() => groqReply('{"scores":[{"i":0,"score":3},{"i":1,"score":"bad"},{"i":7,"score":0.5},{"i":0,"score":-1}]}'));
  const r = await groqSentiment(NEWS, 'TCS', { apiKey: 'k', fetchImpl: f.impl, now: NOW });
  assert.ok(r);
  assert.equal(r.count, 1);
  assert.equal(r.headlines[0].score, 1, 'clamped, first entry for an index wins');
  assert.equal(parseScores('{"scores":[{"i":1.5,"score":0.2}]}', 3)?.size, 0);
  assert.equal(parseScores('[1,2]', 3), null);
  assert.equal(parseScores('```json\n{"scores":[{"i":0,"score":0.2}]}\n```', 1)?.get(0), 0.2);
});

test('groqSentiment: malformed JSON, no valid scores, HTTP errors, thrown fetch → null', async () => {
  const cases: (() => Response)[] = [
    () => groqReply('not json at all'),
    () => groqReply('{"result":"positive"}'),
    () => groqReply('{"scores":[{"i":9,"score":0.4}]}'),
    () => groqReply(''),
    () => new Response('{"error":{"message":"rate limited"}}', { status: 429, headers: { 'retry-after': '7' } }),
    () => new Response('{}', { status: 500 }),
    () => new Response('<html>', { status: 200 }),
    () => {
      throw new Error('network down');
    },
  ];
  for (const respond of cases) {
    const f = fakeFetch(respond);
    assert.equal(await groqSentiment(NEWS, 'TCS', { apiKey: 'k', fetchImpl: f.impl, now: NOW }), null);
  }
});

test('groqSentiment: no key or nothing to score → null without calling the API', async () => {
  const f = fakeFetch(() => groqReply('{"scores":[{"i":0,"score":0.5}]}'));
  const saved = process.env.GROQ_API_KEY;
  delete process.env.GROQ_API_KEY;
  try {
    assert.equal(await groqSentiment(NEWS, 'TCS', { fetchImpl: f.impl, now: NOW }), null);
    assert.equal(await groqSentiment(NEWS, 'TCS', { apiKey: '', fetchImpl: f.impl, now: NOW }), null);
    assert.equal(await groqSentiment([h('TCS share price today live updates', 1)], 'TCS', { apiKey: 'k', fetchImpl: f.impl, now: NOW }), null);
    assert.equal(await groqSentiment([], 'TCS', { apiKey: 'k', fetchImpl: f.impl, now: NOW }), null);
  } finally {
    if (saved !== undefined) process.env.GROQ_API_KEY = saved;
  }
  assert.equal(f.calls.length, 0);
});

test('a ticker alias counts as naming the company', () => {
  const now = Date.UTC(2026, 0, 10);
  const hs = [{ title: 'TCS bags large deal from European bank', time: now }];
  const plain = prepareHeadlines(hs, { company: 'Tata Consultancy Services', now });
  const aliased = prepareHeadlines(hs, { company: 'Tata Consultancy Services', aliases: ['TCS'], now });
  assert.ok(aliased[0].weight > plain[0].weight, 'the ticker match removes the off-topic discount');
  assert.equal(aliased[0].weight, 1);
});

test('when 3+ headlines name the company, the rest are left out', () => {
  const now = Date.UTC(2026, 0, 10);
  const hs = [
    { title: 'TCS bags large deal from European bank', time: now },
    { title: 'TCS profit rises 8% in December quarter', time: now - 1000 },
    { title: 'Tata Consultancy wins AI contract in UK', time: now - 2000 },
    { title: 'Infosys shares fall after guidance cut', time: now },
  ];
  const kept = prepareHeadlines(hs, { company: 'Tata Consultancy Services', aliases: ['TCS'], now });
  assert.equal(kept.length, 3);
  assert.ok(kept.every((p) => !/Infosys/.test(p.text)));
  // With fewer than 3 on-topic headlines, everything stays (off-topic ones discounted).
  assert.equal(prepareHeadlines(hs.slice(2), { company: 'Tata Consultancy Services', aliases: ['TCS'], now }).length, 2);
});
