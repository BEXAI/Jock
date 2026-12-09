// Unified publisher interface (spec §8). Native adapters call each platform's API directly;
// tokens arrive already decrypted, only inside worker memory, and never leave this layer.

export type SocialPlatform = "INSTAGRAM" | "TIKTOK" | "YOUTUBE" | "LINKEDIN" | "X";
export type PostType = "image" | "carousel" | "reel" | "short" | "video" | "document";

export interface PublishablePost {
  id: string;
  platform: SocialPlatform;
  postType: PostType;
  caption: string;
  /** Public https URLs (R2 / media.jockai.ai). */
  mediaUrls: string[];
  settings: Record<string, unknown>;
}

export interface PublishAccount {
  platformAccountId: string;
  accessToken: string;
  metadata?: Record<string, unknown> | null;
}

export interface PublishResult {
  platformPostId: string;
  permalink: string | null;
}

export interface RefreshedTokens {
  accessToken: string;
  refreshToken: string | null;
  expiresAt: Date | null;
}

export interface AdapterContext {
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  env?: NodeJS.ProcessEnv;
}

export interface SocialPublisherAdapter {
  platform: SocialPlatform;
  /** Returns human-readable problems; empty means publishable. */
  validate(post: PublishablePost): string[];
  publish(post: PublishablePost, account: PublishAccount, ctx?: AdapterContext): Promise<PublishResult>;
  refresh?(refreshToken: string, ctx?: AdapterContext): Promise<RefreshedTokens>;
}

/** Errors a publish can end with; `reauth` means the account must reconnect (NEEDS_REAUTH). */
export class PublishError extends Error {
  readonly retryable: boolean;
  readonly reauth: boolean;
  constructor(message: string, opts: { retryable?: boolean; reauth?: boolean } = {}) {
    super(message);
    this.name = "PublishError";
    this.retryable = opts.retryable ?? false;
    this.reauth = opts.reauth ?? false;
  }
}

export async function http(
  ctx: AdapterContext | undefined,
  url: string,
  init: RequestInit,
  label: string,
): Promise<{ body: unknown; headers: Headers; status: number }> {
  let res: Response;
  try {
    res = await (ctx?.fetchImpl ?? fetch)(url, init);
  } catch (err) {
    throw new PublishError(`${label}: network error (${(err as Error).message})`, { retryable: true });
  }
  const text = await res.text();
  let body: unknown = text;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    /* keep text */
  }
  if (!res.ok && res.status !== 308) {
    const detail = typeof body === "object" && body ? JSON.stringify(body).slice(0, 300) : String(body).slice(0, 300);
    throw new PublishError(`${label}: HTTP ${res.status} ${detail}`, {
      retryable: res.status === 429 || res.status >= 500,
      reauth: res.status === 401,
    });
  }
  return { body, headers: res.headers, status: res.status };
}

export const sleepDefault = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function isHttps(url: string): boolean {
  try {
    return new URL(url).protocol === "https:";
  } catch {
    return false;
  }
}
