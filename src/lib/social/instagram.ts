import { http, isHttps, PublishError, sleepDefault, type AdapterContext, type PublishablePost, type SocialPublisherAdapter } from "./types";

// Instagram Graph API via Business Login for Instagram (spec §8): container -> poll FINISHED ->
// media_publish, created just in time (containers expire after 24 h).
// Rules: JPEG only for feed/carousel, 2-10 carousel children, `is_ai_generated` on the carousel
// PARENT only (setting it on children errors), never 3:4 via the API (error 36003).

const base = (ctx?: AdapterContext) =>
  `https://graph.instagram.com/${(ctx?.env ?? process.env).IG_GRAPH_VERSION ?? "v26.0"}`;

async function createContainer(ctx: AdapterContext | undefined, igId: string, token: string, params: Record<string, string>) {
  const body = new URLSearchParams({ ...params, access_token: token });
  const { body: res } = await http(ctx, `${base(ctx)}/${igId}/media`, { method: "POST", body }, "IG create container");
  const id = (res as { id?: string })?.id;
  if (!id) throw new PublishError("IG create container: no id returned.");
  return id;
}

async function waitFinished(ctx: AdapterContext | undefined, containerId: string, token: string) {
  const sleep = ctx?.sleep ?? sleepDefault;
  for (let i = 0; i < 60; i++) {
    const { body } = await http(
      ctx,
      `${base(ctx)}/${containerId}?fields=status_code&access_token=${encodeURIComponent(token)}`,
      { method: "GET" },
      "IG container status",
    );
    const status = (body as { status_code?: string })?.status_code;
    if (status === "FINISHED") return;
    if (status === "ERROR" || status === "EXPIRED") throw new PublishError(`IG container ${status}.`);
    await sleep(5_000);
  }
  throw new PublishError("IG container never finished processing.", { retryable: true });
}

export const instagramAdapter: SocialPublisherAdapter = {
  platform: "INSTAGRAM",

  validate(post) {
    const problems: string[] = [];
    if (post.caption.length > 2200) problems.push("Caption is over 2,200 characters.");
    if ((post.caption.match(/#[\p{L}\p{N}_]+/gu) ?? []).length > 30) problems.push("More than 30 hashtags.");
    if (!post.mediaUrls.every(isHttps)) problems.push("Media must be public https URLs.");
    if (post.settings.aspectRatio === "3:4") problems.push("The API rejects 3:4 (error 36003); use 4:5 or the mobile export kit.");
    if (post.postType === "carousel") {
      if (post.mediaUrls.length < 2 || post.mediaUrls.length > 10) problems.push("API carousels take 2-10 slides.");
    } else if (post.mediaUrls.length !== 1) problems.push("Exactly one media file is required.");
    if (post.postType !== "reel" && !post.mediaUrls.every((u) => /\.jpe?g(\?|$)/i.test(u))) problems.push("Feed and carousel images must be JPEG.");
    if (!["image", "carousel", "reel"].includes(post.postType)) problems.push(`Instagram can't publish a ${post.postType}.`);
    return problems;
  },

  async publish(post, account, ctx) {
    const problems = this.validate(post);
    if (problems.length) throw new PublishError(problems.join(" "));
    const ig = account.platformAccountId;
    const token = account.accessToken;
    const ai = post.settings.isAiGenerated !== false;
    let containerId: string;

    if (post.postType === "carousel") {
      const children: string[] = [];
      for (const url of post.mediaUrls) {
        children.push(await createContainer(ctx, ig, token, { image_url: url, is_carousel_item: "true" }));
      }
      for (const c of children) await waitFinished(ctx, c, token);
      containerId = await createContainer(ctx, ig, token, {
        media_type: "CAROUSEL",
        children: children.join(","),
        caption: post.caption,
        ...(ai ? { is_ai_generated: "true" } : {}),
      });
    } else if (post.postType === "reel") {
      containerId = await createContainer(ctx, ig, token, {
        media_type: "REELS",
        video_url: post.mediaUrls[0],
        caption: post.caption,
        ...(ai ? { is_ai_generated: "true" } : {}),
      });
    } else {
      containerId = await createContainer(ctx, ig, token, {
        image_url: post.mediaUrls[0],
        caption: post.caption,
        ...(ai ? { is_ai_generated: "true" } : {}),
      });
    }
    await waitFinished(ctx, containerId, token);

    const { body } = await http(
      ctx,
      `${base(ctx)}/${ig}/media_publish`,
      { method: "POST", body: new URLSearchParams({ creation_id: containerId, access_token: token }) },
      "IG publish",
    );
    const mediaId = (body as { id?: string })?.id;
    if (!mediaId) throw new PublishError("IG publish: no media id.");
    let permalink: string | null = null;
    try {
      const { body: p } = await http(ctx, `${base(ctx)}/${mediaId}?fields=permalink&access_token=${encodeURIComponent(token)}`, { method: "GET" }, "IG permalink");
      permalink = (p as { permalink?: string })?.permalink ?? null;
    } catch {
      /* the post is live either way */
    }
    return { platformPostId: mediaId, permalink };
  },

  async refresh(refreshToken, ctx) {
    // Long-lived IG tokens refresh themselves (the "refresh token" is the current token).
    const { body } = await http(
      ctx,
      `https://graph.instagram.com/refresh_access_token?grant_type=ig_refresh_token&access_token=${encodeURIComponent(refreshToken)}`,
      { method: "GET" },
      "IG refresh",
    );
    const b = body as { access_token?: string; expires_in?: number };
    if (!b?.access_token) throw new PublishError("IG refresh: no token.", { reauth: true });
    return { accessToken: b.access_token, refreshToken: b.access_token, expiresAt: b.expires_in ? new Date(Date.now() + b.expires_in * 1000) : null };
  },
};

export type { PublishablePost };
