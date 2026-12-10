// Fixed-window, in-memory rate limiter. Enough for a single instance (Render's free plan runs one).
// Several instances would each keep their own counts: move to the database or Redis before scaling out.
export interface RateLimitResult {
  ok: boolean;
  remaining: number;
  retryAfterSec: number;
}

export interface RateLimiter {
  check(key: string, now?: number): RateLimitResult;
  reset(): void;
}

export function createRateLimiter(opts: { limit: number; windowMs: number; maxKeys?: number }): RateLimiter {
  const maxKeys = opts.maxKeys ?? 10_000;
  const windows = new Map<string, { start: number; count: number }>();

  return {
    check(key, now = Date.now()) {
      let w = windows.get(key);
      if (!w || now - w.start >= opts.windowMs) {
        if (!w && windows.size >= maxKeys) {
          for (const [k, v] of windows) if (now - v.start >= opts.windowMs) windows.delete(k);
          if (windows.size >= maxKeys) windows.delete(windows.keys().next().value as string);
        }
        w = { start: now, count: 0 };
        windows.set(key, w);
      }
      w.count += 1;
      const retryAfterSec = Math.max(1, Math.ceil((w.start + opts.windowMs - now) / 1000));
      return { ok: w.count <= opts.limit, remaining: Math.max(0, opts.limit - w.count), retryAfterSec };
    },
    reset() {
      windows.clear();
    },
  };
}

/**
 * Client IP for rate limiting. Render serves every request through Cloudflare, which sets
 * cf-connecting-ip itself. The first x-forwarded-for entry is whatever the client sent, so it must
 * not be used: rotating it would bypass the limit. Without Cloudflare, take the last entry, which
 * the nearest proxy appended.
 */
export function clientIp(req: Request): string {
  return (
    req.headers.get("cf-connecting-ip")?.trim() ||
    req.headers.get("x-forwarded-for")?.split(",").at(-1)?.trim() ||
    req.headers.get("x-real-ip")?.trim() ||
    "unknown"
  );
}
