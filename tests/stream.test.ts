import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import type { AddressInfo } from 'node:net';
// The server's own copy of ws (v8); the app's top-level node_modules has an older one.
import { WebSocketServer } from '../server/node_modules/ws/wrapper.mjs';
import { AngelStream, diffKeys, parseTick, streamMessage, type StreamKey } from '../server/angelStream.ts';
import { PriceHub, chooseDivisor, toLiveQuote } from '../server/prices.ts';
import { applyLive, fromWire, streamUrl } from '../src/live.ts';

/** A QUOTE-mode (123-byte) packet as Angel One sends it: little-endian, prices as integers. */
function quotePacket(o: { token: string; exchangeType?: number; ltp: number; close?: number; open?: number; high?: number; low?: number; volume?: number }) {
  const b = Buffer.alloc(123);
  b.writeUInt8(2, 0);
  b.writeUInt8(o.exchangeType ?? 1, 1);
  b.write(o.token, 2, 'ascii');
  b.writeBigInt64LE(7n, 27); // sequence
  b.writeBigInt64LE(1_765_400_000_000n, 35); // exchange time
  b.writeBigInt64LE(BigInt(o.ltp), 43);
  b.writeBigInt64LE(10n, 51);
  b.writeBigInt64LE(BigInt(o.ltp), 59);
  b.writeBigInt64LE(BigInt(o.volume ?? 0), 67);
  b.writeDoubleLE(1000, 75);
  b.writeDoubleLE(900, 83);
  b.writeBigInt64LE(BigInt(o.open ?? 0), 91);
  b.writeBigInt64LE(BigInt(o.high ?? 0), 99);
  b.writeBigInt64LE(BigInt(o.low ?? 0), 107);
  b.writeBigInt64LE(BigInt(o.close ?? 0), 115);
  return b;
}

test('parseTick reads QUOTE packets and both LTP packet sizes', () => {
  const q = parseTick(quotePacket({ token: '2885', ltp: 127_880, close: 132_490, open: 131_000, high: 131_500, low: 127_500, volume: 4_200_000 }));
  assert.ok(q);
  assert.equal(q.token, '2885');
  assert.equal(q.exchangeType, 1);
  assert.equal(q.ltp, 1278.8);
  assert.equal(q.close, 1324.9);
  assert.equal(q.high, 1315);
  assert.equal(q.volume, 4_200_000);

  const ltp51 = Buffer.alloc(51);
  ltp51.writeUInt8(1, 0);
  ltp51.writeUInt8(3, 1);
  ltp51.write('99919000', 2, 'ascii');
  ltp51.writeBigInt64LE(8_530_012n, 43);
  assert.deepEqual([parseTick(ltp51)?.token, parseTick(ltp51)?.ltp, parseTick(ltp51)?.exchangeType], ['99919000', 85300.12, 3]);

  const ltp47 = Buffer.alloc(47);
  ltp47.writeUInt8(1, 0);
  ltp47.writeUInt8(1, 1);
  ltp47.write('99926000', 2, 'ascii');
  ltp47.writeInt32LE(2_571_945, 43);
  assert.equal(parseTick(ltp47)?.ltp, 25719.45);

  assert.equal(parseTick(Buffer.from('pong')), null);
  assert.equal(parseTick(Buffer.alloc(60)), null); // mode 0
});

test('subscribe messages group tokens by exchange; diffs only send changes', () => {
  const msg = JSON.parse(streamMessage('subscribe', [{ exchangeType: 1, token: '2885' }, { exchangeType: 3, token: '500325' }, { exchangeType: 1, token: '11536' }], 'sp00000001'));
  assert.deepEqual(msg, {
    correlationID: 'sp00000001',
    action: 1,
    params: { mode: 2, tokenList: [{ exchangeType: 1, tokens: ['2885', '11536'] }, { exchangeType: 3, tokens: ['500325'] }] },
  });
  assert.equal(JSON.parse(streamMessage('unsubscribe', [{ exchangeType: 1, token: '1' }], 'x')).action, 0);

  const current = new Map<string, StreamKey>([['1:2885', { exchangeType: 1, token: '2885' }], ['1:1594', { exchangeType: 1, token: '1594' }]]);
  const d = diffKeys(current, [{ exchangeType: 1, token: '2885' }, { exchangeType: 1, token: '11536' }]);
  assert.deepEqual(d.add, [{ exchangeType: 1, token: '11536' }]);
  assert.deepEqual(d.remove, [{ exchangeType: 1, token: '1594' }]);
});

test('price units: paise or rupees is decided against a known price', () => {
  assert.equal(chooseDivisor(127_880, 1278.8), 100);
  assert.equal(chooseDivisor(1278.8, 1279), 1);
  assert.equal(chooseDivisor(127_880, undefined), null);
  const q = toLiveQuote({ mode: 2, exchangeType: 1, token: 'x', exchangeTime: 0, ltp: 127_880, close: 132_490 }, 100, 5);
  assert.equal(q.price, 1278.8);
  assert.equal(Math.round(q.change * 100) / 100, -46.1);
  assert.equal(Math.round(q.changePct * 100) / 100, -3.48);
});

test('price hub maps tokens back to symbols and waits for a reference price', async () => {
  const fake = new EventEmitter() as EventEmitter & { state: { connected: boolean }; setKeys: (k: StreamKey[]) => void; keys: StreamKey[] };
  fake.state = { connected: true };
  fake.keys = [];
  fake.setKeys = (k) => (fake.keys = k);
  const refs: Record<string, number> = {};
  const hub = new PriceHub(fake as never, async (s) => (s === 'RELIANCE.NS' ? { exchange: 'NSE', token: '2885' } : s === '^BSESN' ? { exchange: 'BSE', token: '99919000' } : null), (s) => refs[s]);
  await hub.watch(['RELIANCE.NS', '^BSESN', 'NOPE.NS']);
  assert.deepEqual(fake.keys.map((k) => `${k.exchangeType}:${k.token}`).sort(), ['1:2885', '3:99919000']);

  const seen: [string, number][] = [];
  hub.on('quote', (sym: string, q: { price: number }) => seen.push([sym, q.price]));
  const raw = { mode: 2, exchangeType: 1, token: '2885', exchangeTime: 0, ltp: 127_880, close: 132_490 };
  fake.emit('tick', raw);
  assert.equal(seen.length, 0, 'no reference price yet: unit unknown, tick held back');
  refs['RELIANCE.NS'] = 1279;
  fake.emit('tick', raw);
  assert.deepEqual(seen, [['RELIANCE.NS', 1278.8]]);
  assert.equal(hub.get('RELIANCE.NS')?.price, 1278.8);
  assert.equal(hub.get('NOPE.NS'), undefined);
});

test('stream client: Angel headers, subscribe, binary ticks, heartbeat reply, resubscribe on change', async () => {
  const wss = new WebSocketServer({ port: 0 });
  const port = (wss.address() as AddressInfo).port;
  const got: { headers?: Record<string, string | string[] | undefined>; messages: string[] } = { messages: [] };
  wss.on('connection', (ws, req) => {
    got.headers = req.headers;
    ws.on('message', (m) => {
      const text = m.toString();
      got.messages.push(text);
      if (text === 'ping') return ws.send('pong');
      const msg = JSON.parse(text);
      if (msg.action === 1) ws.send(quotePacket({ token: '2885', ltp: 127_880, close: 132_490 }));
    });
  });
  const stream = new AngelStream(async () => ({ jwt: 'jwt123', feedToken: 'feed456', apiKey: 'key789', clientCode: 'C123' }), { url: `ws://127.0.0.1:${port}`, divisor: () => 1 });
  try {
    const tick = new Promise<{ token: string; ltp: number }>((resolve) => stream.once('tick', resolve));
    stream.setKeys([{ exchangeType: 1, token: '2885' }]);
    const t = await tick;
    assert.deepEqual([t.token, t.ltp], ['2885', 127_880]);
    assert.equal(got.headers?.authorization, 'Bearer jwt123');
    assert.equal(got.headers?.['x-api-key'], 'key789');
    assert.equal(got.headers?.['x-client-code'], 'C123');
    assert.equal(got.headers?.['x-feed-token'], 'feed456');
    assert.equal(stream.state.connected, true);

    stream.setKeys([{ exchangeType: 1, token: '11536' }]);
    await new Promise((r) => setTimeout(r, 100));
    const actions = got.messages.filter((m) => m !== 'ping').map((m) => JSON.parse(m));
    assert.deepEqual(actions.map((a) => [a.action, a.params.tokenList[0].tokens[0]]), [[1, '2885'], [0, '2885'], [1, '11536']]);

    stream.setKeys([]);
    assert.equal(stream.state.connected, false, 'nothing to watch: connection closed');
  } finally {
    stream.stop();
    await new Promise((r) => wss.close(r));
  }
});

test('app helpers: live fields onto snapshots, socket address', () => {
  const snap = { symbol: 'RELIANCE.NS', name: 'Reliance', exchange: 'NSE', currency: 'INR', type: 'EQUITY', price: 1270, change: -50, changePct: -3.8, marketState: 'REGULAR', time: 0 } as never;
  const prev = { 'RELIANCE.NS': snap };
  const next = applyLive(prev, { 'RELIANCE.NS': { p: 1278.8, c: -46.1, cp: -3.48, s: 'angel' }, 'TCS.NS': { p: 1, c: 0, cp: 0, s: 'angel' } });
  assert.equal(next['RELIANCE.NS'].price, 1278.8);
  assert.equal(next['RELIANCE.NS'].source, 'angel');
  assert.equal(next['RELIANCE.NS'].name, 'Reliance');
  assert.equal('TCS.NS' in next, false, 'symbols the app has no snapshot for are skipped');
  assert.equal(applyLive(next, { 'RELIANCE.NS': { p: 1278.8, c: -46.1, cp: -3.48, s: 'angel' } }), next, 'unchanged: same object, no re-render');
  assert.deepEqual(fromWire({ p: 1, c: 0, cp: 0, h: 2, s: 'angel' }), { price: 1, change: 0, changePct: 0, high: 2, source: 'angel' });
  assert.equal(streamUrl('https://sp.example.com/', 'k&1', 'tok'), 'wss://sp.example.com/stream?key=k%261&token=tok');
  assert.equal(streamUrl('http://192.168.1.5:8787', '', null), 'ws://192.168.1.5:8787/stream');
});
