// Jockai domain schema (Drizzle ORM / PostgreSQL).
// Every tenant-owned table leads its indexes with organization_id so DAL queries
// stay index-scoped per workspace. Better Auth tables live in ./auth-schema.ts.
import {
  pgTable,
  text,
  integer,
  bigint,
  timestamp,
  jsonb,
  index,
  uniqueIndex,
  pgEnum,
  check,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

export * from "./auth-schema";

export const jobStatusEnum = pgEnum("job_status", [
  "QUEUED",
  "DRAFTING",
  "CRITIQUING",
  "REFINING",
  "PROMOTING",
  "TRANSCODING",
  "COMPLETED",
  "FAILED",
  "CANCELED",
]);
export const postStatusEnum = pgEnum("post_status", [
  "DRAFT",
  "SCHEDULED",
  "CLAIMED",
  "PUBLISHING",
  "PUBLISHED",
  "FAILED",
  "NEEDS_REAUTH",
]);
export const socialPlatformEnum = pgEnum("social_platform", [
  "INSTAGRAM",
  "TIKTOK",
  "YOUTUBE",
  "LINKEDIN",
  "X",
  "THREADS",
]);

export const brandKits = pgTable(
  "brand_kits",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id").notNull(),
    name: text("name").notNull(),
    hexPalette: jsonb("hex_palette").$type<string[]>().notNull(),
    typographyConfig: jsonb("typography_config")
      .$type<{
        stylePreset: "oversized_grotesk" | "editorial_serif" | "single_family_weight";
        headlineFontR2Key: string;
        bodyFontR2Key: string;
      }>()
      .notNull(),
    logoR2Key: text("logo_r2_key"),
    voiceTonePrompt: text("voice_tone_prompt").notNull(),
    referenceAssets: jsonb("reference_assets")
      .$type<Array<{ type: "image" | "video" | "audio"; label: string; r2Key: string; durationSec?: number }>>()
      .default([])
      .notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("brand_kits_org_idx").on(t.organizationId)],
);

export const chatThreads = pgTable(
  "chat_threads",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id").notNull(),
    userId: text("user_id").notNull(),
    title: text("title").notNull(),
    activeBrandKitId: text("active_brand_kit_id").references(() => brandKits.id, { onDelete: "set null" }),
    composerDefaults: jsonb("composer_defaults").notNull(),
    messagesJson: jsonb("messages_json").notNull(), // persisted AI SDK v7 UIMessage[]
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("threads_org_updated_idx").on(t.organizationId, t.updatedAt)],
);

export const generationJobs = pgTable(
  "generation_jobs",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id").notNull(),
    threadId: text("thread_id").references(() => chatThreads.id, { onDelete: "cascade" }),
    triggerRunId: text("trigger_run_id"),
    assetType: text("asset_type").$type<"image" | "carousel" | "video">().notNull(),
    targetPlatform: socialPlatformEnum("target_platform").notNull(),
    wrapperMode: text("wrapper_mode").$type<"fast" | "perfection" | "max_studio">().notNull(),
    status: jobStatusEnum("status").default("QUEUED").notNull(),
    bestAttemptId: text("best_attempt_id"),
    finalMediaUrls: jsonb("final_media_urls").$type<string[]>().default([]).notNull(),
    carouselLayoutJson: jsonb("carousel_layout_json"),
    creditReservationId: text("credit_reservation_id").notNull(),
    actualUpstreamCostUsdMicros: bigint("actual_upstream_cost_usd_micros", { mode: "number" }).default(0).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("gen_jobs_org_idx").on(t.organizationId, t.createdAt)],
);

export const generationAttempts = pgTable(
  "generation_attempts",
  {
    id: text("id").primaryKey(),
    jobId: text("job_id")
      .references(() => generationJobs.id, { onDelete: "cascade" })
      .notNull(),
    attemptNumber: integer("attempt_number").notNull(),
    stage: text("stage")
      .$type<"keyframe" | "draft_1k" | "draft_480p" | "targeted_edit" | "final_promote">()
      .notNull(),
    provider: text("provider").notNull(),
    providerInteractionId: text("provider_interaction_id"),
    promptUsed: text("prompt_used").notNull(),
    artifactR2Url: text("artifact_r2_url").notNull(),
    deterministicTelemetry: jsonb("deterministic_telemetry").notNull(),
    criticModel: text("critic_model"),
    criticRubricJson: jsonb("critic_rubric_json"),
    weightedScore: integer("weighted_score"),
    upstreamCostUsdMicros: bigint("upstream_cost_usd_micros", { mode: "number" }).default(0).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("gen_attempts_job_idx").on(t.jobId, t.attemptNumber)],
);

export const socialAccounts = pgTable(
  "social_accounts",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id").notNull(),
    platform: socialPlatformEnum("platform").notNull(),
    platformAccountId: text("platform_account_id").notNull(),
    handle: text("handle").notNull(),
    adapterMode: text("adapter_mode").$type<"native" | "bridge">().default("native").notNull(),
    accessTokenEnc: text("access_token_enc").notNull(), // v1:<iv>:<authTag>:<ciphertext>
    refreshTokenEnc: text("refresh_token_enc"),
    tokenExpiresAt: timestamp("token_expires_at", { withTimezone: true }),
    scopes: text("scopes").notNull(),
    metadata: jsonb("metadata"),
    status: text("status").$type<"ACTIVE" | "EXPIRED" | "REVOKED">().default("ACTIVE").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex("social_org_plat_acct_uniq").on(t.organizationId, t.platform, t.platformAccountId)],
);

export const scheduledPosts = pgTable(
  "scheduled_posts",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id").notNull(),
    socialAccountId: text("social_account_id")
      .references(() => socialAccounts.id, { onDelete: "cascade" })
      .notNull(),
    generationJobId: text("generation_job_id").references(() => generationJobs.id, { onDelete: "set null" }),
    platform: socialPlatformEnum("platform").notNull(),
    postType: text("post_type").$type<"image" | "carousel" | "reel" | "short" | "video" | "document">().notNull(),
    caption: text("caption").notNull(),
    mediaR2Urls: jsonb("media_r2_urls").$type<string[]>().notNull(),
    platformSettings: jsonb("platform_settings").notNull(),
    scheduledForUtc: timestamp("scheduled_for_utc", { withTimezone: true }).notNull(),
    workspaceTimezone: text("workspace_timezone").default("UTC").notNull(),
    status: postStatusEnum("status").default("DRAFT").notNull(),
    version: integer("version").default(1).notNull(),
    claimedAt: timestamp("claimed_at", { withTimezone: true }),
    publishedPlatformPostId: text("published_platform_post_id"),
    publishedPermalink: text("published_permalink"),
    lastError: text("last_error"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("sched_sweeper_idx").on(t.status, t.scheduledForUtc),
    index("sched_org_cal_idx").on(t.organizationId, t.scheduledForUtc),
  ],
);

// Double-entry integer micro-credit ledger (1 credit = 1,000 micro-credits).
export const creditAccounts = pgTable("credit_accounts", {
  organizationId: text("organization_id").primaryKey(),
  availableMicroCredits: bigint("available_micro_credits", { mode: "number" }).default(0).notNull(),
  heldMicroCredits: bigint("held_micro_credits", { mode: "number" }).default(0).notNull(),
  stripeCustomerId: text("stripe_customer_id"),
  planTier: text("plan_tier").$type<"FREE" | "CREATOR" | "PRO" | "AGENCY">().default("FREE").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => [
  // Defense in depth: the ledger can never overdraw, even if code is bypassed.
  check("credit_accounts_available_nonneg", sql`${t.availableMicroCredits} >= 0`),
  check("credit_accounts_held_nonneg", sql`${t.heldMicroCredits} >= 0`),
]);

export const creditReservations = pgTable(
  "credit_reservations",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .references(() => creditAccounts.organizationId)
      .notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    reservedMicroCredits: bigint("reserved_micro_credits", { mode: "number" }).notNull(),
    settledMicroCredits: bigint("settled_micro_credits", { mode: "number" }),
    status: text("status").$type<"HELD" | "SETTLED" | "RELEASED">().default("HELD").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    settledAt: timestamp("settled_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("credit_res_idemp_uniq").on(t.organizationId, t.idempotencyKey),
    check("credit_res_reserved_pos", sql`${t.reservedMicroCredits} > 0`),
    // HELD has no settlement; SETTLED records a charge within the reservation; RELEASED charges nothing.
    check(
      "credit_res_state_consistent",
      sql`(${t.status} = 'HELD' AND ${t.settledAt} IS NULL AND ${t.settledMicroCredits} IS NULL)
        OR (${t.status} = 'SETTLED' AND ${t.settledAt} IS NOT NULL AND ${t.settledMicroCredits} >= 0
            AND ${t.settledMicroCredits} <= ${t.reservedMicroCredits})
        OR (${t.status} = 'RELEASED' AND ${t.settledAt} IS NOT NULL AND ${t.settledMicroCredits} IS NULL)`,
    ),
  ],
);

export const creditLedgerEntries = pgTable(
  "credit_ledger_entries",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .references(() => creditAccounts.organizationId)
      .notNull(),
    entryType: text("entry_type")
      .$type<"GRANT" | "RESERVE" | "SETTLE" | "RELEASE" | "REFUND" | "EXPIRE">()
      .notNull(),
    availableDelta: bigint("available_delta", { mode: "number" }).notNull(),
    heldDelta: bigint("held_delta", { mode: "number" }).notNull(),
    referenceId: text("reference_id").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    metadata: jsonb("metadata"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("ledger_idemp_uniq").on(t.idempotencyKey),
    // Double-entry shape per entry type; unknown entry types fail every branch.
    check(
      "ledger_entry_shape",
      sql`(${t.entryType} = 'GRANT' AND ${t.availableDelta} > 0 AND ${t.heldDelta} = 0)
        OR (${t.entryType} = 'RESERVE' AND ${t.heldDelta} > 0 AND ${t.availableDelta} = -${t.heldDelta})
        OR (${t.entryType} = 'SETTLE' AND ${t.heldDelta} < 0 AND ${t.availableDelta} >= 0
            AND ${t.availableDelta} <= -${t.heldDelta})
        OR (${t.entryType} = 'RELEASE' AND ${t.heldDelta} < 0 AND ${t.availableDelta} = -${t.heldDelta})
        OR (${t.entryType} IN ('REFUND', 'EXPIRE') AND ${t.heldDelta} = 0)`,
    ),
  ],
);
