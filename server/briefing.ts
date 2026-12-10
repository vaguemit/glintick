// AI "why is it moving" summary, written by an open model on Groq's free tier from today's
// numbers and headlines. Optional: runs only when GROQ_API_KEY is set (free key, console.groq.com/keys).
// Without it the app shows the free rules-based briefing from src/briefing.ts.
import { briefingFacts, type BriefingInput } from '../src/briefing.ts';

const ENDPOINT = 'https://api.groq.com/openai/v1/chat/completions';
// gpt-oss-20b: production model on Groq's free plan (about 30 requests/min, 1,000/day).
// Override with GROQ_MODEL, e.g. llama-3.3-70b-versatile or openai/gpt-oss-120b.
export const DEFAULT_MODEL = 'openai/gpt-oss-20b';
const MODEL = () => process.env.GROQ_MODEL || DEFAULT_MODEL;
const TTL_MS = 15 * 60_000;
const cache = new Map<string, { at: number; text: string; model: string }>();

export const aiEnabled = () => Boolean(process.env.GROQ_API_KEY);

const SYSTEM = `You write the "Why is it moving?" note in a stock market app for retail investors in India and the US.
Write 3 or 4 plain sentences. Lead with the size and direction of today's move and whether it is the market or the stock itself.
Then give the most likely reason, using only the facts and headlines provided; if the headlines don't explain the move, say the cause isn't clear from today's news.
Mention volume or an upcoming results date only if it is in the facts. Never invent numbers, events or quotes.
No advice, no price targets, no predictions, no bullet points, no headings, no markdown.`;

export function briefingPrompt(input: BriefingInput): string {
  const facts = briefingFacts(input).filter((f) => f.kind !== 'news').map((f) => `- ${f.text}`).join('\n');
  const headlines = input.news.slice(0, 8).map((n) => `- ${n.title}${n.source ? ` (${n.source})` : ''}`).join('\n') || '- none found';
  return `Stock: ${input.name} (${input.symbol})
Price ${input.snap.price} ${input.snap.currency}, change ${input.snap.changePct.toFixed(2)}% today.

Facts:
${facts}

Today's headlines:
${headlines}`;
}

/** Request body for Groq's OpenAI-compatible chat endpoint. Reasoning models get a low effort
 *  and no reasoning text in the reply; other models (Llama) get neither field, which they reject. */
export function groqRequest(model: string, prompt: string): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model,
    messages: [
      { role: 'system', content: SYSTEM },
      { role: 'user', content: prompt },
    ],
    temperature: 0.3,
    max_completion_tokens: 1024,
  };
  if (model.startsWith('openai/gpt-oss')) Object.assign(body, { reasoning_effort: 'low', include_reasoning: false });
  else if (model.startsWith('qwen/')) Object.assign(body, { reasoning_effort: 'none' });
  return body;
}

type GroqReply = { model?: string; choices?: { message?: { content?: string | null }; finish_reason?: string }[]; error?: { message?: string } };

export async function aiBriefing(input: BriefingInput): Promise<{ text: string; model: string; cached: boolean }> {
  const key = `${input.symbol}:${input.snap.changePct.toFixed(1)}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return { text: hit.text, model: hit.model, cached: true };

  const model = MODEL();
  const r = await fetch(ENDPOINT, {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.GROQ_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(groqRequest(model, briefingPrompt(input))),
    signal: AbortSignal.timeout(45_000),
  });
  const data = (await r.json().catch(() => ({}))) as GroqReply;
  if (r.status === 401) throw new Error('Groq API key rejected');
  if (r.status === 429) {
    const wait = r.headers.get('retry-after');
    throw new Error(`Groq free-tier limit hit, try again${wait ? ` in ${wait}s` : ' shortly'}`);
  }
  if (!r.ok) throw new Error(`Groq error ${r.status}: ${data.error?.message ?? 'unknown'}`);

  const text = (data.choices?.[0]?.message?.content ?? '').replace(/\*\*|__|^#+\s*/gm, '').trim();
  if (!text) throw new Error('Empty summary');
  const used = data.model || model;
  cache.set(key, { at: Date.now(), text, model: used });
  return { text, model: used, cached: false };
}
