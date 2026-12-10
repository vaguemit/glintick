// Per-client token buckets, so one phone (or one abuser) can't use up the shared Groq quota or
// flood the quote endpoint. In memory, so limits are per server process; with several API
// processes behind a load balancer, move this to Redis (see docs/SCALING.md).
export class RateLimiter {
  private buckets = new Map<string, { tokens: number; at: number }>();
  private perMinute: number;
  private burst: number;

  constructor(perMinute: number, burst = perMinute) {
    this.perMinute = perMinute;
    this.burst = burst;
  }

  /** Takes one token for `key`. Returns 0 when allowed, otherwise seconds until the next token. */
  take(key: string, now = Date.now()): number {
    const b = this.buckets.get(key) ?? { tokens: this.burst, at: now };
    b.tokens = Math.min(this.burst, b.tokens + ((now - b.at) / 60_000) * this.perMinute);
    b.at = now;
    if (b.tokens >= 1) {
      b.tokens -= 1;
      this.buckets.set(key, b);
      if (this.buckets.size > 50_000) this.prune(now);
      return 0;
    }
    this.buckets.set(key, b);
    return Math.ceil(((1 - b.tokens) / this.perMinute) * 60);
  }

  /** Drops buckets that have refilled completely; they behave the same as a missing bucket. */
  private prune(now: number) {
    for (const [k, b] of this.buckets) if (b.tokens + ((now - b.at) / 60_000) * this.perMinute >= this.burst) this.buckets.delete(k);
  }
}

/** Who is calling: the device id when the route has one, else the client address. */
export function clientKey(remote: string | undefined, forwardedFor: string | string[] | undefined, trustProxy: boolean): string {
  const fwd = Array.isArray(forwardedFor) ? forwardedFor[0] : forwardedFor;
  if (trustProxy && fwd) return fwd.split(',')[0].trim();
  return remote ?? 'unknown';
}
