import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fingerprint, merge3, mergeData, planSync, sanitize, type SyncData } from '../src/cloud/merge.ts';

const wl = (id: string, symbols: string[], name = id) => ({ id, name, symbols });
const lot = (id: string, qty: number) => ({ id, symbol: 'TCS.NS', qty, avgCost: 3000, currency: 'INR' as const, buyDate: '2026-01-02' });
const alert = (id: string, value: number, active = true) => ({ id, symbol: 'AAPL', field: 'last' as const, op: 'above' as const, value, active });
const data = (o: Partial<SyncData>): SyncData => ({ watchlists: [], lots: [], alerts: [], settings: {}, ...o });

test('fingerprint ignores key order and undefined fields', () => {
  const a = data({ settings: { displayCurrency: 'INR' }, lots: [lot('a', 1)] });
  const b = { settings: { displayCurrency: 'INR' as const }, alerts: [], lots: [{ ...lot('a', 1), note: undefined }], watchlists: [] };
  assert.equal(fingerprint(a), fingerprint(b));
  assert.notEqual(fingerprint(a), fingerprint(data({ lots: [lot('a', 2)] })));
});

test('merge3: first sync is a union with this phone winning clashes', () => {
  const out = merge3([], [lot('a', 1), lot('b', 5)], [lot('b', 9), lot('c', 2)]);
  assert.deepEqual(out.map((x) => [x.id, x.qty]), [['a', 1], ['b', 5], ['c', 2]]);
});

test('merge3: deletions on either side stick, edits on the other side win', () => {
  const base = [lot('a', 1), lot('b', 1), lot('c', 1)];
  const local = [lot('a', 1), lot('c', 7)]; // deleted b, edited c
  const remote = [lot('b', 1), lot('c', 1), lot('d', 4)]; // deleted a, added d
  assert.deepEqual(merge3(base, local, remote).map((x) => [x.id, x.qty]), [['c', 7], ['d', 4]]);
});

test('merge3: an item deleted here but edited elsewhere comes back', () => {
  const out = merge3([lot('a', 1)], [], [lot('a', 3)]);
  assert.deepEqual(out.map((x) => x.qty), [3]);
});

test('mergeData: same watchlist edited on two phones keeps both additions, honours removals', () => {
  const base = data({ watchlists: [wl('core', ['A', 'B', 'C'])] });
  const local = data({ watchlists: [wl('core', ['A', 'C', 'D'])] }); // removed B, added D
  const remote = data({ watchlists: [wl('core', ['A', 'B', 'C', 'E'])] }); // added E
  assert.deepEqual(mergeData(base, local, remote).watchlists[0].symbols, ['A', 'C', 'D', 'E']);
});

test('mergeData: fired trigger state from the other phone is taken when unchanged here', () => {
  const base = data({ alerts: [alert('x', 200)] });
  const remote = data({ alerts: [{ ...alert('x', 200, false), firedAt: 123 }] });
  const out = mergeData(base, base, remote);
  assert.equal(out.alerts[0].active, false);
  assert.equal(out.alerts[0].firedAt, 123);
});

test('planSync covers every case', () => {
  const local = data({ lots: [lot('a', 1)] });
  const remote = { ...local, version: 3 };
  const meta = { userId: 'u', version: 3, base: local };
  assert.equal(planSync({ meta: null, userId: 'u', local, remote: null, fresh: false }).kind, 'upload');
  assert.equal(planSync({ meta: null, userId: 'u', local, remote: null, fresh: true }).kind, 'none');
  assert.equal(planSync({ meta: null, userId: 'u', local, remote, fresh: true }).kind, 'download');
  assert.equal(planSync({ meta: null, userId: 'u', local, remote, fresh: false }).kind, 'merge');
  assert.equal(planSync({ meta: { ...meta, userId: 'someone-else' }, userId: 'u', local, remote, fresh: false }).kind, 'merge');
  assert.equal(planSync({ meta, userId: 'u', local, remote, fresh: false }).kind, 'none');
  assert.equal(planSync({ meta, userId: 'u', local, remote: { ...remote, version: 4 }, fresh: false }).kind, 'download');
  const edited = data({ lots: [lot('a', 2)] });
  assert.equal(planSync({ meta, userId: 'u', local: edited, remote, fresh: false }).kind, 'push');
  assert.equal(planSync({ meta, userId: 'u', local: edited, remote: { ...remote, version: 4 }, fresh: false }).kind, 'merge');
});

test('sanitize drops malformed rows instead of crashing', () => {
  const out = sanitize({ watchlists: [wl('a', ['X']), { id: 1 }, null], lots: 'nope', alerts: [alert('z', 1), { id: 'bad' }], settings: null });
  assert.equal(out.watchlists.length, 1);
  assert.deepEqual(out.lots, []);
  assert.equal(out.alerts.length, 1);
  assert.deepEqual(out.settings, {});
});
