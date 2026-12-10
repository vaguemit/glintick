import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { SupabaseAuth, bearer } from '../server/auth.ts';
import { MAX_PUSH_TOKENS, mergeIncomingAlerts, pushTokensOf, withPushToken } from '../server/store.ts';

const URL = 'https://abcdefghijklmnopqrst.supabase.co';
const NOW = 1_800_000_000_000;
const b64 = (o: unknown) => Buffer.from(typeof o === 'string' ? o : JSON.stringify(o)).toString('base64url');

const claims = (o: Record<string, unknown> = {}) => ({
  iss: `${URL}/auth/v1`,
  aud: 'authenticated',
  role: 'authenticated',
  sub: '11111111-2222-3333-4444-555555555555',
  email: 'a@example.com',
  exp: NOW / 1000 + 3600,
  ...o,
});

function jwt(alg: 'ES256' | 'RS256' | 'HS256', kid: string, key: KeyObject | null, body: Record<string, unknown>) {
  const head = `${b64({ alg, kid, typ: 'JWT' })}.${b64(body)}`;
  const sig = key ? sign('sha256', Buffer.from(head), alg === 'ES256' ? { key, dsaEncoding: 'ieee-p1363' } : key).toString('base64url') : b64('hmac');
  return `${head}.${sig}`;
}

const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const ec2 = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = (k: KeyObject, kid: string, alg: string) => ({ ...k.export({ format: 'jwk' }), kid, alg, use: 'sig' });

function fakeSupabase(keys: object[]) {
  const calls = { jwks: 0, user: 0 };
  const f = (async (url: string, init?: { headers?: Record<string, string> }) => {
    if (url.endsWith('/.well-known/jwks.json')) {
      calls.jwks++;
      return new Response(JSON.stringify({ keys }));
    }
    if (url.endsWith('/auth/v1/user')) {
      calls.user++;
      const ok = init?.headers?.Authorization?.includes('.') && init.headers.apikey === 'sb_publishable_x';
      return ok ? new Response(JSON.stringify({ id: claims().sub, email: 'a@example.com' })) : new Response('{}', { status: 401 });
    }
    return new Response('{}', { status: 404 });
  }) as unknown as typeof fetch;
  return { f, calls, keys };
}

test('auth: ES256 and RS256 tokens verify locally against the project keys', async () => {
  const sb = fakeSupabase([jwk(ec.publicKey, 'k1', 'ES256'), jwk(rsa.publicKey, 'k2', 'RS256')]);
  const auth = new SupabaseAuth({ url: URL, apiKey: 'sb_publishable_x', fetchImpl: sb.f, now: () => NOW });
  assert.equal((await auth.verify(jwt('ES256', 'k1', ec.privateKey, claims())))?.id, claims().sub);
  assert.equal((await auth.verify(jwt('RS256', 'k2', rsa.privateKey, claims())))?.email, 'a@example.com');
  assert.equal(sb.calls.jwks, 1); // keys cached
  assert.equal(sb.calls.user, 0); // no network check needed
});

test('auth: rejects forged, expired, wrong-project and non-user tokens', async () => {
  const sb = fakeSupabase([jwk(ec.publicKey, 'k1', 'ES256')]);
  const auth = new SupabaseAuth({ url: URL, apiKey: 'sb_publishable_x', fetchImpl: sb.f, now: () => NOW });
  assert.equal(await auth.verify(jwt('ES256', 'k1', ec2.privateKey, claims())), null, 'signed by another key');
  const good = jwt('ES256', 'k1', ec.privateKey, claims());
  const [h, , s] = good.split('.');
  assert.equal(await auth.verify(`${h}.${b64(claims({ sub: 'someone-else' }))}.${s}`), null, 'claims edited after signing');
  assert.equal(await auth.verify(jwt('ES256', 'k1', ec.privateKey, claims({ exp: NOW / 1000 - 120 }))), null, 'expired');
  assert.equal(await auth.verify(jwt('ES256', 'k1', ec.privateKey, claims({ iss: 'https://other.supabase.co/auth/v1' }))), null, 'other project');
  assert.equal(await auth.verify(jwt('ES256', 'k1', ec.privateKey, claims({ aud: 'anon', role: 'anon' }))), null, 'anon key, not a user');
  assert.equal(await auth.verify('not-a-token'), null);
});

test('auth: picks up a rotated key, but re-fetches at most once a minute', async () => {
  const sb = fakeSupabase([jwk(ec.publicKey, 'k1', 'ES256')]);
  let now = NOW;
  const auth = new SupabaseAuth({ url: URL, apiKey: 'sb_publishable_x', fetchImpl: sb.f, now: () => now });
  assert.ok(await auth.verify(jwt('ES256', 'k1', ec.privateKey, claims())));
  sb.keys.push(jwk(ec2.publicKey, 'k-new', 'ES256'));
  now += 30_000; // too soon to re-fetch: unknown key falls back to asking Supabase Auth
  assert.ok(await auth.verify(jwt('ES256', 'k-new', ec2.privateKey, claims())));
  assert.equal(sb.calls.jwks, 1);
  assert.equal(sb.calls.user, 1);
  now += 61_000; // later: re-fetches the key set and verifies locally
  assert.ok(await auth.verify(jwt('ES256', 'k-new', ec2.privateKey, claims({ sub: claims().sub, iat: 1 }))));
  assert.equal(sb.calls.jwks, 2);
  assert.equal(sb.calls.user, 1);
});

test('auth: legacy HS256 tokens are checked with Supabase Auth and the answer cached briefly', async () => {
  const sb = fakeSupabase([]);
  let now = NOW;
  const auth = new SupabaseAuth({ url: URL, apiKey: 'sb_publishable_x', fetchImpl: sb.f, now: () => now });
  const t = jwt('HS256', 'legacy', null, claims());
  assert.equal((await auth.verify(t))?.id, claims().sub);
  assert.ok(await auth.verify(t));
  assert.equal(sb.calls.user, 1);
  now += 3 * 60_000;
  assert.ok(await auth.verify(t));
  assert.equal(sb.calls.user, 2);
});

test('bearer header parsing', () => {
  assert.equal(bearer('Bearer abc.def.ghi'), 'abc.def.ghi');
  assert.equal(bearer('bearer  x'), 'x');
  assert.equal(bearer(undefined), null);
  assert.equal(bearer('Basic zzz'), null);
});

test('store helpers: phones per account and the fired-state merge', () => {
  assert.deepEqual(pushTokensOf({ pushToken: 'old', alerts: [], updatedAt: 0 }), ['old']);
  assert.deepEqual(withPushToken(['a', 'b'], 'b'), ['b', 'a']);
  assert.equal(withPushToken(Array.from({ length: 12 }, (_, i) => `t${i}`), 'new').length, MAX_PUSH_TOKENS);
  const fired = { id: 'x', symbol: 'AAPL', field: 'last' as const, op: 'above' as const, value: 1, active: false, firedAt: 50 };
  const phone = { ...fired, active: true, firedAt: undefined };
  assert.equal(mergeIncomingAlerts([fired], [phone], [])[0].active, false, 'server fired it; phone was stale');
  assert.equal(mergeIncomingAlerts([fired], [phone], ['x'])[0].active, true, 'phone re-armed it');
});
