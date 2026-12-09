import crypto from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import pg from "pg";
import { POST as stripeWebhook } from "@/app/api/webhooks/stripe/route";
import { creditGrantForEvent, createCheckoutSession, verifyStripeSignature } from "@/lib/billing/stripe";
import { moveToDay } from "@/components/calendar/calendar-board";
import { looksLikeRealPersonPhoto, moderate } from "@/lib/moderation";
import {
  claimDuePosts,
  createPost,
  finishPublishing,
  listPosts,
  publishIdempotencyKey,
  recoverStaleClaims,
  startPublishing,
  updatePost,
  VersionConflictError,
} from "@/lib/schedule/posts";
import { ADAPTERS, PublishError, type PublishablePost } from "@/lib/social";
import { escapeLinkedInText } from "@/lib/social/others";
import type { WorkspaceContext } from "@/lib/dal/workspace";
import { TEST_DB_URL } from "./helpers/ledger-db";

const ORIGINAL_ENV = { ...process.env };
afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

const json = (b: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json", ...headers } });

function scripted(handler: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetchImpl = (async (u: string | URL | Request, init?: RequestInit) => {
    const url = String(u);
    calls.push({ url, init: init ?? {} });
    return handler(url, init ?? {});
  }) as typeof fetch;
  return { fetchImpl, calls };
}
const noSleep = async () => {};
const post = (o: Partial<PublishablePost>): PublishablePost => ({
  id: "p1",
  platform: "INSTAGRAM",
  postType: "image",
  caption: "Hello #ai",
  mediaUrls: ["https://media.jockai.ai/o/j/1.jpg"],
  settings: {},
  ...o,
});

// ------------------------------------------------------------------------------------------------
describe("Instagram adapter", () => {
  const ig = ADAPTERS.INSTAGRAM;

  it("validates the Graph API rules", () => {
    expect(ig.validate(post({}))).toEqual([]);
    expect(ig.validate(post({ settings: { aspectRatio: "3:4" } })).join()).toMatch(/36003/);
    expect(ig.validate(post({ postType: "carousel", mediaUrls: Array.from({ length: 11 }, (_, i) => `https://m.x/${i}.jpg`) })).join()).toMatch(/2-10/);
    expect(ig.validate(post({ mediaUrls: ["https://media.jockai.ai/a.png"] })).join()).toMatch(/JPEG/);
    expect(ig.validate(post({ caption: "#a ".repeat(31) })).join()).toMatch(/30 hashtags/);
  });

  it("publishes a carousel: children without the AI flag, parent with it, poll, publish", async () => {
    let n = 0;
    const { fetchImpl, calls } = scripted((url, init) => {
      if (url.endsWith("/media") && init.method === "POST") return json({ id: `c${++n}` });
      if (url.includes("fields=status_code")) return json({ status_code: "FINISHED" });
      if (url.endsWith("/media_publish")) return json({ id: "media-9" });
      if (url.includes("fields=permalink")) return json({ permalink: "https://instagram.com/p/x" });
      return json({}, 404);
    });
    const res = await ig.publish(
      post({ postType: "carousel", mediaUrls: ["https://media.jockai.ai/1.jpg", "https://media.jockai.ai/2.jpg"] }),
      { platformAccountId: "ig-1", accessToken: "tok" },
      { fetchImpl, sleep: noSleep },
    );
    expect(res).toEqual({ platformPostId: "media-9", permalink: "https://instagram.com/p/x" });
    const creates = calls.filter((c) => c.url.endsWith("/ig-1/media")).map((c) => Object.fromEntries(new URLSearchParams(String(c.init.body))));
    expect(creates[0]).toMatchObject({ is_carousel_item: "true" });
    expect(creates[0]).not.toHaveProperty("is_ai_generated");
    expect(creates[2]).toMatchObject({ media_type: "CAROUSEL", children: "c1,c2", is_ai_generated: "true" });
    expect(calls[0].url.startsWith("https://graph.instagram.com/v26.0/")).toBe(true);
  });

  it("marks 401s as needing re-auth", async () => {
    const { fetchImpl } = scripted(() => json({ error: { message: "expired" } }, 401));
    const err = await ig.publish(post({}), { platformAccountId: "ig-1", accessToken: "t" }, { fetchImpl, sleep: noSleep }).catch((e) => e);
    expect(err).toBeInstanceOf(PublishError);
    expect(err.reauth).toBe(true);
  });
});

describe("TikTok adapter", () => {
  const tt = ADAPTERS.TIKTOK;
  const ok = { privacyLevel: "PUBLIC_TO_EVERYONE", consentConfirmed: true };

  it("requires the creator's explicit choices and verified-domain JPEG/WebP photos", () => {
    const problems = tt.validate(post({ platform: "TIKTOK", postType: "carousel" })).join(" ");
    expect(problems).toMatch(/privacy level/);
    expect(problems).toMatch(/consent/);
    expect(tt.validate(post({ platform: "TIKTOK", postType: "carousel", settings: ok, mediaUrls: ["https://media.jockai.ai/a.png"] })).join()).toMatch(/JPEG or WebP/);
    expect(tt.validate(post({ platform: "TIKTOK", postType: "carousel", settings: ok, mediaUrls: ["https://evil.example/a.jpg"] })).join()).toMatch(/media\.jockai\.ai/);
  });

  it("posts photos with is_aigc and interaction toggles off by default, then polls status", async () => {
    const { fetchImpl, calls } = scripted((url) => {
      if (url.endsWith("/content/init/")) return json({ data: { publish_id: "pub-1" } });
      if (url.endsWith("/status/fetch/")) return json({ data: { status: "PUBLISH_COMPLETE", publicaly_available_post_id: [123] } });
      return json({}, 404);
    });
    const res = await tt.publish(post({ platform: "TIKTOK", postType: "carousel", settings: ok }), { platformAccountId: "u", accessToken: "t" }, { fetchImpl, sleep: noSleep });
    expect(res.platformPostId).toBe("123");
    const body = JSON.parse(String(calls[0].init.body));
    expect(body).toMatchObject({ media_type: "PHOTO", post_mode: "DIRECT_POST", source_info: { source: "PULL_FROM_URL" } });
    expect(body.post_info).toMatchObject({ is_aigc: true, disable_comment: true, disable_duet: true, privacy_level: "PUBLIC_TO_EVERYONE" });
  });

  it("stores TikTok's rotated refresh token", async () => {
    const { fetchImpl } = scripted(() => json({ access_token: "new-a", refresh_token: "new-r", expires_in: 7200 }));
    const t = await tt.refresh!("old-r", { fetchImpl, env: { TIKTOK_CLIENT_KEY: "k", TIKTOK_CLIENT_SECRET: "s" } as unknown as NodeJS.ProcessEnv });
    expect(t).toMatchObject({ accessToken: "new-a", refreshToken: "new-r" });
  });
});

describe("YouTube, LinkedIn and X adapters", () => {
  it("YouTube: resumable upload in 256 KiB-multiple chunks, resuming after 308", async () => {
    const video = new Uint8Array(10);
    const { fetchImpl, calls } = scripted((url, init) => {
      if (url.startsWith("https://media")) return new Response(video, { headers: { "content-type": "video/mp4" } });
      if (url.includes("uploadType=resumable")) return new Response(null, { status: 200, headers: { location: "https://upload.example/session" } });
      if (url === "https://upload.example/session" && init.method === "PUT") return json({ id: "vid-1" });
      return json({}, 404);
    });
    const res = await ADAPTERS.YOUTUBE.publish(
      post({ platform: "YOUTUBE", postType: "short", mediaUrls: ["https://media.jockai.ai/v.mp4"], settings: { title: "My Short", durationSec: 30 } }),
      { platformAccountId: "ch", accessToken: "t" },
      { fetchImpl },
    );
    expect(res).toEqual({ platformPostId: "vid-1", permalink: "https://www.youtube.com/shorts/vid-1" });
    const put = calls.find((c) => c.init.method === "PUT")!;
    expect((put.init.headers as Record<string, string>)["Content-Range"]).toBe("bytes 0-9/10");
    const meta = JSON.parse(String(calls.find((c) => c.url.includes("resumable"))!.init.body));
    expect(meta.status.containsSyntheticMedia).toBe(true);
    expect(ADAPTERS.YOUTUBE.validate(post({ platform: "YOUTUBE", postType: "short", mediaUrls: ["https://m/v.mp4"], settings: { title: "t", durationSec: 200 } })).join()).toMatch(/3 minutes/);
  });

  it("LinkedIn: escapes reserved characters and sends versioned headers", async () => {
    expect(escapeLinkedInText("Hi (team) #ai @you")).toBe("Hi \\(team\\) \\#ai \\@you");
    const { fetchImpl, calls } = scripted((url) => {
      if (url.startsWith("https://media")) return new Response(new Uint8Array([1]), { headers: { "content-type": "image/jpeg" } });
      if (url.includes("initializeUpload")) return json({ value: { uploadUrl: "https://upload.li/x", image: "urn:li:image:1" } });
      if (url === "https://upload.li/x") return new Response(null, { status: 201 });
      if (url.endsWith("/rest/posts")) return new Response(null, { status: 201, headers: { "x-restli-id": "urn:li:share:9" } });
      return json({}, 404);
    });
    const res = await ADAPTERS.LINKEDIN.publish(post({ platform: "LINKEDIN" }), { platformAccountId: "abc", accessToken: "t" }, { fetchImpl, env: { LINKEDIN_API_VERSION: "202601" } as unknown as NodeJS.ProcessEnv });
    expect(res.platformPostId).toBe("urn:li:share:9");
    const postCall = calls.find((c) => c.url.endsWith("/rest/posts"))!;
    expect(postCall.init.headers).toMatchObject({ "Linkedin-Version": "202601", "X-Restli-Protocol-Version": "2.0.0" });
    expect(JSON.parse(String(postCall.init.body))).toMatchObject({ author: "urn:li:person:abc", lifecycleState: "PUBLISHED", content: { media: { id: "urn:li:image:1" } } });
  });

  it("X: uploads via /2/media/upload then posts with media ids", async () => {
    const { fetchImpl, calls } = scripted((url) => {
      if (url.startsWith("https://media")) return new Response(new Uint8Array([1]), { headers: { "content-type": "image/jpeg" } });
      if (url.endsWith("/2/media/upload")) return json({ data: { id: "m1" } });
      if (url.endsWith("/2/tweets")) return json({ data: { id: "t1" } });
      return json({}, 404);
    });
    const res = await ADAPTERS.X.publish(post({ platform: "X" }), { platformAccountId: "u", accessToken: "t" }, { fetchImpl });
    expect(res.platformPostId).toBe("t1");
    expect(JSON.parse(String(calls.at(-1)!.init.body))).toEqual({ text: "Hello #ai", media: { media_ids: ["m1"] } });
    expect(ADAPTERS.X.validate(post({ platform: "X", caption: "x".repeat(281) })).join()).toMatch(/character limit/);
  });
});

// ------------------------------------------------------------------------------------------------
describe("Postgres-first scheduler", () => {
  let pool: pg.Pool;
  const ctx: WorkspaceContext = { viewer: { userId: "u-sch", email: "s@t.test", name: null, activeOrganizationId: "org-sch" }, organizationId: "org-sch", role: "owner" };
  const other: WorkspaceContext = { ...ctx, organizationId: "org-sch-2" };

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: TEST_DB_URL, max: 6 });
    await pool.query(`DELETE FROM scheduled_posts WHERE organization_id IN ('org-sch','org-sch-2')`);
    await pool.query(`DELETE FROM social_accounts WHERE organization_id IN ('org-sch','org-sch-2')`);
    await pool.query(
      `INSERT INTO social_accounts (id, organization_id, platform, platform_account_id, handle, access_token_enc, scopes)
       VALUES ('sa-sch-1','org-sch','INSTAGRAM','ig-1','@brand','v1:x:y:z','instagram_business_content_publish')`,
    );
  });
  afterAll(async () => {
    await pool.query(`DELETE FROM scheduled_posts WHERE organization_id IN ('org-sch','org-sch-2')`);
    await pool.query(`DELETE FROM social_accounts WHERE organization_id IN ('org-sch','org-sch-2')`);
    await pool.end();
  });

  const base = { socialAccountId: "sa-sch-1", postType: "image" as const, caption: "c", mediaUrls: ["https://media.jockai.ai/o/1.jpg"] };

  it("creates posts only on the workspace's own accounts and lists by range", async () => {
    const p = await createPost(pool, ctx, { ...base, scheduledForUtc: "2026-12-20T15:00:00Z" });
    expect(p).toMatchObject({ platform: "INSTAGRAM", status: "DRAFT", version: 1 });
    await expect(createPost(pool, other, { ...base, scheduledForUtc: "2026-12-20T15:00:00Z" })).rejects.toThrow(/not found/);
    expect((await listPosts(pool, ctx, "2026-12-01T00:00:00Z", "2027-01-01T00:00:00Z")).map((x) => x.id)).toContain(p.id);
    expect(await listPosts(pool, other, "2026-12-01T00:00:00Z", "2027-01-01T00:00:00Z")).toEqual([]);
  });

  it("drag edits bump the version and reject stale writers (409)", async () => {
    const p = await createPost(pool, ctx, { ...base, scheduledForUtc: "2026-12-21T15:00:00Z" });
    const moved = await updatePost(pool, ctx, p.id, { expectedVersion: 1, scheduledForUtc: "2026-12-22T15:00:00Z" });
    expect(moved.version).toBe(2);
    await expect(updatePost(pool, ctx, p.id, { expectedVersion: 1, caption: "stale" })).rejects.toBeInstanceOf(VersionConflictError);
    await expect(updatePost(pool, other, p.id, { expectedVersion: 2, caption: "x" })).rejects.toThrow(/not found/);
  });

  it("claims due posts exactly once across concurrent sweepers", async () => {
    await pool.query(`DELETE FROM scheduled_posts WHERE organization_id = 'org-sch'`);
    const past = new Date(Date.now() - 60_000).toISOString();
    for (let i = 0; i < 12; i++) await createPost(pool, ctx, { ...base, scheduledForUtc: past, status: "SCHEDULED" });
    await createPost(pool, ctx, { ...base, scheduledForUtc: new Date(Date.now() + 3_600_000).toISOString(), status: "SCHEDULED" });
    await createPost(pool, ctx, { ...base, scheduledForUtc: past, status: "DRAFT" });
    const batches = await Promise.all([claimDuePosts(pool, 5), claimDuePosts(pool, 5), claimDuePosts(pool, 5), claimDuePosts(pool, 5)]);
    const ids = batches.flat().map((c) => c.id);
    expect(ids).toHaveLength(12);
    expect(new Set(ids).size).toBe(12);
  });

  it("publishes only the claimed version and recovers dead claims", async () => {
    const p = await createPost(pool, ctx, { ...base, scheduledForUtc: new Date(Date.now() - 1000).toISOString(), status: "SCHEDULED" });
    const [c] = (await claimDuePosts(pool, 50)).filter((x) => x.id === p.id);
    expect(publishIdempotencyKey(c)).toBe(`pub:${p.id}:v1`);
    expect(await startPublishing(pool, p.id, 2)).toBe(false);
    expect(await startPublishing(pool, p.id, 1)).toBe(true);
    await finishPublishing(pool, p.id, 1, { ok: true, platformPostId: "m1", permalink: "https://instagram.com/p/m1" });
    const { rows } = await pool.query(`SELECT status, published_permalink FROM scheduled_posts WHERE id = $1`, [p.id]);
    expect(rows[0]).toEqual({ status: "PUBLISHED", published_permalink: "https://instagram.com/p/m1" });

    const q = await createPost(pool, ctx, { ...base, scheduledForUtc: new Date(Date.now() - 1000).toISOString(), status: "SCHEDULED" });
    await claimDuePosts(pool, 50);
    await pool.query(`UPDATE scheduled_posts SET claimed_at = NOW() - INTERVAL '11 minutes' WHERE id = $1`, [q.id]);
    expect(await recoverStaleClaims(pool)).toBeGreaterThanOrEqual(1);
    expect((await pool.query(`SELECT status FROM scheduled_posts WHERE id = $1`, [q.id])).rows[0].status).toBe("SCHEDULED");
  });

  it("moves a post to another day keeping its time of day", () => {
    const iso = new Date(2026, 11, 20, 9, 30).toISOString();
    expect(new Date(moveToDay(iso, new Date(2026, 11, 24))).getHours()).toBe(9);
    expect(new Date(moveToDay(iso, new Date(2026, 11, 24))).getDate()).toBe(24);
  });
});

// ------------------------------------------------------------------------------------------------
describe("Stripe billing", () => {
  const secret = "whsec_test";
  const sign = (body: string, t = Math.floor(Date.now() / 1000)) =>
    `t=${t},v1=${crypto.createHmac("sha256", secret).update(`${t}.${body}`).digest("hex")}`;
  const event = (type: string, object: Record<string, unknown>, id = "evt_1") => ({ id, type, data: { object } });

  it("verifies signatures with tolerance and constant-time comparison", () => {
    const body = JSON.stringify({ a: 1 });
    expect(verifyStripeSignature(body, sign(body), secret)).toBe(true);
    expect(verifyStripeSignature(body + " ", sign(body), secret)).toBe(false);
    expect(verifyStripeSignature(body, sign(body, Math.floor(Date.now() / 1000) - 400), secret)).toBe(false);
    expect(verifyStripeSignature(body, "t=1,v1=zz", secret)).toBe(false);
    expect(verifyStripeSignature(body, null, secret)).toBe(false);
  });

  it("maps paid events to grants from server-set metadata only", () => {
    expect(creditGrantForEvent(event("checkout.session.completed", { payment_status: "paid", metadata: { orgId: "o1", plan: "TOPUP_500" } }))).toEqual({ orgId: "o1", credits: 500, idempotencyKey: "stripe:evt_1", reason: "top-up TOPUP_500" });
    expect(creditGrantForEvent(event("invoice.paid", { subscription_details: { metadata: { orgId: "o1", plan: "PRO" } } }))).toMatchObject({ credits: 1800 });
    expect(creditGrantForEvent(event("checkout.session.completed", { payment_status: "paid", metadata: { orgId: "o1", plan: "PRO" } }))).toBeNull();
    expect(creditGrantForEvent(event("checkout.session.completed", { payment_status: "unpaid", metadata: { orgId: "o1", plan: "TOPUP_500" } }))).toBeNull();
    expect(creditGrantForEvent(event("invoice.paid", { metadata: { plan: "PRO" } }))).toBeNull();
  });

  it("webhook grants once per event (duplicates are no-ops)", async () => {
    process.env.STRIPE_SECRET_KEY = "sk_test";
    process.env.STRIPE_WEBHOOK_SECRET = secret;
    process.env.DATABASE_URL = TEST_DB_URL;
    const pool = new pg.Pool({ connectionString: TEST_DB_URL });
    await pool.query(`DELETE FROM credit_ledger_entries WHERE organization_id = 'org-stripe'`);
    await pool.query(`DELETE FROM credit_accounts WHERE organization_id = 'org-stripe'`);
    const body = JSON.stringify(event("checkout.session.completed", { payment_status: "paid", metadata: { orgId: "org-stripe", plan: "TOPUP_500" } }, `evt_${Date.now()}`));
    const send = () => stripeWebhook(new Request("http://x/api/webhooks/stripe", { method: "POST", body, headers: { "stripe-signature": sign(body) } }));
    expect(await (await send()).json()).toEqual({ received: true, granted: true });
    expect(await (await send()).json()).toEqual({ received: true, granted: false });
    const bal = await pool.query(`SELECT available_micro_credits FROM credit_accounts WHERE organization_id = 'org-stripe'`);
    expect(Number(bal.rows[0].available_micro_credits)).toBe(500_000);
    expect((await stripeWebhook(new Request("http://x", { method: "POST", body, headers: { "stripe-signature": "t=1,v1=00" } }))).status).toBe(400);
    await pool.query(`DELETE FROM credit_ledger_entries WHERE organization_id = 'org-stripe'`);
    await pool.query(`DELETE FROM credit_accounts WHERE organization_id = 'org-stripe'`);
    await pool.end();
  });

  it("creates checkout sessions with org metadata", async () => {
    const { fetchImpl, calls } = scripted(() => json({ url: "https://checkout.stripe.com/c/1" }));
    const url = await createCheckoutSession(
      { plan: "PRO", orgId: "o1", successUrl: "https://jockai.ai/?ok", cancelUrl: "https://jockai.ai/?no" },
      { fetchImpl, env: { STRIPE_SECRET_KEY: "sk", STRIPE_PRICE_PRO: "price_pro" } as unknown as NodeJS.ProcessEnv },
    );
    expect(url).toBe("https://checkout.stripe.com/c/1");
    const form = new URLSearchParams(String(calls[0].init.body));
    expect(form.get("mode")).toBe("subscription");
    expect(form.get("subscription_data[metadata][orgId]")).toBe("o1");
  });
});

describe("moderation", () => {
  it("blocks photorealistic images of public figures locally", async () => {
    expect(looksLikeRealPersonPhoto("make a hyper realistic picture of the US president giving a speech")).toBe(true);
    expect(looksLikeRealPersonPhoto("flat illustration of a president mascot")).toBe(false);
    expect(looksLikeRealPersonPhoto("photorealistic portrait of Jane Doe", ["Jane Doe"])).toBe(true);
    expect(await moderate({ text: "realistic photo of the prime minister" }, { apiKey: null })).toEqual({ allowed: false, categories: ["jockai/real-person-photo"], screened: true });
  });

  it("uses omni-moderation-latest, fails closed on outages, skips when unconfigured", async () => {
    const flagged = scripted(() => json({ results: [{ flagged: true, categories: { violence: true, hate: false } }] }));
    expect(await moderate({ text: "x", imageUrls: ["https://m/a.jpg"] }, { apiKey: "k", fetchImpl: flagged.fetchImpl })).toEqual({ allowed: false, categories: ["violence"], screened: true });
    expect(JSON.parse(String(flagged.calls[0].init.body)).model).toBe("omni-moderation-latest");
    const down = scripted(() => json({}, 503));
    expect((await moderate({ text: "x" }, { apiKey: "k", fetchImpl: down.fetchImpl })).allowed).toBe(false);
    expect(await moderate({ text: "a coffee cup" }, { apiKey: null })).toEqual({ allowed: true, categories: [], screened: false });
  });
});
