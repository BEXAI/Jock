// schedule-sweeper: every minute, claim due posts (FOR UPDATE SKIP LOCKED) and fan out
// just-in-time publish runs keyed by pub:{id}:v{version}; also recover dead claims (spec §8).
import { schedules } from "@trigger.dev/sdk";
import { getPool } from "../src/lib/db/client";
import { claimDuePosts, publishIdempotencyKey, recoverStaleClaims } from "../src/lib/schedule/posts";
import { publishPost } from "./publish-post";

export const scheduleSweeper = schedules.task({
  id: "schedule-sweeper",
  cron: "* * * * *",
  ttl: "55s",
  run: async () => {
    const pool = getPool();
    const recovered = await recoverStaleClaims(pool);
    const claimed = await claimDuePosts(pool, 50);
    if (claimed.length > 0) {
      await publishPost.batchTrigger(
        claimed.map((c) => ({
          payload: { postId: c.id, version: c.version },
          options: { idempotencyKey: publishIdempotencyKey(c), concurrencyKey: c.socialAccountId, tags: [`org:${c.organizationId}`] },
        })),
      );
    }
    return { recovered, claimed: claimed.length };
  },
});
