// Checks the Supabase sign-in token the app sends (Authorization: Bearer <access token>), so the
// server knows which account a request belongs to. Per Supabase's guidance:
// - ES256 / RS256 tokens are verified locally against the project's public keys (JWKS), cached
//   briefly and re-fetched when an unknown key id appears (key rotation);
// - anything else (legacy HS256 projects) is checked with Supabase Auth: GET /auth/v1/user.
// Only signed-in user tokens are accepted (aud/role "authenticated", issuer = this project).
import { createPublicKey, verify as cryptoVerify, type KeyObject } from 'node:crypto';

export type AuthUser = { id: string; email?: string };

type Jwk = { kty?: string; kid?: string; alg?: string; [field: string]: unknown };
type Header = { alg?: string; kid?: string; typ?: string };
type Claims = { iss?: string; aud?: string | string[]; role?: string; sub?: string; exp?: number; email?: string; is_anonymous?: boolean };

const JWKS_TTL_MS = 10 * 60_000;
const REFETCH_GAP_MS = 60_000;
const USER_CHECK_TTL_MS = 2 * 60_000;
const SKEW_S = 30;

const b64url = (s: string) => Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
const decodePart = <T,>(s: string): T | null => {
  try {
    return JSON.parse(b64url(s).toString('utf8')) as T;
  } catch {
    return null;
  }
};

export class SupabaseAuth {
  private url: string;
  private apiKey: string;
  private fetchImpl: typeof fetch;
  private now: () => number;
  private keys = new Map<string, { key: KeyObject; alg?: string }>();
  private keysAt = 0;
  private lastFetch = 0;
  private checked = new Map<string, { user: AuthUser | null; until: number }>();

  constructor(opts: { url: string; apiKey?: string; fetchImpl?: typeof fetch; now?: () => number }) {
    this.url = opts.url.replace(/\/+$/, '');
    this.apiKey = opts.apiKey ?? '';
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.now = opts.now ?? Date.now;
  }

  get issuer() {
    return `${this.url}/auth/v1`;
  }

  /** The signed-in user for this token, or null if it isn't a valid, current user token. */
  async verify(token: string): Promise<AuthUser | null> {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const header = decodePart<Header>(parts[0]);
    const claims = decodePart<Claims>(parts[1]);
    if (!header || !claims || !this.claimsOk(claims)) return null;

    if (header.alg === 'ES256' || header.alg === 'RS256') {
      const key = await this.keyFor(header.kid);
      if (key) {
        const ok = cryptoVerify(
          'sha256',
          Buffer.from(`${parts[0]}.${parts[1]}`),
          header.alg === 'ES256' ? { key: key.key, dsaEncoding: 'ieee-p1363' } : key.key,
          b64url(parts[2]),
        );
        return ok ? { id: claims.sub!, email: claims.email } : null;
      }
    }
    return this.checkWithAuthServer(token, claims);
  }

  private claimsOk(c: Claims) {
    const aud = Array.isArray(c.aud) ? c.aud : [c.aud];
    return (
      c.iss === this.issuer &&
      aud.includes('authenticated') &&
      c.role === 'authenticated' &&
      typeof c.sub === 'string' &&
      c.sub.length > 0 &&
      typeof c.exp === 'number' &&
      c.exp + SKEW_S > this.now() / 1000
    );
  }

  private async keyFor(kid: string | undefined) {
    const fresh = this.now() - this.keysAt < JWKS_TTL_MS;
    const find = () => (kid ? this.keys.get(kid) : this.keys.size === 1 ? [...this.keys.values()][0] : undefined);
    if (fresh && find()) return find();
    // Stale, or a key id we haven't seen (rotation): re-fetch, but not more than once a minute.
    if (this.now() - this.lastFetch >= REFETCH_GAP_MS || !fresh) await this.loadKeys();
    return find();
  }

  private async loadKeys() {
    this.lastFetch = this.now();
    try {
      const res = await this.fetchImpl(`${this.issuer}/.well-known/jwks.json`);
      if (!res.ok) return;
      const { keys = [] } = (await res.json()) as { keys?: Jwk[] };
      const next = new Map<string, { key: KeyObject; alg?: string }>();
      for (const jwk of keys) {
        if (!jwk.kid || (jwk.kty !== 'EC' && jwk.kty !== 'RSA')) continue;
        try {
          next.set(jwk.kid, { key: createPublicKey({ key: jwk, format: 'jwk' } as Parameters<typeof createPublicKey>[0]), alg: jwk.alg });
        } catch {}
      }
      this.keys = next;
      this.keysAt = this.now();
    } catch (e) {
      console.warn('JWKS fetch failed', (e as Error).message);
    }
  }

  /** Legacy HS256 projects (or no matching public key): ask Supabase Auth, and remember the answer briefly. */
  private async checkWithAuthServer(token: string, claims: Claims): Promise<AuthUser | null> {
    const hit = this.checked.get(token);
    if (hit && hit.until > this.now()) return hit.user;
    let user: AuthUser | null = null;
    try {
      const res = await this.fetchImpl(`${this.issuer}/user`, { headers: { apikey: this.apiKey, Authorization: `Bearer ${token}` } });
      if (res.ok) {
        const u = (await res.json()) as { id?: string; email?: string };
        if (u.id && u.id === claims.sub) user = { id: u.id, email: u.email };
      }
    } catch (e) {
      console.warn('auth check failed', (e as Error).message);
      return null; // don't cache a network failure
    }
    const until = Math.min(this.now() + USER_CHECK_TTL_MS, (claims.exp ?? 0) * 1000);
    this.checked.set(token, { user, until });
    if (this.checked.size > 20_000) for (const [k, v] of this.checked) if (v.until <= this.now()) this.checked.delete(k);
    return user;
  }
}

/** The bearer token from an Authorization header, if any. */
export const bearer = (h: string | string[] | undefined) => {
  const v = Array.isArray(h) ? h[0] : h;
  const m = v?.match(/^Bearer\s+(.+)$/i);
  return m ? m[1].trim() : null;
};
