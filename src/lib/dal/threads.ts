import "server-only";
import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { ComposerControlStateSchema, DEFAULT_COMPOSER_STATE } from "@/lib/composer/schema";
import type { Db } from "@/lib/db/client";
import { chatThreads } from "@/lib/db/schema";
import { NotFoundError } from "./errors";
import type { WorkspaceContext } from "./workspace";

// Chat thread persistence (spec §3, Phase 2): UIMessage[] per thread, scoped to one workspace.
// Every query filters by the caller's organizationId; thread ids alone never grant access.

export const MAX_THREAD_MESSAGES = 400;
export const MAX_THREAD_JSON_BYTES = 2_000_000;
export const MAX_THREADS_LISTED = 100;

const ThreadIdSchema = z.string().regex(/^[A-Za-z0-9_-]{6,64}$/, "Invalid thread id.");

const StoredMessageSchema = z
  .object({
    id: z.string().max(200),
    role: z.enum(["user", "assistant", "system"]),
    parts: z.array(z.object({ type: z.string().max(100) }).passthrough()).max(200),
  })
  .passthrough();

export const SaveThreadSchema = z.object({
  id: ThreadIdSchema,
  title: z.string().trim().min(1).max(200),
  composer: ComposerControlStateSchema.optional(),
  messages: z.array(StoredMessageSchema).max(MAX_THREAD_MESSAGES),
});
export type SaveThreadInput = z.input<typeof SaveThreadSchema>;

export interface ThreadSummary {
  id: string;
  title: string;
  updatedAt: string;
}

export interface ThreadDetail extends ThreadSummary {
  composer: unknown;
  messages: unknown[];
}

/**
 * Drops inline base64 media before storage: generated images live in R2 (or are regenerated),
 * and a single 2K PNG data URL would blow past the row budget.
 */
export function stripInlineMedia<T>(value: T): T {
  if (typeof value === "string") {
    return (value.startsWith("data:") && value.length > 512 ? "about:blank#stripped" : value) as T;
  }
  if (Array.isArray(value)) return value.map(stripInlineMedia) as T;
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = stripInlineMedia(v);
    return out as T;
  }
  return value;
}

export async function listThreads(db: Db, ctx: WorkspaceContext, limit = 50): Promise<ThreadSummary[]> {
  const rows = await db
    .select({ id: chatThreads.id, title: chatThreads.title, updatedAt: chatThreads.updatedAt })
    .from(chatThreads)
    .where(and(eq(chatThreads.organizationId, ctx.organizationId), eq(chatThreads.userId, ctx.viewer.userId)))
    .orderBy(desc(chatThreads.updatedAt))
    .limit(Math.min(Math.max(limit, 1), MAX_THREADS_LISTED));
  return rows.map((r) => ({ id: r.id, title: r.title, updatedAt: r.updatedAt.toISOString() }));
}

export async function getThread(db: Db, ctx: WorkspaceContext, id: string): Promise<ThreadDetail> {
  const threadId = ThreadIdSchema.parse(id);
  const rows = await db
    .select()
    .from(chatThreads)
    .where(
      and(
        eq(chatThreads.id, threadId),
        eq(chatThreads.organizationId, ctx.organizationId),
        eq(chatThreads.userId, ctx.viewer.userId),
      ),
    )
    .limit(1);
  const row = rows[0];
  if (!row) throw new NotFoundError("Thread not found.");
  return {
    id: row.id,
    title: row.title,
    updatedAt: row.updatedAt.toISOString(),
    composer: row.composerDefaults,
    messages: row.messagesJson as unknown[],
  };
}

export class ThreadTooLargeError extends Error {
  constructor() {
    super("This thread is too large to save. Start a new chat.");
    this.name = "ThreadTooLargeError";
  }
}

/**
 * Creates or replaces a thread. An id that already belongs to another user or workspace is
 * reported as not found (never overwritten, never confirmed to exist).
 */
export async function saveThread(db: Db, ctx: WorkspaceContext, input: SaveThreadInput): Promise<ThreadSummary> {
  const data = SaveThreadSchema.parse(input);
  const messages = stripInlineMedia(data.messages);
  if (Buffer.byteLength(JSON.stringify(messages)) > MAX_THREAD_JSON_BYTES) throw new ThreadTooLargeError();
  const composer = data.composer ?? DEFAULT_COMPOSER_STATE;
  // Database clock (microseconds): a JS Date can tie within one millisecond and scramble ordering.
  const now = sql`clock_timestamp()`;

  const rows = await db
    .insert(chatThreads)
    .values({
      id: data.id,
      organizationId: ctx.organizationId,
      userId: ctx.viewer.userId,
      title: data.title,
      composerDefaults: composer,
      messagesJson: messages,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: chatThreads.id,
      set: { title: data.title, composerDefaults: composer, messagesJson: messages, updatedAt: now },
      setWhere: and(eq(chatThreads.organizationId, ctx.organizationId), eq(chatThreads.userId, ctx.viewer.userId)),
    })
    .returning({ id: chatThreads.id, title: chatThreads.title, updatedAt: chatThreads.updatedAt });

  const row = rows[0];
  if (!row) throw new NotFoundError("Thread not found.");
  return { id: row.id, title: row.title, updatedAt: row.updatedAt.toISOString() };
}

export async function deleteThread(db: Db, ctx: WorkspaceContext, id: string): Promise<void> {
  const threadId = ThreadIdSchema.parse(id);
  const rows = await db
    .delete(chatThreads)
    .where(
      and(
        eq(chatThreads.id, threadId),
        eq(chatThreads.organizationId, ctx.organizationId),
        eq(chatThreads.userId, ctx.viewer.userId),
      ),
    )
    .returning({ id: chatThreads.id });
  if (rows.length === 0) throw new NotFoundError("Thread not found.");
}
