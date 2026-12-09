import { instagramAdapter } from "./instagram";
import { linkedinAdapter, xAdapter, youtubeAdapter } from "./others";
import { tiktokAdapter } from "./tiktok";
import type { SocialPlatform, SocialPublisherAdapter } from "./types";

export * from "./types";

export const ADAPTERS: Record<SocialPlatform, SocialPublisherAdapter> = {
  INSTAGRAM: instagramAdapter,
  TIKTOK: tiktokAdapter,
  YOUTUBE: youtubeAdapter,
  LINKEDIN: linkedinAdapter,
  X: xAdapter,
};

export function adapterFor(platform: string): SocialPublisherAdapter {
  const a = ADAPTERS[platform as SocialPlatform];
  if (!a) throw new Error(`No publisher for ${platform}.`);
  return a;
}

/** How far ahead of expiry the refresher renews each platform's tokens (spec §8). */
export const REFRESH_WINDOW_MS: Record<SocialPlatform, number> = {
  TIKTOK: 45 * 60_000,
  X: 45 * 60_000,
  YOUTUBE: 45 * 60_000,
  INSTAGRAM: 7 * 24 * 3600_000,
  LINKEDIN: 7 * 24 * 3600_000,
};
