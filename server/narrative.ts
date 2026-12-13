// AI-written cited narrative for a Confluence reading, on Groq's free tier (needs GROQ_API_KEY).
// The app sends the numbered facts it is showing; the model writes 3 to 5 sentences, each listing
// the facts it uses; checkNarrative then drops any sentence that cites nothing real, states a
// number no cited fact contains, or reads as an instruction to trade.
import { checkNarrative, MAX_FACTS, type NarrativeFact, type NarrativeSentence } from '../src/confluence/narrative.ts';
import { DEFAULT_MODEL } from './briefing.ts';

const ENDPOINT = 'https://api.groq.com/openai/v1/chat/completions';
const TTL_MS = 15 * 60_000;
const cache = new Map<string, { at: number; sentences: NarrativeSentence[]; model: string }>();

const SYSTEM = `You write the short cited summary of a stock's "Confluence" reading in a market app for retail investors in India and the US.
You are given numbered facts. Write 3 to 5 short, plain sentences that say what the readings show together: where they agree, where they disagree, and how much weight the score deserves.
Rules:
- Use only the facts given. Every sentence lists the numbers of the facts it relies on.
- Copy every number exactly as it appears in those facts. Never add numbers, dates, events, names or quotes that are not in the facts.
- No advice: never say buy, sell, hold, avoid, accumulate or exit; no price targets; no predictions of where the price will go.
- No markdown, no headings, no bullet points.
Reply with JSON only, exactly in this shape: {"sentences":[{"text":"...","cites":[1,4]}]}`;

export function narrativePrompt(symbol: string, name: string, facts: NarrativeFact[]): string {
  return `Stock: ${name} (${symbol})

Facts:
${facts.map((f) => `[${f.id}] ${f.text}`).join('\n')}`;
}

export function narrativeRequest(model: string, prompt: string): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model,
    messages: [
      { role: 'system', content: SYSTEM },
      { role: 'user', content: prompt },
    ],
    temperature: 0.2,
    max_completion_tokens: 1200,
    response_format: { type: 'json_object' },
  };
  if (model.startsWith('openai/gpt-oss')) Object.assign(body, { reasoning_effort: 'low', include_reasoning: false });
  else if (model.startsWith('qwen/')) Object.assign(body, { reasoning_effort: 'none' });
  return body;
}

/** Facts from a request body, validated: up to MAX_FACTS, ids 1..99, text up to 500 characters. */
export function parseFacts(raw: unknown): NarrativeFact[] | null {
  if (!Array.isArray(raw) || !raw.length || raw.length > MAX_FACTS) return null;
  const out: NarrativeFact[] = [];
  const seen = new Set<number>();
  for (const f of raw) {
    if (!f || typeof f !== 'object') return null;
    const { id, text, kind } = f as { id?: unknown; text?: unknown; kind?: unknown };
    if (typeof id !== 'number' || !Number.isInteger(id) || id < 1 || id > 99 || seen.has(id)) return null;
    if (typeof text !== 'string' || !text.trim() || text.length > 500) return null;
    seen.add(id);
    out.push({ id, text: text.replace(/\s+/g, ' ').trim(), kind: typeof kind === 'string' ? (kind as NarrativeFact['kind']) : 'stream' });
  }
  return out;
}

type GroqReply = { model?: string; choices?: { message?: { content?: string | null } }[]; error?: { message?: string } };

export async function aiNarrative(
  symbol: string,
  name: string,
  facts: NarrativeFact[],
  opts?: { apiKey?: string; model?: string; fetchImpl?: typeof fetch },
): Promise<{ sentences: NarrativeSentence[]; model: string; cached: boolean }> {
  const key = `${symbol}|${facts.map((f) => `${f.id}:${f.text}`).join('\n')}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return { sentences: hit.sentences, model: hit.model, cached: true };

  const model = opts?.model || process.env.GROQ_MODEL || DEFAULT_MODEL;
  const doFetch = opts?.fetchImpl ?? fetch;
  const r = await doFetch(ENDPOINT, {
    method: 'POST',
    headers: { Authorization: `Bearer ${opts?.apiKey ?? process.env.GROQ_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(narrativeRequest(model, narrativePrompt(symbol, name, facts))),
    signal: AbortSignal.timeout(45_000),
  });
  const data = (await r.json().catch(() => ({}))) as GroqReply;
  if (r.status === 401) throw new Error('Groq API key rejected');
  if (r.status === 429) {
    const wait = r.headers.get('retry-after');
    throw new Error(`Groq free-tier limit hit, try again${wait ? ` in ${wait}s` : ' shortly'}`);
  }
  if (!r.ok) throw new Error(`Groq error ${r.status}: ${data.error?.message ?? 'unknown'}`);

  const content = (data.choices?.[0]?.message?.content ?? '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    parsed = null;
  }
  const sentences = checkNarrative(parsed, facts);
  if (sentences.length < 2) throw new Error('The AI summary did not pass the citation check');
  const used = data.model || model;
  cache.set(key, { at: Date.now(), sentences, model: used });
  return { sentences, model: used, cached: false };
}
