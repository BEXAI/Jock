// token-refresher: every 30 minutes, renew tokens close to expiry (spec §8): 45 min ahead for
// 2-hour platforms (TikTok, X, YouTube), 7 days ahead for Instagram. Row locks keep two workers
// from racing on TikTok's rotating refresh token. LinkedIn has no refresh: flag for re-auth.
import { logger, schedules } from "@trigger.dev/sdk";
import { decryptToken, encryptToken } from "../src/lib/crypto/vault";
import { getPool } from "../src/lib/db/client";
import { adapterFor, PublishError, REFRESH_WINDOW_MS, type SocialPlatform } from "../src/lib/social";

export const tokenRefresher = schedules.task({
  id: "token-refresher",
  cron: "*/30 * * * *",
  run: async () => {
    const pool = getPool();
    const maxWindowMs = Math.max(...Object.values(REFRESH_WINDOW_MS));
    const { rows } = await pool.query<{ id: string; platform: SocialPlatform; token_expires_at: Date }>(
      `SELECT id, platform, token_expires_at FROM social_accounts
        WHERE status = 'ACTIVE' AND token_expires_at IS NOT NULL AND token_expires_at < NOW() + make_interval(secs => $1)`,
      [Math.round(maxWindowMs / 1000)],
    );
    let refreshed = 0;
    let flagged = 0;
    for (const a of rows) {
      if (a.token_expires_at.getTime() - Date.now() > REFRESH_WINDOW_MS[a.platform]) continue;
      const adapter = adapterFor(a.platform);
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const locked = await client.query(
          `SELECT refresh_token_enc, access_token_enc FROM social_accounts WHERE id = $1 AND status = 'ACTIVE' FOR UPDATE SKIP LOCKED`,
          [a.id],
        );
        const row = locked.rows[0];
        if (!row) {
          await client.query("ROLLBACK");
          continue;
        }
        const refreshSource = row.refresh_token_enc ?? (a.platform === "INSTAGRAM" ? row.access_token_enc : null);
        if (!adapter.refresh || !refreshSource) {
          await client.query(`UPDATE social_accounts SET status = 'EXPIRED', updated_at = NOW() WHERE id = $1`, [a.id]);
          await client.query("COMMIT");
          flagged++;
          continue;
        }
        const t = await adapter.refresh(decryptToken(refreshSource));
        await client.query(
          `UPDATE social_accounts SET access_token_enc = $2, refresh_token_enc = $3, token_expires_at = $4, updated_at = NOW() WHERE id = $1`,
          [a.id, encryptToken(t.accessToken), t.refreshToken ? encryptToken(t.refreshToken) : null, t.expiresAt],
        );
        await client.query("COMMIT");
        refreshed++;
      } catch (err) {
        await client.query("ROLLBACK").catch(() => {});
        if (err instanceof PublishError && err.reauth) {
          await pool.query(`UPDATE social_accounts SET status = 'EXPIRED', updated_at = NOW() WHERE id = $1`, [a.id]);
          flagged++;
        }
        logger.error("token refresh failed", { accountId: a.id, platform: a.platform, error: (err as Error).message });
      } finally {
        client.release();
      }
    }
    return { candidates: rows.length, refreshed, flagged };
  },
});
