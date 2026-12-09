import "server-only";
import { randomUUID } from "node:crypto";
import type pg from "pg";
import { z } from "zod";
import { NotFoundError } from "@/lib/dal/errors";
import type { WorkspaceContext } from "@/lib/dal/workspace";

// Postgres-first scheduling (spec §8): scheduled_posts is the source of truth. The calendar edits
// rows (bumping `version` on every change), a 1-minute sweeper claims due rows with
// FOR UPDATE SKIP LOCKED, and publish runs are keyed by `pub:{id}:v{version}` so a moved or
// edited post can never be published by a stale run.

export const PLATFORMS = ["INSTAGRAM", "TIKTOK", "YOUTUBE", "LINKEDIN", "X"] as const;
export const POST_TYPES = ["image", "carousel", "reel", "short", "video", "document"] as const;
const EDITABLE = ["DRAFT", "SCHEDULED", "FAILED", "NEEDS_REAUTH"];

export const CreatePostSchema = z.object({
  socialAccountId: z.string().min(1).max(100),
  postType: z.enum(POST_TYPES),
  caption: z.string().max(5000),
  mediaUrls: z.array(z.url({ protocol: /^https$/ })).min(1).max(35),
  platformSettings: z.record(z.string(), z.unknown()).default({}),
  scheduledForUtc: z.iso.datetime({ offset: true }),
  workspaceTimezone: z.string().max(64).default("UTC"),
  status: z.enum(["DRAFT", "SCHEDULED"]).default("DRAFT"),
  generationJobId: z.string().max(100).nullish(),
});
export type CreatePostInput = z.input<typeof CreatePostSchema>;

export const UpdatePostSchema = z.object({
  expectedVersion: z.int().min(1),
  scheduledForUtc: z.iso.datetime({ offset: true }).optional(),
  caption: z.string().max(5000).optional(),
  status: z.enum(["DRAFT", "SCHEDULED"]).optional(),
  platformSettings: z.record(z.string(), z.unknown()).optional(),
});
export type UpdatePostInput = z.input<typeof UpdatePostSchema>;

export interface PostRow {
  id: string;
  socialAccountId: string;
  platform: string;
  postType: string;
  caption: string;
  mediaUrls: string[];
  platformSettings: Record<string, unknown>;
  scheduledForUtc: string;
  workspaceTimezone: string;
  status: string;
  version: number;
  publishedPermalink: string | null;
  lastError: string | null;
}

const SELECT = `id, social_account_id, platform, post_type, caption, media_r2_urls, platform_settings,
  scheduled_for_utc, workspace_timezone, status, version, published_permalink, last_error`;

function toRow(r: Record<string, unknown>): PostRow {
  return {
    id: r.id as string,
    socialAccountId: r.social_account_id as string,
    platform: r.platform as string,
    postType: r.post_type as string,
    caption: r.caption as string,
    mediaUrls: r.media_r2_urls as string[],
    platformSettings: (r.platform_settings ?? {}) as Record<string, unknown>,
    scheduledForUtc: new Date(r.scheduled_for_utc as string).toISOString(),
    workspaceTimezone: r.workspace_timezone as string,
    status: r.status as string,
    version: Number(r.version),
    publishedPermalink: (r.published_permalink as string) ?? null,
    lastError: (r.last_error as string) ?? null,
  };
}

export class VersionConflictError extends Error {
  constructor() {
    super("This post changed in another tab. Reload and try again.");
    this.name = "VersionConflictError";
  }
}

export async function listPosts(pool: pg.Pool, ctx: WorkspaceContext, fromIso: string, toIso: string): Promise<PostRow[]> {
  const from = z.iso.datetime({ offset: true }).parse(fromIso);
  const to = z.iso.datetime({ offset: true }).parse(toIso);
  if (new Date(to).getTime() - new Date(from).getTime() > 62 * 86_400_000) throw new z.ZodError([{ code: "custom", message: "Range too long (max 62 days).", path: [], input: null }]);
  const { rows } = await pool.query(
    `SELECT ${SELECT} FROM scheduled_posts
      WHERE organization_id = $1 AND scheduled_for_utc >= $2 AND scheduled_for_utc < $3
      ORDER BY scheduled_for_utc ASC LIMIT 500`,
    [ctx.organizationId, from, to],
  );
  return rows.map(toRow);
}

export async function createPost(pool: pg.Pool, ctx: WorkspaceContext, input: CreatePostInput): Promise<PostRow> {
  const d = CreatePostSchema.parse(input);
  const acct = await pool.query<{ platform: string }>(
    `SELECT platform FROM social_accounts WHERE id = $1 AND organization_id = $2 AND status = 'ACTIVE'`,
    [d.socialAccountId, ctx.organizationId],
  );
  if (!acct.rows[0]) throw new NotFoundError("Connected account not found.");
  const { rows } = await pool.query(
    `INSERT INTO scheduled_posts (id, organization_id, social_account_id, generation_job_id, platform, post_type, caption,
       media_r2_urls, platform_settings, scheduled_for_utc, workspace_timezone, status, version, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,1,NOW()) RETURNING ${SELECT}`,
    [
      `post_${randomUUID()}`,
      ctx.organizationId,
      d.socialAccountId,
      d.generationJobId ?? null,
      acct.rows[0].platform,
      d.postType,
      d.caption,
      JSON.stringify(d.mediaUrls),
      JSON.stringify(d.platformSettings),
      d.scheduledForUtc,
      d.workspaceTimezone,
      d.status,
    ],
  );
  return toRow(rows[0]);
}

/** Edits a post with optimistic locking; every change bumps version (invalidating queued publishes). */
export async function updatePost(pool: pg.Pool, ctx: WorkspaceContext, id: string, input: UpdatePostInput): Promise<PostRow> {
  const d = UpdatePostSchema.parse(input);
  const sets: string[] = [];
  const vals: unknown[] = [id, ctx.organizationId, d.expectedVersion];
  const add = (col: string, v: unknown) => {
    vals.push(v);
    sets.push(`${col} = $${vals.length}`);
  };
  if (d.scheduledForUtc) add("scheduled_for_utc", d.scheduledForUtc);
  if (d.caption !== undefined) add("caption", d.caption);
  if (d.status) add("status", d.status);
  if (d.platformSettings) add("platform_settings", JSON.stringify(d.platformSettings));
  const { rows } = await pool.query(
    `UPDATE scheduled_posts SET ${[...sets, "version = version + 1", "last_error = NULL", "updated_at = NOW()"].join(", ")}
      WHERE id = $1 AND organization_id = $2 AND version = $3 AND status = ANY('{${EDITABLE.join(",")}}'::post_status[])
      RETURNING ${SELECT}`,
    vals,
  );
  if (rows[0]) return toRow(rows[0]);
  const exists = await pool.query(`SELECT version, status FROM scheduled_posts WHERE id = $1 AND organization_id = $2`, [id, ctx.organizationId]);
  if (!exists.rows[0]) throw new NotFoundError("Post not found.");
  throw new VersionConflictError();
}

// ------------------------------------------------------------------------------------------------
// Sweeper side (Trigger.dev worker, no session): claim, recover, finish.
// ------------------------------------------------------------------------------------------------

export interface ClaimedPost {
  id: string;
  organizationId: string;
  socialAccountId: string;
  version: number;
}

/** Claims up to `limit` posts due within 2 minutes. Concurrent sweepers never claim the same row. */
export async function claimDuePosts(pool: pg.Pool, limit = 50): Promise<ClaimedPost[]> {
  const { rows } = await pool.query(
    `UPDATE scheduled_posts SET status = 'CLAIMED', claimed_at = NOW(), updated_at = NOW()
      WHERE id IN (
        SELECT id FROM scheduled_posts
         WHERE status = 'SCHEDULED' AND scheduled_for_utc <= NOW() + INTERVAL '2 minutes'
         ORDER BY scheduled_for_utc ASC
         LIMIT $1
         FOR UPDATE SKIP LOCKED)
      RETURNING id, organization_id, social_account_id, version`,
    [limit],
  );
  return rows.map((r) => ({ id: r.id, organizationId: r.organization_id, socialAccountId: r.social_account_id, version: Number(r.version) }));
}

/** Puts back claims older than 10 minutes whose run died (CLAIMED -> SCHEDULED). */
export async function recoverStaleClaims(pool: pg.Pool, olderThanMinutes = 10): Promise<number> {
  const { rowCount } = await pool.query(
    `UPDATE scheduled_posts SET status = 'SCHEDULED', claimed_at = NULL, updated_at = NOW()
      WHERE status = 'CLAIMED' AND claimed_at < NOW() - make_interval(mins => $1)`,
    [olderThanMinutes],
  );
  return rowCount ?? 0;
}

/** CLAIMED -> PUBLISHING for exactly this version; false means the post moved or was edited. */
export async function startPublishing(pool: pg.Pool, id: string, version: number): Promise<boolean> {
  const { rowCount } = await pool.query(
    `UPDATE scheduled_posts SET status = 'PUBLISHING', updated_at = NOW() WHERE id = $1 AND version = $2 AND status = 'CLAIMED'`,
    [id, version],
  );
  return rowCount === 1;
}

export async function finishPublishing(
  pool: pg.Pool,
  id: string,
  version: number,
  outcome: { ok: true; platformPostId: string; permalink: string | null } | { ok: false; error: string; reauth?: boolean },
): Promise<void> {
  if (outcome.ok) {
    await pool.query(
      `UPDATE scheduled_posts SET status = 'PUBLISHED', published_platform_post_id = $3, published_permalink = $4, last_error = NULL, updated_at = NOW()
        WHERE id = $1 AND version = $2 AND status = 'PUBLISHING'`,
      [id, version, outcome.platformPostId, outcome.permalink],
    );
  } else {
    await pool.query(
      `UPDATE scheduled_posts SET status = $3, last_error = $4, updated_at = NOW() WHERE id = $1 AND version = $2 AND status = 'PUBLISHING'`,
      [id, version, outcome.reauth ? "NEEDS_REAUTH" : "FAILED", outcome.error.slice(0, 1000)],
    );
  }
}

export function publishIdempotencyKey(p: Pick<ClaimedPost, "id" | "version">): string {
  return `pub:${p.id}:v${p.version}`;
}
