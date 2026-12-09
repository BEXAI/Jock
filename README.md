# Jockai

Jockai ([jockai.ai](https://jockai.ai)) is a chat-first platform for generating and publishing social media content. You describe a post, carousel, Reel or month of content in a conversation. Jockai plans it, generates the media, checks each draft against platform and brand rules, then schedules and publishes it to your connected accounts.

> **Status: pre-alpha.** Only the foundation layer exists today: the database schema, auth configuration, the micro-credit ledger and a few security primitives. Everything under [How it works](#how-it-works) beyond the ledger is the target design and is not built yet. See [Status](#status) and [Roadmap](#roadmap).

## How it works

Planned design. Only the credit ledger is implemented.

- **Interactive plane (Next.js 16).** Serves the chat UI, authentication, AI SDK v7 streaming (planned `/api/chat`), webhook endpoints and lightweight reads. For a media request, the chat route reserves credits and starts a durable job. It then streams a job handle back into the conversation so progress renders inline.
- **Durable plane (Trigger.dev v4, planned).** Runs everything too long or heavy for a serverless request: multi-pass generation, critique loops, Sharp/FFmpeg transforms, scheduled publishing and token refresh.
- **Generation loop (planned).**
  1. Lock keyframes and drafts at low resolution first.
  2. A vision-language critic scores each attempt alongside deterministic telemetry (dimensions, file size, loudness, safe zones).
  3. Defects get targeted edits instead of full regenerations, and the best attempt is always kept.
  4. Only after that does the job pay for one full-resolution render.
  5. The loop stops at a score threshold, an iteration cap, diminishing returns, a user stop, or the credit ceiling.
- **Scheduling (planned).** Postgres is the single source of truth for the content calendar. A one-minute sweeper claims due posts with `FOR UPDATE SKIP LOCKED` and publishes them just in time.
- **Credits (implemented).** Before work starts, the worst-case cost is reserved. After it finishes, the actual cost is settled and the unused remainder returned. If the job fails, the reservation is released in full. See [Credit ledger](#credit-ledger).

Planned providers:
- **Generation:** Google Nano Banana 3 for images, Alibaba HappyWan for video with native audio, and Gemini 4 models as critics. Requests route across official APIs and third-party hosts (Kie.ai, fal.ai, WaveSpeedAI).
- **Publishing:** Instagram, TikTok, YouTube Shorts, LinkedIn and X.
- **Billing:** Stripe.

None of these integrations exist in the code yet.

## Tech stack

Versions are the ones currently installed (`package-lock.json`).

| Layer | Packages | In use yet? |
| --- | --- | --- |
| Runtime | Node.js `>=24.13.0` (`engines`), TypeScript 5.9.3 (`strict`), ESM (`"type": "module"`) | Yes |
| Web framework | `next` 16.5.1 (App Router, Turbopack), `react` / `react-dom` 19.3.1 | Scaffold only |
| Styling | `tailwindcss` 4.3.3 | Scaffold only |
| Database | PostgreSQL (Neon in production, local Postgres for dev/test), `drizzle-orm` 0.45.4, `drizzle-kit` 0.31.11, `pg` 8.23.1, `@neondatabase/serverless` 1.2.2 | Yes |
| Auth | `better-auth` 1.7.30 (Drizzle adapter, Organization plugin) | Configured, not mounted |
| Chat / LLM | `ai` 7.1.2, `@ai-sdk/react` 4.0.197, `@ai-sdk/google` 4.0.134, `@google/genai` 3.8.0 | Installed, unused |
| Durable jobs | `@trigger.dev/sdk` / `@trigger.dev/react-hooks` / `@trigger.dev/build` 4.9.4 | Installed, unused |
| Media | `sharp` 0.35.6, `satori` 0.64.3 | Installed, unused |
| Storage | `@aws-sdk/client-s3` 3.1187.0 (for Cloudflare R2) | Installed, unused |
| Validation / state | `zod` 4.6.7, `zustand` 5.1.0 | Installed, unused |
| Tests | `vitest` 5.1.2 against a real PostgreSQL | Yes |

## Status

**Implemented**

- **Schema and migrations.** The schema is `src/lib/db/schema.ts`. It holds the domain tables (`brand_kits`, `chat_threads`, `generation_jobs`, `generation_attempts`, `social_accounts`, `scheduled_posts`, `credit_accounts`, `credit_reservations`, `credit_ledger_entries`) and re-exports the generated Better Auth tables from `src/lib/db/auth-schema.ts`. Those are `user`, `session`, `account`, `verification`, `organization`, `member`, `invitation` and `rate_limit`, for 17 tables in total. Two migrations exist:
  - `drizzle/0000_init.sql` creates the tables.
  - `drizzle/0001_ledger_integrity.sql` adds the ledger CHECK constraints.
- **Database clients** (`src/lib/db/client.ts`).
  - `getPool()` / `getDb()`: a node-postgres pool with Drizzle, used for transactions and row locks.
  - `getHttpDb()`: Neon's HTTP driver when `DATABASE_URL` points at `neon.tech`, otherwise the same pool.
- **Auth configuration** (`src/lib/auth.ts`). Better Auth with email/password, optional Google sign-in, the Organization plugin, database-backed rate limiting and httpOnly `sameSite=lax` cookies. Mounted at `/api/auth`.
- **Micro-credit ledger** (`src/lib/billing/ledger.ts`): grant, reserve, settle and release, with concurrency and fault-injection tests in `tests/`.
- **OAuth token vault** (`src/lib/crypto/vault.ts`): AES-256-GCM `encryptToken` / `decryptToken`.
- **fal.ai webhook verifier** (`src/lib/webhooks/verify-fal.ts`): Ed25519 JWKS `verifyFalWebhook`. The webhook route is not built yet.

- **Security headers** (`src/proxy.ts`, `src/lib/security/headers.ts`): a fresh 128-bit nonce per page request, `script-src 'self' 'nonce-…' 'strict-dynamic'` with no `'unsafe-inline'`, plus HSTS, nosniff, `frame-ancestors 'none'`. Pages render per request so Next.js can stamp the nonce (`cacheComponents` is off: Partial Prerendering can't carry nonces).
- **Data access layer** (`src/lib/dal/`, `server-only`): `getViewer`, `requireViewer`, `requireWorkspace` (membership + role), typed 401/403/503 errors and `dalErrorResponse`.
- **Cloudflare R2** (`src/lib/storage/r2.ts`): tenant-scoped keys, `putMedia`, presigned upload/download, `mirrorToR2` for expiring provider URLs. Off until the `R2_*` variables are set.
- **Auth route** (`/api/auth/*`): Better Auth loads per request; 503 until `DATABASE_URL` and `BETTER_AUTH_SECRET` are set.

**Waiting on configuration, not code:** a database (`DATABASE_URL`, `BETTER_AUTH_SECRET`) for sign-in, threads, the calendar and credits; `TRIGGER_SECRET_KEY` + `TRIGGER_PROJECT_REF` for the durable loops; R2 for media storage; Stripe, social app and OpenAI keys for billing, publishing and moderation. Every feature answers 503 or stays hidden until its keys exist.

<!-- STATUS:TESTS -->

## Getting started

**Prerequisites:** Node.js 24.13 or newer, and PostgreSQL 14 or newer (local, or a Neon project).

```bash
git clone https://github.com/BEXAI/Jock.git jockai
cd jockai
npm install

# Local databases: one for development, one that the test suite may wipe.
createdb jockai_dev
createdb jockai_test

export DATABASE_URL=postgres://localhost/jockai_dev
export DIRECT_URL=$DATABASE_URL                      # Neon: the unpooled URL
export TEST_DATABASE_URL=postgres://localhost/jockai_test
export BETTER_AUTH_SECRET="$(openssl rand -base64 32)"
export BETTER_AUTH_URL=http://localhost:3000
export OAUTH_TOKEN_ENC_KEY="$(openssl rand -hex 32)"  # 32-byte AES-256-GCM key

npm run db:migrate                                   # migrate jockai_dev
DIRECT_URL=$TEST_DATABASE_URL npm run db:migrate     # migrate jockai_test

npm run dev        # http://localhost:3000
npm test           # vitest against TEST_DATABASE_URL
npm run typecheck
```

`next dev` reads `.env.local`. `drizzle-kit` and `vitest` read only the shell environment (no dotenv loading is configured), so export the variables or prefix the command. `.env*` files are gitignored.

> **Warning:** the test suite truncates the credit tables in `TEST_DATABASE_URL` before each test. Never point it at a database that holds real data.

## Environment variables

"Now" means the current code reads the variable. The rest belong to the phase that introduces them (see [Roadmap](#roadmap)).

| Group | Variables | Needed |
| --- | --- | --- |
| Database | `DATABASE_URL` (Neon pooled URL in production) | Now |
| | `DIRECT_URL` (unpooled; used by `drizzle-kit`, falls back to `DATABASE_URL`) | Now |
| | `TEST_DATABASE_URL` (defaults to `postgres://localhost/jockai_test`) | Now (tests) |
| Auth and security | `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL` | Now |
| | `OAUTH_TOKEN_ENC_KEY` (64 hex characters) | Now (token vault) |
| | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Optional now (enables Google sign-in) |
| Ledger tuning | `JOCKAI_LEDGER_LOCK_TIMEOUT_MS` (default `5000`) | Optional |
| App | `NEXT_PUBLIC_APP_URL` | Phase 2 |
| Storage | `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET_NAME`, `NEXT_PUBLIC_MEDIA_CDN_URL` | Phase 1 (remaining work) |
| AI and media | `GEMINI_API_KEY` | Phases 2–3 |
| | `ALIBABA_DASHSCOPE_API_KEY`, `ALIBABA_WORKSPACE_ID`, `ALIBABA_REGION`, `KIE_API_KEY`, `FAL_KEY`, `WAVESPEED_API_KEY` | Phase 3 |
| Durable execution | `TRIGGER_SECRET_KEY` | Phase 4 |
| Moderation | `OPENAI_API_KEY` | Phase 6 |
| Billing | `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_PRICE_CREATOR`, `STRIPE_PRICE_PRO`, `STRIPE_PRICE_AGENCY`, `STRIPE_PRICE_TOPUP_500` | Phase 6 |
| Social OAuth | `META_APP_ID`, `META_APP_SECRET`, `TIKTOK_CLIENT_KEY`, `TIKTOK_CLIENT_SECRET`, `YOUTUBE_CLIENT_ID`, `YOUTUBE_CLIENT_SECRET`, `LINKEDIN_CLIENT_ID`, `LINKEDIN_CLIENT_SECRET`, `LINKEDIN_API_VERSION`, `X_CLIENT_ID`, `X_CLIENT_SECRET` | Phase 6 |
| | `SOCIAL_BRIDGE_ENABLED`, `OUTSTAND_API_KEY` (optional audited publishing bridge) | Phase 6 |

## Credit ledger

Balances are stored as `BIGINT` micro-credits, where **1 credit = 1,000 micro-credits** (`MICRO_PER_CREDIT`, `toMicro()`). This avoids floating-point drift. Billing will run on this Postgres ledger rather than on post-usage metering, so a running job can never take an account negative.

| Function (`src/lib/billing/ledger.ts`) | Effect |
| --- | --- |
| `grantCredits(orgId, micro, idempotencyKey, metadata?)` | Adds to `available`. Idempotent per (organization, key), for example a Stripe event id. |
| `reserveCredits(orgId, worstCaseMicro, idempotencyKey)` | Moves the worst case from `available` to `held` under a row lock, or throws `InsufficientCreditsError`. Replaying the same key and amount returns the original reservation and its status. Replaying the same key with a different amount throws `IdempotencyConflictError`. |
| `settleReservation(reservationId, actualMicro)` | Charges `min(actual, reserved)`, refunds the rest and clears the hold. No-op unless the reservation is `HELD`. |
| `releaseReservation(reservationId)` | Returns 100% of the hold (provider failure, moderation block, cancel). No-op unless `HELD`. |
| `getBalance(orgId)` | Returns `{ availableMicro, heldMicro }`. |

Every function takes an optional trailing `pg.Pool` (tests use isolated pools).

The ledger is designed to guarantee the following:
- **Atomicity.** Each operation is a single transaction. Any failure rolls back the reservation row, the balances and the ledger row together.
- **No overdraft under concurrency.** `reserveCredits` locks the account row (`SELECT ... FOR UPDATE`) and checks the balance in the same transaction. Isolation is pinned to `READ COMMITTED`, so behaviour does not depend on the database default.
- **Exactly-once effects.** Grants and reservations dedupe on idempotency keys. Settle and release act only on a `HELD` reservation, under that row's lock, so duplicate or racing calls apply once.
- **Reconciliation.** For every organization, the sum of ledger deltas equals the account balances, and `grants == available + held + sum(settled charges)`.
- **No self-deadlock.** Locks are always taken in the order reservation row, then account row. Deadlock and serialization failures (`40P01`, `40001`) are still retried (3 attempts in total) as insurance.
- **Fail fast on lock contention.** Each transaction sets `lock_timeout`: 5000 ms by default, overridable with `JOCKAI_LEDGER_LOCK_TIMEOUT_MS`. A stuck lock holder makes callers fail with SQLSTATE `55P03` instead of hanging.
- **Input validation.** Amounts must be safe integers: positive for grant and reserve, non-negative for settle. Values beyond `Number.MAX_SAFE_INTEGER` throw instead of rounding.

`drizzle/0001_ledger_integrity.sql` enforces the core rules in the database itself, even if application code is bypassed:

- `credit_accounts_available_nonneg`, `credit_accounts_held_nonneg`: balances never go negative.
- `credit_res_reserved_pos`: reservations are positive.
- `credit_res_state_consistent`:
  - `HELD` has no settlement.
  - `SETTLED` records a charge between 0 and the reserved amount, plus a timestamp.
  - `RELEASED` has a timestamp and no charge.
- `ledger_entry_shape`: double-entry sign rules per entry type.
  - `GRANT` only adds to available.
  - `RESERVE` moves available to held.
  - `SETTLE` refunds no more than the hold it clears.
  - `RELEASE` moves held back to available.

The `REFUND` and `EXPIRE` entry types exist in the schema but have no functions yet.

## Security notes

- **`src/proxy.ts`** sets per-request CSP nonces and security headers. It is a header layer, never the authentication boundary.
- **Data access layer (`src/lib/dal/`, `server-only`).** Authorization is enforced here on every Server Action, Route Handler and Server Component query.
- **Sessions.** Better Auth uses httpOnly, `sameSite=lax` cookies, marked secure in production. Rate limits are stored in Postgres (`rate_limit`), so they hold across serverless instances.
- **Social OAuth tokens** are encrypted with AES-256-GCM, a random 12-byte IV and a versioned envelope `v1:<iv>:<tag>:<ciphertext>` (base64url). They are meant to be decrypted only in worker memory, never logged and never sent to clients.
- **fal.ai webhooks are signed with Ed25519, not HMAC.** `verifyFalWebhook` hashes the raw body (SHA-256) and rejects timestamps more than 300 s off. It verifies the signature over `requestId\nuserId\ntimestamp\nsha256(body)` against fal's JWKS (`https://rest.fal.ai/.well-known/jwks.json`, cached for 24 h).

## Roadmap

| Phase | Scope | Status |
| --- | --- | --- |
| 1. Foundation | Schema, Better Auth, DAL, `proxy.ts` CSP, token vault, R2 storage | Done: schema, migrations, auth config and `/api/auth` route, DB clients, DAL (`src/lib/dal`), `src/proxy.ts` nonce CSP + security headers, token vault, R2 module (`src/lib/storage/r2.ts`), tested in `tests/foundation.test.ts`. R2 and auth stay off until their env vars are set. |
| 2. Chat workspace | Chat landing page, six composer dropdowns with a live credit estimate, `/api/chat` streaming, thread persistence | Done: landing page, composer, credit estimate, `/api/chat` streaming, thread persistence (`/api/threads`, `src/lib/dal/threads.ts`) with browser sync while signed in (`src/components/workspace/thread-sync.ts`). New users get a personal workspace on first use. |
| 3. Media adapters | Image and video provider adapters with request validation, fal.ai webhook route | Done: Nano Banana 3 (`src/lib/ai/providers/nano-banana-3.ts`, Google Interactions API + fal), HappyWan (`happywan.ts`, fal queue), shared fal queue client, `/api/webhooks/fal` (Ed25519-verified, completes Trigger.dev waitpoints). Image generation falls back from Google to fal. |
| 4. Durable wrappers | Trigger.dev generate/critique/refine loops, realtime progress, FFmpeg/Sharp transcoding | Done in code: `trigger.config.ts`, `trigger/` (`image-perfection-loop`, `video-perfection-loop`, `media-transcode`), loop logic and policy in `src/lib/wrapper/`, Gemini 4 critic + rubric, FFmpeg/sharp helpers in `src/lib/media/transcode.ts`, live job card (`src/components/chat/job-progress.tsx`), credit-reserving dispatch. Runs once `TRIGGER_SECRET_KEY` + `TRIGGER_PROJECT_REF` are set and the tasks are deployed. |
| 5. Carousel factory | Programmatic (Satori + Sharp) and layered-SVG carousel tracks, Carousel Studio editor | Done: blueprint + IG split/safe zones (`src/lib/carousel/blueprint.ts`), Track A Satori + sharp compositor to 1080x1350 sRGB JPEG (`compose.ts`, `/api/carousel/render`), Track B layered-SVG sanitize/edit/rasterize (`svg-layers.ts`), export-kit ZIP (`zip.ts`), Carousel Studio in the Studio Canvas (drag reorder, inline copy edits, 11-20 slide split notice, export kit). |
| 6. Calendar and publishing | Calendar views, Postgres sweeper, token refresher, social publishers, Stripe, moderation, credit ledger | Done in code: `/calendar` (Month, Week, Queue, IG grid; drag to reschedule with optimistic locking), `src/lib/schedule/posts.ts` + `/api/schedule`, `trigger/schedule-sweeper.ts` (SKIP LOCKED claims, `pub:{id}:v{version}`), `trigger/publish-post.ts`, `trigger/token-refresher.ts`, native adapters for Instagram, TikTok, YouTube, LinkedIn and X (`src/lib/social`), Stripe checkout + verified idempotent credit grants (`/api/billing/checkout`, `/api/webhooks/stripe`), `omni-moderation-latest` preflight plus a real-person photo rule (`src/lib/moderation.ts`). Each turns on when its keys are set. |

## Scripts

| Script | Command | Purpose |
| --- | --- | --- |
| `npm run dev` | `next dev` | Development server |
| `npm run build` | `next build` | Production build |
| `npm start` | `next start` | Serve the production build |
| `npm run lint` | `eslint` | Lint |
| `npm run typecheck` | `tsc --noEmit` | Type-check |
| `npm test` | `vitest run` | Test suite (needs PostgreSQL) |
| `npm run db:generate` | `drizzle-kit generate` | Generate a migration from `src/lib/db/schema.ts` |
| `npm run db:migrate` | `drizzle-kit migrate` | Apply migrations to `DIRECT_URL` (falls back to `DATABASE_URL`) |

## Project layout

```text
drizzle/                         SQL migrations + drizzle-kit snapshots
drizzle.config.ts                drizzle-kit config
src/app/                         Next.js App Router (create-next-app placeholder for now)
src/lib/auth.ts                  Better Auth configuration
src/lib/billing/ledger.ts        micro-credit ledger
src/lib/crypto/vault.ts          AES-256-GCM token vault
src/lib/db/                      schema.ts, auth-schema.ts (generated), client.ts
src/lib/webhooks/verify-fal.ts   fal.ai webhook verifier
tests/                           vitest suites + helpers (real PostgreSQL)
AGENTS.md                        Next.js 16 notes for coding agents
```

## License

Not yet specified.
