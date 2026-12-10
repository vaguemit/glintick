import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chunk, sendPush, PUSH_BATCH, type PushMessage } from '../server/push.ts';
import { RateLimiter, clientKey } from '../server/ratelimit.ts';
import { FileDeviceStore } from '../server/store.ts';

const msg = (i: number): PushMessage => ({ to: `ExponentPushToken[${i}]`, title: 't', body: 'b', data: {} });

test('push: splits bursts into batches of at most 100 and reports dead tokens', async () => {
  assert.deepEqual(chunk([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);
  const sizes: number[] = [];
  const fakeFetch = (async (_url: string, init: { body: string }) => {
    const batch = JSON.parse(init.body) as PushMessage[];
    sizes.push(batch.length);
    // Every message whose token ends in 7] is no longer registered.
    const data = batch.map((m) => (m.to.endsWith('7]') ? { status: 'error', details: { error: 'DeviceNotRegistered' } } : { status: 'ok' }));
    return new Response(JSON.stringify({ data }));
  }) as unknown as typeof fetch;
  const dead = await sendPush(Array.from({ length: 250 }, (_, i) => msg(i)), fakeFetch);
  assert.deepEqual(sizes.sort((a, b) => b - a), [PUSH_BATCH, PUSH_BATCH, 50]);
  assert.equal(dead.length, 25); // 7, 17, 27 ... 247
  assert.ok(dead.includes('ExponentPushToken[247]'));
});

test('push: a failed batch does not stop the others', async () => {
  let calls = 0;
  const flaky = (async (_u: string, init: { body: string }) => {
    calls++;
    if (calls === 1) throw new Error('network down');
    return new Response(JSON.stringify({ data: (JSON.parse(init.body) as unknown[]).map(() => ({ status: 'ok' })) }));
  }) as unknown as typeof fetch;
  const warn = console.warn;
  console.warn = () => undefined;
  try {
    assert.deepEqual(await sendPush(Array.from({ length: 150 }, (_, i) => msg(i)), flaky), []);
  } finally {
    console.warn = warn;
  }
  assert.equal(calls, 2);
});

test('rate limiter: allows a burst, then refills at the per-minute rate', () => {
  const rl = new RateLimiter(6, 3); // 1 token every 10 s
  const t = 1_000_000;
  assert.equal(rl.take('a', t), 0);
  assert.equal(rl.take('a', t), 0);
  assert.equal(rl.take('a', t), 0);
  assert.equal(rl.take('a', t), 10); // empty: wait 10 s
  assert.equal(rl.take('b', t), 0); // other clients are unaffected
  assert.equal(rl.take('a', t + 10_000), 0);
});

test('client key: uses X-Forwarded-For only when the proxy is trusted', () => {
  assert.equal(clientKey('10.0.0.1', '203.0.113.9, 10.0.0.1', true), '203.0.113.9');
  assert.equal(clientKey('10.0.0.1', '203.0.113.9', false), '10.0.0.1');
});

test('file store: survives a restart, writes atomically, forgets dead tokens', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-store-'));
  const file = path.join(dir, 'data.json');
  const alert = { id: 'x', symbol: 'AAPL', field: 'last' as const, op: 'above' as const, value: 1, active: true };
  const a = new FileDeviceStore(file);
  await a.put('dev-1', { pushToken: 'tok-1', alerts: [alert], updatedAt: 1 });
  await a.put('dev-2', { pushToken: 'tok-2', alerts: [{ ...alert, active: false }], updatedAt: 1 });
  await a.forgetPushTokens(['tok-2']);
  await a.flush();
  assert.equal(fs.existsSync(`${file}.tmp`), false);

  const b = new FileDeviceStore(file);
  assert.deepEqual((await b.withActiveAlerts()).map(([id]) => id), ['dev-1']);
  assert.equal((await b.get('dev-2'))?.pushToken, undefined);
  assert.deepEqual(await b.stats(), { devices: 2, activeAlerts: 1 });
  fs.rmSync(dir, { recursive: true, force: true });
});
