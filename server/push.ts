// Expo push sending. Expo accepts at most 100 messages per request, so large bursts are split
// into batches sent a few at a time. Tokens Expo reports as DeviceNotRegistered are returned so
// the caller can forget them.
const EXPO_PUSH_URL = 'https://exp.host/--/api/v2/push/send';
export const PUSH_BATCH = 100;
const PARALLEL = 4;

export type PushMessage = { to: string; title: string; body: string; data: Record<string, unknown> };

export function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

type Ticket = { status?: string; details?: { error?: string } };

/** Sends every message; resolves with the tokens that are no longer registered. */
export async function sendPush(messages: PushMessage[], fetchImpl: typeof fetch = fetch): Promise<string[]> {
  const dead: string[] = [];
  const batches = chunk(messages, PUSH_BATCH);
  for (const group of chunk(batches, PARALLEL)) {
    await Promise.all(
      group.map(async (batch) => {
        try {
          const res = await fetchImpl(EXPO_PUSH_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(batch.map((m) => ({ ...m, sound: 'default', priority: 'high', channelId: 'alerts' }))),
          });
          const json = (await res.json().catch(() => ({}))) as { data?: Ticket[] };
          (json.data ?? []).forEach((t, i) => {
            if (t?.details?.error === 'DeviceNotRegistered' && batch[i]) dead.push(batch[i].to);
          });
        } catch (e) {
          console.warn('push batch failed', (e as Error).message);
        }
      }),
    );
  }
  return dead;
}
