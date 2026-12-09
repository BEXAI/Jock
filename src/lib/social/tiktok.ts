import { http, isHttps, PublishError, sleepDefault, type SocialPublisherAdapter } from "./types";

// TikTok Content Posting API v2 (spec §8). PULL_FROM_URL from the verified media.jockai.ai domain.
// Photo carousels: up to 35 JPEG/WebP (PNG fails file_format_check_failed). Every post must carry
// the creator's explicit choices from the export dialog: privacy level (never defaulted),
// interaction toggles (off unless chosen), commercial disclosure, and is_aigc for synthetic media.

const API = "https://open.tiktokapis.com/v2";
const VERIFIED_PREFIX = "https://media.jockai.ai/";

interface TikTokSettings {
  privacyLevel?: string;
  disableComment?: boolean;
  disableDuet?: boolean;
  disableStitch?: boolean;
  brandContentToggle?: boolean;
  brandOrganicToggle?: boolean;
  isAigc?: boolean;
  consentConfirmed?: boolean;
  title?: string;
}

export const tiktokAdapter: SocialPublisherAdapter = {
  platform: "TIKTOK",

  validate(post) {
    const s = post.settings as TikTokSettings;
    const p: string[] = [];
    if (!s.privacyLevel) p.push("Pick a privacy level in the TikTok dialog (it can't be defaulted).");
    if (s.consentConfirmed !== true) p.push("The creator must confirm TikTok's posting consent.");
    if (!post.mediaUrls.every((u) => isHttps(u) && u.startsWith(VERIFIED_PREFIX))) p.push(`TikTok pulls media only from ${VERIFIED_PREFIX}.`);
    if (post.postType === "carousel") {
      if (post.mediaUrls.length < 1 || post.mediaUrls.length > 35) p.push("Photo carousels take 1-35 images.");
      if (!post.mediaUrls.every((u) => /\.(jpe?g|webp)(\?|$)/i.test(u))) p.push("TikTok photos must be JPEG or WebP.");
    } else if (post.postType === "video" || post.postType === "reel") {
      if (post.mediaUrls.length !== 1) p.push("Exactly one video is required.");
    } else p.push(`TikTok can't publish a ${post.postType}.`);
    if (post.caption.length > 2200) p.push("Caption is over 2,200 characters.");
    return p;
  },

  async publish(post, account, ctx) {
    const problems = this.validate(post);
    if (problems.length) throw new PublishError(problems.join(" "));
    const s = post.settings as TikTokSettings;
    const headers = { Authorization: `Bearer ${account.accessToken}`, "Content-Type": "application/json; charset=UTF-8" };
    const postInfo = {
      title: (s.title ?? post.caption).slice(0, 2200),
      privacy_level: s.privacyLevel,
      disable_comment: s.disableComment ?? true,
      disable_duet: s.disableDuet ?? true,
      disable_stitch: s.disableStitch ?? true,
      brand_content_toggle: s.brandContentToggle ?? false,
      brand_organic_toggle: s.brandOrganicToggle ?? false,
      is_aigc: s.isAigc ?? true,
    };

    const isPhoto = post.postType === "carousel";
    const { body } = await http(
      ctx,
      isPhoto ? `${API}/post/publish/content/init/` : `${API}/post/publish/video/init/`,
      {
        method: "POST",
        headers,
        body: JSON.stringify(
          isPhoto
            ? {
                post_info: { ...postInfo, description: post.caption.slice(0, 4000) },
                source_info: { source: "PULL_FROM_URL", photo_images: post.mediaUrls, photo_cover_index: 0 },
                post_mode: "DIRECT_POST",
                media_type: "PHOTO",
              }
            : { post_info: postInfo, source_info: { source: "PULL_FROM_URL", video_url: post.mediaUrls[0] } },
        ),
      },
      "TikTok init",
    );
    const publishId = (body as { data?: { publish_id?: string } })?.data?.publish_id;
    if (!publishId) throw new PublishError("TikTok init: no publish_id.");

    // Status polling: at least 10 s apart (6 init/status calls per minute per token).
    const sleep = ctx?.sleep ?? sleepDefault;
    for (let i = 0; i < 60; i++) {
      await sleep(10_000);
      const { body: st } = await http(ctx, `${API}/post/publish/status/fetch/`, { method: "POST", headers, body: JSON.stringify({ publish_id: publishId }) }, "TikTok status");
      const d = (st as { data?: { status?: string; fail_reason?: string; publicaly_available_post_id?: Array<string | number> } })?.data;
      if (d?.status === "PUBLISH_COMPLETE") {
        const postId = String(d.publicaly_available_post_id?.[0] ?? publishId);
        return { platformPostId: postId, permalink: null };
      }
      if (d?.status === "FAILED") throw new PublishError(`TikTok publish failed: ${d.fail_reason ?? "unknown"}`);
    }
    throw new PublishError("TikTok publish is still processing.", { retryable: true });
  },

  async refresh(refreshToken, ctx) {
    const env = ctx?.env ?? process.env;
    if (!env.TIKTOK_CLIENT_KEY || !env.TIKTOK_CLIENT_SECRET) throw new PublishError("TikTok app keys are not configured.");
    const { body } = await http(
      ctx,
      `${API}/oauth/token/`,
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ client_key: env.TIKTOK_CLIENT_KEY, client_secret: env.TIKTOK_CLIENT_SECRET, grant_type: "refresh_token", refresh_token: refreshToken }),
      },
      "TikTok refresh",
    );
    const b = body as { access_token?: string; refresh_token?: string; expires_in?: number };
    if (!b?.access_token) throw new PublishError("TikTok refresh: no token.", { reauth: true });
    // TikTok rotates the refresh token: callers must store the new one atomically.
    return { accessToken: b.access_token, refreshToken: b.refresh_token ?? refreshToken, expiresAt: b.expires_in ? new Date(Date.now() + b.expires_in * 1000) : null };
  },
};
