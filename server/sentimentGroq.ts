// Headline sentiment scored by an open model on Groq's free tier (server only; needs GROQ_API_KEY).
// Returns null when there's no key or the call fails, so callers fall back to the lexicon.
// OWNER: sentiment agent. Contract in ../src/confluence/types.ts.
import type { Headline, SentimentResult } from '../src/confluence/types.ts';
import { aggregateSentiment, prepareHeadlines } from '../src/confluence/sentiment.ts';

const ENDPOINT = 'https://api.groq.com/openai/v1/chat/completions';
// Same default as server/briefing.ts: production model on Groq's free plan. Override with GROQ_MODEL.
const DEFAULT_MODEL = 'openai/gpt-oss-20b';
/** Most headlines sent in one request (keeps the prompt and reply small). */
const MAX_HEADLINES = 25;
const TIMEOUT_MS = 30_000;

const SYSTEM = `You rate news headlines for a stock market app used by retail investors in India and the US.
For each numbered headline, give its likely effect on the named company's share price, from -1 (clearly negative) to 1 (clearly positive); 0 when it is neutral, unrelated to the company, or unclear.
Judge only from the headline text. Do not use outside knowledge, do not guess at events not stated.
Reply with JSON only, in exactly this shape: {"scores":[{"i":0,"score":0.4},{"i":1,"score":-0.2}]} with one entry per headline.`;

export function sentimentPrompt(company: string, titles: string[]): string {
  return `Company: ${company}

Headlines:
${titles.map((t, i) => `${i}. ${t}`).join('\n')}`;
}

/** Request body for Groq's OpenAI-compatible chat endpoint, mirroring groqRequest in briefing.ts. */
export function sentimentRequest(model: string, prompt: string): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model,
    messages: [
      { role: 'system', content: SYSTEM },
      { role: 'user', content: prompt },
    ],
    temperature: 0,
    max_completion_tokens: 1024,
    response_format: { type: 'json_object' },
  };
  if (model.startsWith('openai/gpt-oss')) Object.assign(body, { reasoning_effort: 'low', include_reasoning: false });
  else if (model.startsWith('qwen/')) Object.assign(body, { reasoning_effort: 'none' });
  return body;
}

type GroqReply = { choices?: { message?: { content?: string | null } }[] };

/** Valid scores by headline index from the model's JSON; entries out of range or not numeric are skipped. */
export function parseScores(content: string, n: number): Map<number, number> | null {
  const text = content.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const list = (parsed as { scores?: unknown }).scores;
  if (!Array.isArray(list)) return null;
  const out = new Map<number, number>();
  for (const e of list) {
    if (!e || typeof e !== 'object') continue;
    const { i, score } = e as { i?: unknown; score?: unknown };
    if (typeof i !== 'number' || !Number.isInteger(i) || i < 0 || i >= n) continue;
    if (typeof score !== 'number' || !Number.isFinite(score)) continue;
    if (!out.has(i)) out.set(i, Math.min(1, Math.max(-1, score)));
  }
  return out;
}

export async function groqSentiment(
  headlines: Headline[],
  company: string,
  opts?: { apiKey?: string; model?: string; fetchImpl?: typeof fetch; now?: number },
): Promise<SentimentResult | null> {
  try {
    const apiKey = opts?.apiKey ?? process.env.GROQ_API_KEY;
    if (!apiKey) return null;
    const prepared = prepareHeadlines(headlines, { company, now: opts?.now }).slice(0, MAX_HEADLINES);
    if (!prepared.length) return null;

    const model = opts?.model || process.env.GROQ_MODEL || DEFAULT_MODEL;
    const doFetch = opts?.fetchImpl ?? fetch;
    const r = await doFetch(ENDPOINT, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(sentimentRequest(model, sentimentPrompt(company, prepared.map((p) => p.text)))),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!r.ok) return null;
    const data = (await r.json()) as GroqReply;
    const content = data?.choices?.[0]?.message?.content;
    if (typeof content !== 'string' || !content.trim()) return null;
    const scores = parseScores(content, prepared.length);
    if (!scores || !scores.size) return null;

    const items = prepared.flatMap((p, i) => {
      const s = scores.get(i);
      return s === undefined ? [] : [{ headline: p.headline, weight: p.weight, score: Math.round(s * 1000) / 1000 || 0, matched: [] }];
    });
    if (!items.length) return null;
    return aggregateSentiment(items, 'llm');
  } catch {
    return null;
  }
}
