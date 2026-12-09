import { http, isHttps, PublishError, type AdapterContext, type SocialPublisherAdapter } from "./types";

// YouTube Shorts, LinkedIn and X publishers (spec §8).

async function download(ctx: AdapterContext | undefined, url: string): Promise<{ bytes: Uint8Array; type: string }> {
  const res = await (ctx?.fetchImpl ?? fetch)(url);
  if (!res.ok) throw new PublishError(`Media download failed: HTTP ${res.status}`, { retryable: true });
  return { bytes: new Uint8Array(await res.arrayBuffer()), type: res.headers.get("content-type") ?? "application/octet-stream" };
}

const toBody = (b: Uint8Array) => new Blob([new Uint8Array(b)]);

// ---------------------------------------------------------------------------------------------
// YouTube Data API v3: resumable upload. A 9:16 or 1:1 video up to 180 s is classified a Short.
// ---------------------------------------------------------------------------------------------
export const YT_CHUNK = 256 * 1024 * 32; // 8 MiB, a multiple of 256 KiB as YouTube requires

export const youtubeAdapter: SocialPublisherAdapter = {
  platform: "YOUTUBE",
  validate(post) {
    const p: string[] = [];
    if (!["short", "video"].includes(post.postType)) p.push(`YouTube can't publish a ${post.postType}.`);
    if (post.mediaUrls.length !== 1 || !isHttps(post.mediaUrls[0])) p.push("Exactly one https video is required.");
    const dur = Number(post.settings.durationSec ?? 0);
    if (post.postType === "short" && dur > 180) p.push("Shorts must be 3 minutes or less.");
    const title = String(post.settings.title ?? post.caption.split("\n")[0] ?? "");
    if (!title.trim()) p.push("A title is required.");
    if (title.length > 100) p.push("Title is over 100 characters.");
    return p;
  },
  async publish(post, account, ctx) {
    const problems = this.validate(post);
    if (problems.length) throw new PublishError(problems.join(" "));
    const video = await download(ctx, post.mediaUrls[0]);
    const title = String(post.settings.title ?? post.caption.split("\n")[0]).slice(0, 100);
    const init = await http(
      ctx,
      "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${account.accessToken}`,
          "Content-Type": "application/json; charset=UTF-8",
          "X-Upload-Content-Length": String(video.bytes.length),
          "X-Upload-Content-Type": "video/mp4",
        },
        body: JSON.stringify({
          snippet: { title, description: post.caption.slice(0, 5000), categoryId: String(post.settings.categoryId ?? "22") },
          status: { privacyStatus: String(post.settings.privacy ?? "public"), selfDeclaredMadeForKids: false, containsSyntheticMedia: post.settings.isAiGenerated !== false },
        }),
      },
      "YouTube init",
    );
    const session = init.headers.get("location");
    if (!session) throw new PublishError("YouTube init: no upload session.");

    let offset = 0;
    let result: unknown = null;
    while (offset < video.bytes.length) {
      const end = Math.min(offset + YT_CHUNK, video.bytes.length);
      const r = await http(
        ctx,
        session,
        {
          method: "PUT",
          headers: { "Content-Length": String(end - offset), "Content-Range": `bytes ${offset}-${end - 1}/${video.bytes.length}` },
          body: toBody(video.bytes.subarray(offset, end)),
        },
        "YouTube upload",
      );
      if (r.status === 308) {
        const range = r.headers.get("range");
        offset = range ? Number(range.split("-")[1]) + 1 : end;
      } else {
        result = r.body;
        offset = end;
      }
    }
    const id = (result as { id?: string })?.id;
    if (!id) throw new PublishError("YouTube upload finished without a video id.");
    return { platformPostId: id, permalink: `https://www.youtube.com/shorts/${id}` };
  },
  async refresh(refreshToken, ctx) {
    const env = ctx?.env ?? process.env;
    if (!env.YOUTUBE_CLIENT_ID || !env.YOUTUBE_CLIENT_SECRET) throw new PublishError("YouTube app keys are not configured.");
    const { body } = await http(
      ctx,
      "https://oauth2.googleapis.com/token",
      { method: "POST", body: new URLSearchParams({ client_id: env.YOUTUBE_CLIENT_ID, client_secret: env.YOUTUBE_CLIENT_SECRET, grant_type: "refresh_token", refresh_token: refreshToken }) },
      "YouTube refresh",
    );
    const b = body as { access_token?: string; expires_in?: number };
    if (!b?.access_token) throw new PublishError("YouTube refresh: no token.", { reauth: true });
    return { accessToken: b.access_token, refreshToken, expiresAt: b.expires_in ? new Date(Date.now() + b.expires_in * 1000) : null };
  },
};

// ---------------------------------------------------------------------------------------------
// LinkedIn Posts API (/rest/posts). No programmatic refresh for standard apps.
// ---------------------------------------------------------------------------------------------

/** Escapes LinkedIn "little text" reserved characters in commentary. */
export function escapeLinkedInText(text: string): string {
  return text.replace(/[|{}@[\]()<>#\\*_~]/g, (c) => `\\${c}`);
}

export const linkedinAdapter: SocialPublisherAdapter = {
  platform: "LINKEDIN",
  validate(post) {
    const p: string[] = [];
    if (!["image", "carousel", "document", "video"].includes(post.postType)) p.push(`LinkedIn can't publish a ${post.postType}.`);
    if (post.caption.length > 3000) p.push("Commentary is over 3,000 characters.");
    if (post.postType === "image" && post.mediaUrls.length !== 1) p.push("Exactly one image is required.");
    if (post.postType === "carousel" && (post.mediaUrls.length < 2 || post.mediaUrls.length > 20)) p.push("Multi-image posts take 2-20 images.");
    if (!post.mediaUrls.every(isHttps)) p.push("Media must be https URLs.");
    return p;
  },
  async publish(post, account, ctx) {
    const problems = this.validate(post);
    if (problems.length) throw new PublishError(problems.join(" "));
    const env = ctx?.env ?? process.env;
    const owner = account.platformAccountId.startsWith("urn:") ? account.platformAccountId : `urn:li:person:${account.platformAccountId}`;
    const headers = {
      Authorization: `Bearer ${account.accessToken}`,
      "Linkedin-Version": env.LINKEDIN_API_VERSION ?? "202601",
      "X-Restli-Protocol-Version": "2.0.0",
      "Content-Type": "application/json",
    };
    const kind = post.postType === "document" ? "documents" : post.postType === "video" ? "videos" : "images";

    const ids: string[] = [];
    for (const url of post.mediaUrls) {
      const media = await download(ctx, url);
      const { body } = await http(
        ctx,
        `https://api.linkedin.com/rest/${kind}?action=initializeUpload`,
        { method: "POST", headers, body: JSON.stringify({ initializeUploadRequest: kind === "videos" ? { owner, fileSizeBytes: media.bytes.length } : { owner } }) },
        "LinkedIn init upload",
      );
      const v = (body as { value?: { uploadUrl?: string; image?: string; document?: string; video?: string; uploadInstructions?: Array<{ uploadUrl: string }> } })?.value;
      const uploadUrl = v?.uploadUrl ?? v?.uploadInstructions?.[0]?.uploadUrl;
      const urn = v?.image ?? v?.document ?? v?.video;
      if (!uploadUrl || !urn) throw new PublishError("LinkedIn init upload: missing upload URL.");
      await http(ctx, uploadUrl, { method: "PUT", headers: { Authorization: headers.Authorization }, body: toBody(media.bytes) }, "LinkedIn upload");
      ids.push(urn);
    }

    const content =
      ids.length === 0
        ? undefined
        : ids.length === 1
          ? { media: { id: ids[0], ...(post.postType === "document" ? { title: String(post.settings.title ?? "Carousel") } : {}) } }
          : { multiImage: { images: ids.map((id) => ({ id })) } };
    const res = await http(
      ctx,
      "https://api.linkedin.com/rest/posts",
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          author: owner,
          commentary: escapeLinkedInText(post.caption),
          visibility: "PUBLIC",
          distribution: { feedDistribution: "MAIN_FEED", targetEntities: [], thirdPartyDistributionChannels: [] },
          ...(content ? { content } : {}),
          lifecycleState: "PUBLISHED",
          isReshareDisabledByAuthor: false,
        }),
      },
      "LinkedIn post",
    );
    const id = res.headers.get("x-restli-id");
    if (!id) throw new PublishError("LinkedIn post: no id returned.");
    return { platformPostId: id, permalink: `https://www.linkedin.com/feed/update/${id}/` };
  },
};

// ---------------------------------------------------------------------------------------------
// X API v2: single-shot media upload for images (<= 5 MB), then POST /2/tweets.
// ---------------------------------------------------------------------------------------------
export const xAdapter: SocialPublisherAdapter = {
  platform: "X",
  validate(post) {
    const p: string[] = [];
    if (!["image", "carousel"].includes(post.postType)) p.push("X publishing supports image posts (up to 4 images).");
    if (post.mediaUrls.length > 4) p.push("X allows up to 4 images per post.");
    if ([...post.caption].length > Number(post.settings.maxChars ?? 280)) p.push("Post is over the character limit.");
    if (!post.mediaUrls.every(isHttps)) p.push("Media must be https URLs.");
    return p;
  },
  async publish(post, account, ctx) {
    const problems = this.validate(post);
    if (problems.length) throw new PublishError(problems.join(" "));
    const auth = { Authorization: `Bearer ${account.accessToken}` };
    const mediaIds: string[] = [];
    for (const url of post.mediaUrls) {
      const media = await download(ctx, url);
      if (media.bytes.length > 5 * 1024 * 1024) throw new PublishError("X images must be 5 MB or less.");
      const form = new FormData();
      form.set("media", new Blob([new Uint8Array(media.bytes)], { type: media.type }), "image");
      form.set("media_category", "tweet_image");
      const { body } = await http(ctx, "https://api.x.com/2/media/upload", { method: "POST", headers: auth, body: form }, "X media upload");
      const id = (body as { data?: { id?: string } })?.data?.id;
      if (!id) throw new PublishError("X media upload: no media id.");
      mediaIds.push(id);
    }
    const { body } = await http(
      ctx,
      "https://api.x.com/2/tweets",
      { method: "POST", headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify({ text: post.caption, ...(mediaIds.length ? { media: { media_ids: mediaIds } } : {}) }) },
      "X post",
    );
    const id = (body as { data?: { id?: string } })?.data?.id;
    if (!id) throw new PublishError("X post: no id returned.");
    return { platformPostId: id, permalink: `https://x.com/i/web/status/${id}` };
  },
  async refresh(refreshToken, ctx) {
    const env = ctx?.env ?? process.env;
    if (!env.X_CLIENT_ID || !env.X_CLIENT_SECRET) throw new PublishError("X app keys are not configured.");
    const { body } = await http(
      ctx,
      "https://api.x.com/2/oauth2/token",
      {
        method: "POST",
        headers: { Authorization: `Basic ${Buffer.from(`${env.X_CLIENT_ID}:${env.X_CLIENT_SECRET}`).toString("base64")}`, "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: refreshToken }),
      },
      "X refresh",
    );
    const b = body as { access_token?: string; refresh_token?: string; expires_in?: number };
    if (!b?.access_token) throw new PublishError("X refresh: no token.", { reauth: true });
    return { accessToken: b.access_token, refreshToken: b.refresh_token ?? refreshToken, expiresAt: b.expires_in ? new Date(Date.now() + b.expires_in * 1000) : null };
  },
};
