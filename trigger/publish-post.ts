// publish-post: just-in-time publish of one claimed post (spec §8). One run per account at a time
// (concurrencyKey = social account) protects per-token rate limits. The run only proceeds if the
// row is still CLAIMED at the version it was triggered for.
import { logger, queue, task } from "@trigger.dev/sdk";
import { decryptToken } from "../src/lib/crypto/vault";
import { getPool } from "../src/lib/db/client";
import { finishPublishing, startPublishing } from "../src/lib/schedule/posts";
import { adapterFor, PublishError, type PublishablePost } from "../src/lib/social";

export const publishQueue = queue({ name: "social-publish", concurrencyLimit: 20 });

export const publishPost = task({
  id: "publish-post",
  queue: publishQueue,
  retry: { maxAttempts: 1 },
  run: async (p: { postId: string; version: number }) => {
    const pool = getPool();
    if (!(await startPublishing(pool, p.postId, p.version))) {
      logger.info("post changed since it was claimed; skipping", p);
      return { skipped: true };
    }
    const { rows } = await pool.query(
      `SELECT sp.platform, sp.post_type, sp.caption, sp.media_r2_urls, sp.platform_settings,
              sa.platform_account_id, sa.access_token_enc, sa.metadata, sa.status AS account_status
         FROM scheduled_posts sp JOIN social_accounts sa ON sa.id = sp.social_account_id
        WHERE sp.id = $1`,
      [p.postId],
    );
    const r = rows[0];
    if (!r || r.account_status !== "ACTIVE") {
      await finishPublishing(pool, p.postId, p.version, { ok: false, error: "The connected account needs to be reconnected.", reauth: true });
      return { ok: false };
    }
    const post: PublishablePost = {
      id: p.postId,
      platform: r.platform,
      postType: r.post_type,
      caption: r.caption,
      mediaUrls: r.media_r2_urls,
      settings: r.platform_settings ?? {},
    };
    try {
      const result = await adapterFor(r.platform).publish(post, {
        platformAccountId: r.platform_account_id,
        accessToken: decryptToken(r.access_token_enc),
        metadata: r.metadata,
      });
      await finishPublishing(pool, p.postId, p.version, { ok: true, ...result });
      return { ok: true, ...result };
    } catch (err) {
      const e = err instanceof PublishError ? err : new PublishError((err as Error).message);
      await finishPublishing(pool, p.postId, p.version, { ok: false, error: e.message, reauth: e.reauth });
      logger.error("publish failed", { postId: p.postId, error: e.message });
      return { ok: false, error: e.message };
    }
  },
});
