// Security headers for every response, and the per-request nonce CSP for pages (spec §9.1).
// Pure functions so they can be unit-tested; src/proxy.ts applies them.
// proxy.ts is a header layer, never the auth boundary: authorization lives in src/lib/dal.

/** 128-bit random nonce, base64. Uses Web Crypto so it runs in the proxy runtime. */
export function createNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

export interface CspOptions {
  nonce: string;
  isDev?: boolean;
  /** Public media CDN (R2), allowed for images and video. */
  mediaCdnUrl?: string;
}

const PROVIDER_MEDIA_HOSTS = [
  // fal.ai result files (HappyWan clips) until they are mirrored to R2.
  "https://*.fal.media",
];

const CONNECT_HOSTS = [
  // Trigger.dev Realtime streams (Phase 4).
  "https://api.trigger.dev",
];

const FRAME_HOSTS = [
  // Stripe Checkout / Elements (Phase 6).
  "https://js.stripe.com",
  "https://checkout.stripe.com",
];

function origin(url: string | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    return u.protocol === "https:" ? u.origin : null;
  } catch {
    return null;
  }
}

/**
 * Strict script policy: only scripts carrying this request's nonce (and what they load,
 * via 'strict-dynamic') run. No 'unsafe-inline' in script-src.
 * style-src keeps 'unsafe-inline' because React `style` attributes can't carry a nonce.
 */
export function buildContentSecurityPolicy({ nonce, isDev = false, mediaCdnUrl }: CspOptions): string {
  const cdn = origin(mediaCdnUrl);
  const media = ["'self'", "blob:", "data:", ...(cdn ? [cdn] : []), ...PROVIDER_MEDIA_HOSTS];
  const directives: Record<string, string[]> = {
    "default-src": ["'self'"],
    "script-src": ["'self'", `'nonce-${nonce}'`, "'strict-dynamic'", ...(isDev ? ["'unsafe-eval'"] : [])],
    "style-src": ["'self'", "'unsafe-inline'"],
    "img-src": media,
    "media-src": media,
    "font-src": ["'self'", "data:"],
    // data:/CDN/provider hosts: the Studio export kit fetch()es slide images to zip them.
    "connect-src": ["'self'", "data:", ...(cdn ? [cdn] : []), ...PROVIDER_MEDIA_HOSTS, ...CONNECT_HOSTS, ...(isDev ? ["ws:"] : [])],
    "frame-src": FRAME_HOSTS,
    "worker-src": ["'self'", "blob:"],
    "object-src": ["'none'"],
    "base-uri": ["'self'"],
    "form-action": ["'self'"],
    "frame-ancestors": ["'none'"],
  };
  const parts = Object.entries(directives).map(([k, v]) => `${k} ${v.join(" ")}`);
  if (!isDev) parts.push("upgrade-insecure-requests");
  return parts.join("; ");
}

/** Headers for every response (pages and API). */
export function baseSecurityHeaders(isProd: boolean): Record<string, string> {
  return {
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "X-Frame-Options": "DENY",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(self)",
    "Cross-Origin-Opener-Policy": "same-origin",
    ...(isProd ? { "Strict-Transport-Security": "max-age=63072000; includeSubDomains" } : {}),
  };
}
