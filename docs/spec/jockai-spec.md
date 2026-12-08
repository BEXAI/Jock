# Jockai (jockai.ai) — Full-Stack Architectural Specification

> Source: product specification supplied by the project owner on 2026-12-08 (a research-generated
> blueprint "written for a downstream AI coding LLM"). It is the product vision. Its third-party
> facts (model names, prices, API limits, dated platform changes) are claims to verify, not ground
> truth — see `docs/spec/verified-facts.md` for what has been checked and corrected.
> Cleaned for the repo: citation artifacts removed, tables reflowed as lists. The schema and the
> fal.ai verifier from the spec are already implemented (`src/lib/db/schema.ts`,
> `src/lib/webhooks/verify-fal.ts`).

## 0. Summary

Jockai is a chat-first autonomous social media generation and publishing platform. It opens
immediately onto a minimalist, Gemini/Claude-caliber conversational composer built on Next.js
16.4.5+, Vercel AI SDK v7 and shadcn/ui native chat primitives, and delegates long-running
multimodal synthesis, self-correcting critique loops, FFmpeg/Sharp compliance transforms and
multi-platform scheduling to Trigger.dev v4 durable workers backed by Neon Serverless PostgreSQL
and Cloudflare R2 (`https://media.jockai.ai`).

Generative core: Alibaba HappyWan (`happywan`, `happywan-prime`) for 2–45 s single-pass video with
native synchronized audio, and Google Nano Banana 3 (`gemini-nano-banana-3`) for up to 8K imagery,
native RGBA cutouts, 3–6 layer decomposition and editable layered SVGs — wrapped in a
progressive-resolution VLM critique loop powered by Gemini 4 Hydrogen (`gemini-4-hydrogen`) and
Gemini 4 Neon (`gemini-4-neon`).

Instead of naive full-resolution retry loops (modeled at $7.59 per 15 s video, $9.07 with
HappyWan's input-plus-output edit billing), Jockai enforces a Keyframe-First, Progressive-Resolution
State Machine (claimed −43.3%…−43.7% video unit cost, −22.7%…−26.1% carousel cost; modeled SaaS
gross margin 70.8%–73.3% at 75% credit utilization).

Late-2026 breaking changes the build must respect (claims): Next.js 16 replaced `middleware.ts`
with `proxy.ts`; Vercel deprecated the standalone `ai-elements` package (Nov 2026) in favor of
shadcn/ui chat primitives; Gemini's May 2026 Interactions API overhaul (`steps`,
`response_format`); TikTok shortened access tokens to 2 hours (Nov 2026); Meta's Graph API rejects
3:4 uploads and >10-slide carousels on standard endpoints.

## 1. Pinned stack and code-generation guardrails

Do not generate deprecated 2024–2025 idioms: `@google/generative-ai`, `middleware.ts`, `ai@5`,
`toDataStreamResponse`, `outputs` on Gemini Interactions, X v1.1 `command=INIT` media uploads.

- **Runtime & language** — Node.js >=24.22.3 (LTS), TypeScript strict, ESM (`"type": "module"`).
  Never use CommonJS `require()`; AI SDK v7 is ESM-only; Node 22 reached end-of-maintenance
  2026-04-30; 24.22.3 patches Nov 2026 HTTP/2 and TLS CVEs.
- **Web framework** — `next@^16.4.5`, `react@^19`, Turbopack. App Router UI, RSC pages, Route
  Handlers, Server Actions. Pin >=16.4.5 (Oct–Nov 2026 cache and proxy CVEs). Use `proxy.ts` (Node
  runtime only); always await `params`, `searchParams`, `cookies()`, `headers()`.
- **Styling & chat UI** — Tailwind CSS v4 (OKLCh tokens), shadcn/ui CLI v4, `@dnd-kit/core`,
  `zustand`, `zod@^4`. Do NOT install deprecated Vercel `ai-elements`. Install shadcn/ui native chat
  primitives (MessageScroller, Message, Bubble, Attachment, Marker, scroll-fade, shimmer) and shadcn
  AI Elements patterns.
- **Chat streaming SDK** — `ai@^7.0.135`, `@ai-sdk/react`, `@ai-sdk/google`, `@ai-sdk/otel`. Use v7
  APIs: `instructions` (not `system`), `isStepCount` (not `stepCountIs`), `output` (not
  `experimental_output`), `toUIMessageStreamResponse({ onEnd })`, `DefaultChatTransport`. Call
  `result.consumeStream()` without awaiting.
- **Frontier media & VLM SDK** — `@google/genai@^3.8.0` (direct) + REST adapters for HappyWan
  (Model Studio, Kie.ai, fal.ai). Pin `httpOptions: { apiVersion: "v1beta", timeout: 300_000 }`
  for Nano Banana 3. Read `interaction.steps` (legacy `.outputs` removed 2026-06-08). Never pass
  `temperature`, `top_p`, `top_k`, or `thinking_level: "minimal"` to Gemini 4.
- **Durable orchestration** — `@trigger.dev/sdk@^4.9.4`, `@trigger.dev/react-hooks`,
  `@trigger.dev/build` (`ffmpeg()` extension). Define custom queues upfront in code. Use
  `streams.define()` and `useRealtimeStream` (never legacy `metadata.stream()`). Add
  `fluent-ffmpeg` to `build.external`.
- **Media compositing** — `satori@^0.44.0`, `sharp@^0.35.5`, FFmpeg (Trigger build extension),
  optional Playwright. Convert all IG and TikTok carousel PNGs to sRGB JPEG (<=8 MB IG, <=20 MB
  TikTok) before publishing.
- **Database & auth** — Neon Serverless PostgreSQL, `drizzle-orm`, `@neondatabase/serverless`,
  `pg`, `better-auth@^1.7.7`. Pooled `DATABASE_URL` (`-pooler`) for stateless Next.js reads;
  unpooled `DIRECT_URL` for `drizzle-kit migrate`. Enforce authorization inside a server-only Data
  Access Layer (DAL), never solely in `proxy.ts`.
- **Object storage & CDN** — Cloudflare R2 (`@aws-sdk/client-s3`) mapped to
  `https://media.jockai.ai`. 7-day lifecycle rule to abort incomplete multipart uploads. Verify the
  `media.jockai.ai` domain in the TikTok Developer Portal for `PULL_FROM_URL` photo carousels.
- **Billing & moderation** — Stripe Billing (Subscriptions, Checkout, Webhooks) + PostgreSQL
  micro-credit ledger; OpenAI `omni-moderation-latest`. Do not rely solely on Stripe Billing Meters
  for prepaid hard-stops (they reconcile post-usage). Balances are BIGINT micro-credits
  (1 credit = 1,000 micro-credits).

## 2. System architecture and execution boundaries

Two execution planes:

- **Interactive Serverless Plane (Next.js App Router)** — page loads, Better Auth session checks,
  AI SDK v7 conversational streaming, lightweight workspace reads, webhook ingestion.
- **Durable Execution Plane (Trigger.dev v4)** — all creative generation loops, multimodal
  critiques, carousel rendering, video transcoding, scheduled publishing. (Serverless functions
  have timeouts and cannot safely bundle FFmpeg or orchestrate multi-pass synthesis.)

Flow: the user sends a prompt; `/api/chat` runs `gemini-4-hydrogen` via AI SDK v7 `streamText()`
with typed tools (`plan_social_asset`, `generate_image_asset`, `generate_carousel_deck`,
`generate_video_asset`, `schedule_social_post`). A media tool handler (1) makes an atomic
worst-case micro-credit reservation in PostgreSQL, (2) triggers the Trigger.dev v4 task with a
deterministic idempotency key, (3) obtains the auto-minted scoped Public Access Token
(`handle.publicAccessToken`), (4) writes a typed AI SDK `data-job-handle` part
`{ jobId, runId, publicAccessToken }` into the chat stream. The React message mounts Trigger.dev's
`useRealtimeStream` against that `runId` and renders live wrapper telemetry (draft thumbnails, VLM
rubric scores, edit instructions, final CDN previews) inline, with live cancellation via Trigger
Input Streams.

`proxy.ts` is a routing/header layer, not an auth boundary (CVE-2025-29927, CVE-2026-64642):
every Server Action, Route Handler and RSC reads data and secrets only through `src/lib/dal/`
(`import 'server-only'`). Trigger tasks live in a root `/trigger` folder, isolating native binaries
(sharp, fluent-ffmpeg), provider keys and R2 credentials from client bundles.

Trigger.dev Realtime rule: if a task pauses in a long `wait.forToken()` without emitting records,
idle streams can be deleted; close the progress stream before a long wait and re-open on resume,
or emit a heartbeat chunk every 20–30 minutes.

## 3. Canonical directory manifest

- `proxy.ts` (Node runtime) — per-request 128-bit CSP nonce (`x-nonce`), strict security headers,
  lightweight redirects; never the sole auth guard.
- `src/app/page.tsx` (RSC + client) — chat landing page at `https://jockai.ai`: centered
  Gemini/ChatGPT-style composer above the fold, collapsible left rail, slide-over Studio Canvas.
- `src/app/(workspace)/calendar/page.tsx` — Month, Week, Queue and Instagram 3:4 Profile Grid
  Preview tabs; `@dnd-kit/core` drag-and-drop rescheduling.
- `src/app/(workspace)/brand-kits/page.tsx` — Brand Kit manager: #HEX palettes, .ttf/.woff font
  buffers for Satori, logos, up to 50 character/product reference images and up to 10 voice/audio
  clips for HappyWan and Nano Banana 3.
- `src/app/(workspace)/accounts/page.tsx` — social OAuth management, token expiry health (2 h
  TikTok/X, 60 d IG/LinkedIn), TikTok `creator_info` compliance status.
- `src/app/api/chat/route.ts` — AI SDK v7 `createUIMessageStream` + `toUIMessageStreamResponse({ onEnd })`,
  `gemini-4-hydrogen` tool calls, `data-job-handle` chunks.
- `src/app/api/webhooks/fal/route.ts` — raw-body Ed25519 JWKS verifier
  (`https://rest.fal.ai/.well-known/jwks.json`) resolving Trigger.dev `wait.completeToken()` callbacks.
- `src/app/api/webhooks/stripe/route.ts` — idempotent Stripe webhook: subscription grants and
  top-ups into `credit_ledger_entries`.
- `src/app/api/oauth/[platform]/callback/route.ts` — OAuth 2.0 / PKCE callback: code exchange,
  AES-256-GCM token encryption, store in `social_accounts`.
- `src/lib/dal/` (server-only) — exclusive gateway to Drizzle and `process.env`; Better Auth
  session checks, workspace RBAC, minimal DTO serialization.
- `src/lib/db/schema.ts` & `client.ts` — Drizzle schema; neon-http client for stateless Next.js
  queries; `pg` Pool client for migrations and Trigger.dev transactions.
- `src/lib/ai/providers/` — `nano-banana-3.ts` (Google v1beta Interactions API, Kie.ai, Batch
  API), `happywan.ts` (DashScope, Kie.ai, fal.ai, WaveSpeedAI), `gemini-critic.ts`
  (`gemini-4-hydrogen` / `gemini-4-neon`), router.
- `src/lib/ai/rubrics/` — flat JSON Schema / Zod v4 critique rubrics (image realism, video+audio
  sync, carousel deck coherence, safe zones) and anti-oscillation selection logic.
- `src/lib/carousel/` (worker: sharp, satori) — Track A Satori+Sharp compositor, Track B NB3
  `svg_layering` parser, IG 4:5 / 3:4 safe-zone validation.
- `src/lib/social/adapters/` — unified `SocialPublisherAdapter`: native `instagram.ts`,
  `tiktok.ts`, `youtube.ts`, `linkedin.ts`, `x.ts`, plus optional Day-1 audited bridge
  (`outstand.ts` / `postiz.ts`).
- `src/lib/billing/ledger.ts` — atomic BIGINT micro-credit ledger (`reserveCredits`,
  `settleReservation`, `releaseReservation`, `grantCredits`) with row-locked idempotency.
- `src/lib/storage/r2.ts` — R2 S3 client (`media.jockai.ai`), presigned PUT URLs, immediate
  upstream asset mirroring (DashScope URLs expire in 24 h).
- `trigger.config.ts` & `trigger/` — `streams.ts` (Realtime v2 & Input Streams),
  `image-perfection-loop.ts`, `carousel-factory.ts`, `video-perfection-loop.ts`,
  `media-transcode.ts` (medium-2x/large-1x + FFmpeg), `schedule-sweeper.ts`, `publish-post.ts`,
  `token-refresher.ts`.

## 4. Frontend: chat landing page and composer dropdowns

The root page opens onto a full-viewport chat (Gemini/ChatGPT/Claude style): centered greeting,
elevated floating composer, obsidian-dark or clean-light canvas from Tailwind v4 OKLCh tokens.
Unauthenticated visitors can type, toggle all six dropdowns and click starter chips; Send preserves
the draft in zustand and opens a Better Auth Passkey or Google OAuth dialog (or a sandbox preview)
before the first metered generation.

Three-pane workspace (Gemini Canvas / Claude Artifacts style): collapsible left rail (260 px
expanded / 64 px collapsed) with New Chat, Recent Threads, Monthly Schedule (`/calendar`), Brand
Kits, Asset Library (`/assets`), Connected Accounts, and an always-visible Credit Balance Meter
(alerts at 50/80/100% depletion, one-click top-ups). Center: streaming conversation with shadcn
MessageScroller (no auto-scroll jitter), Message, Bubble, Attachment, Marker, shimmer. Right:
resizable Studio Canvas Drawer (460–560 px) for carousels, videos and campaign plans — slide drag
reordering, zero-cost inline text editing for Satori/SVG carousels, safe-zone overlay toggle (IG
3:4 grid side crop; Reels/TikTok 14% top / 35% bottom UI occlusion), collapsible Wrapper Critique
Trace (every iteration's rubric score), one-click Schedule to Calendar.

### Composer dropdowns (validated `ComposerControlState` Zod schema sent via `DefaultChatTransport`)

Cross-field constraints block invalid combinations before submission; e.g. picking 3:4 for an
auto-scheduled Instagram post warns with Meta Error 36003 and offers 4:5 or Manual Mobile Export.

1. **Platform & Format** — Auto-Detect, IG Feed Post, IG Carousel (2–10 API Auto), IG Carousel
   (11–20 Export Kit), IG Reel, TikTok Video, TikTok Photo Carousel (up to 35), YouTube Short
   (≤3 m), LinkedIn Post, LinkedIn PDF Carousel, X Post / Thread, Multi-Platform Pack. Auto-locks
   aspect ratio, max duration, media format and caption ceilings (IG 2,200 chars / 30 hashtags /
   20 @ tags; Threads 500 chars; standard X 280 chars; YouTube Shorts 9:16 ≤180 s).
2. **Model & Pipeline** — Auto-Smart Router (default), Nano Banana 3 (Image), NB3 Transparent
   Cutout (RGBA), NB3 Layered SVG / Multi-Layer, HappyWan Standard (2–45 s + audio), HappyWan Prime
   (fast queue), Keyframe-to-Video (NB3 → HappyWan). Binds to `MediaProviderRouter`. Auto: stills and
   carousels → `gemini-nano-banana-3`; videos → Keyframe-First NB3 → HappyWan.
3. **Ratio, Duration & Quality** — Aspect: Auto (Platform), 4:5 (1080×1350), 9:16 (1080×1920),
   1:1 (1080×1080), 16:9 (1920×1080), 21:9, 3:4 (IG App-Only). Image res: 1K, 2K (default), 4K, 8K.
   Video res: 480p, 720p, 1080p (default); length 5, 10, 15, 30, 45 s, Auto (−1). A Live Credit
   Estimator badge recomputes expected and worst-case reservation credits on every toggle (e.g.
   ~9 cr 2K image, ~61 cr 7-slide carousel, ~288 cr 15 s 1080p Reel). Prevents 3:4 on scheduled IG
   API posts.
4. **Social Growth & Brand Kit** — Brand Kit selector (#HEX locks, fonts, logos, up to 50
   character/product images and 10 voice clips); Hook Preset (Curiosity Gap, Contrarian,
   Step-by-Step Framework, Before/After, Product Hero, Beat-Sync Cinematic); Safe-Zone Guides (on);
   AI Disclosure (auto-compliant default). Injects #HEX palettes and reference URLs into NB3 (up to
   14 refs) and HappyWan (up to 70 refs). Defaults `is_ai_generated: true` (IG carousel parent
   only) and `is_aigc: true` (TikTok) for synthetic media.
5. **Backend Wrapper Polish Mode** — Fast Draft (1 pass, no critic); Perfection Loop (default:
   progressive 1K/480p → Gemini 4 Hydrogen critic → targeted refine → final 2K/1080p + Neon gate);
   Max Studio Polish (up to 3 passes + `thinking_level: "high"` + 4K/1080p Prime). Controls
   `maxIterations`, critic tier and promotion threshold (>=88 Standard, >=92 Max Studio). Shows the
   cost difference between Draft and Perfection upfront.
6. **Publish & Schedule Action** — Save to Drafts, Auto-Slot Next Optimal Window, Pick Exact Date
   & Time, Fill Monthly Campaign (Batch −50%), Publish Now. Persists to `scheduled_posts` with the
   workspace IANA timezone. Fill Monthly Campaign routes non-urgent image decks through the Gemini
   Batch API (−50%).

### Chat streaming and realtime wiring

`/api/chat/route.ts` uses `createUIMessageStream` with `writer.write(...)`, passes `instructions`
and `await convertToModelMessages(messages)` into `streamText()`, returns
`toUIMessageStreamResponse({ originalMessages: messages, onEnd })`, and calls
`result.consumeStream()` without awaiting so `onEnd` saves the final `UIMessage[]` to PostgreSQL
even if the tab closes.

```ts
// src/types/chat.ts — shared UIMessage & data part types (AI SDK v7)
import type { UIMessage } from "ai";

export type JockaiDataParts = {
  "job-handle": {
    jobId: string;
    runId: string;
    publicAccessToken: string;
    assetType: "image" | "carousel" | "video" | "campaign";
    estimatedCredits: number;
    reservedCredits: number;
  };
  "schedule-draft": {
    postId: string;
    platform: string;
    scheduledForIso: string;
    timezone: string;
  };
};

export type JockaiUIMessage = UIMessage<{ threadId: string; totalCreditsSettled?: number }, JockaiDataParts>;
```

`src/components/chat/job-progress-card.tsx`: any part with `part.type === "data-job-handle"` binds
`useRealtimeStream(wrapperProgressStream, part.data.runId, { accessToken: part.data.publicAccessToken, throttleInMs: 250 })`
and wires Stop/Steer through
`useInputStreamSend(wrapperControlInput, part.data.runId, { accessToken: part.data.publicAccessToken })`.
Streams replay across reconnects, so a reload restores persisted `data-job-handle` parts and
reconnects to active runs.

## 5. Generative media adapter layer

Both models sit behind a typed `MediaProviderRouter` (`src/lib/ai/providers/router.ts`):
capability-aware routing captures price arbitrage on draft renders while keeping official-only
capabilities (NB3 layer decomposition, 1080p HappyWan).

### 5.1 Google Nano Banana 3 (`gemini-nano-banana-3`)

Claims: launched 2026-12-08; paid Gemini API tiers only (no free quota); SynthID + C2PA on every
output; up to 131,072 input / 65,536 output tokens; up to 14 reference images; aspect ratios 1:1,
1:4, 4:1, 1:8, 8:1, 2:3, 3:2, 3:4, 4:3, 4:5, 5:4, 9:16, 16:9, 21:9, auto (Replicate exposes a
10-ratio subset). No function calling, context caching or structured JSON output — tool
orchestration stays in `gemini-4-hydrogen` / `gemini-4-neon`, which dispatch image jobs to NB3.

- **Standard generation & multi-turn edit** — official `@google/genai@^3.8.0`
  (`ai.interactions.create`) or Kie.ai (cost-optimized). Google Standard ($30/1M image output
  tokens): 1K (1,120 tok) $0.0336; 2K (1,680) $0.0504; 4K (3,780) $0.1134; 8K (11,340) $0.3402.
  Kie.ai: $0.0200 / $0.0300 / $0.0450 / $0.0900. Pin `httpOptions: { apiVersion: "v1beta",
  timeout: 300_000 }`. `image_size` uses uppercase K ("1K"…"8K"). Pass `previous_interaction_id`
  for stateful multi-turn edits (Google only).
- **Native RGBA transparency** — `response_format: { type: "image", background: "transparent",
  mime_type: "image/png", image_size: "2K" }`. `background: "transparent"` + `image/jpeg` → HTTP
  400. Strip "white background"/"checkerboard" phrases; zero out alpha < 16 via Sharp.
- **3–6 layer decomposition** — `generation_config: { thinking_level: "high" }`,
  `response_format: { type: "image", mime_type: "image/png", aspect_ratio, image_size: "2K" }`;
  $0.0504 per 2K layer ($0.0252 Batch). Leave `background` unset/"auto" (forcing transparent
  strips Layer 0 opacity). Extract layers from `interaction.steps` where
  `step.type === "model_output"` and `block.type === "image"`.
- **Editable layered SVG** — `response_modalities: ["text", "image"]`,
  `generation_config: { image_config: { task: "svg_layering" }, thinking_level: "medium" | "high" }`.
  Text ($7.50/1M) + image ($30/1M) output rates. Single-turn only (no `previous_interaction_id`),
  no external tools, 300 s client timeout.
- **Hard-mask pixel-locked editing** — base and mask images in `input` with
  `annotations: [{ type: "image_metadata", reference_type: "base_image" }]` and
  `reference_type: "mask"`. Base >=512×512 and <=2K (~4 MP, max 8:1); mask needs >=1 white pixel
  (>127 editable, <=127 locked); EXIF-transpose phone photos first.
- **Overnight campaign Batch API** — −50%: 1K $0.0168, 2K $0.0252, 4K $0.0567, 8K $0.1701. Use for
  "Fill Monthly Schedule" campaigns >24 h ahead; never for synchronous chat. Avoid fal.ai for NB3
  except emergency failover (+17.65% markup: $0.0395 1K / $0.4002 8K).

```ts
// src/lib/ai/providers/nano-banana-3.ts — spec's canonical wrapper (unverified field names)
import { GoogleGenAI } from "@google/genai";

export const nb3Client = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY!,
  httpOptions: { apiVersion: "v1beta", timeout: 300_000 },
});

export interface NB3GenerateOptions {
  prompt: string;
  aspectRatio: "1:1" | "4:5" | "3:4" | "9:16" | "16:9" | "2:3" | "3:2" | "21:9";
  imageSize: "1K" | "2K" | "4K" | "8K";
  mode: "standard" | "transparent" | "layer_decomposition" | "svg_layering";
  thinkingLevel?: "minimal" | "medium" | "high";
  previousInteractionId?: string;
  referenceImagesBase64?: Array<{ mimeType: "image/png" | "image/jpeg"; data: string }>;
}

export async function invokeNanoBanana3(opts: NB3GenerateOptions) {
  const isSvg = opts.mode === "svg_layering";
  const isTransparent = opts.mode === "transparent";
  const isLayers = opts.mode === "layer_decomposition";
  if (isSvg && opts.previousInteractionId) {
    throw new Error("svg_layering is strictly single-turn; omit previousInteractionId.");
  }
  const sanitizedPrompt = isTransparent
    ? opts.prompt.replace(/\b(white|solid|checkerboard)\s+background\b/gi, "").trim()
    : opts.prompt;
  const inputParts: Array<Record<string, unknown>> = [];
  for (const ref of opts.referenceImagesBase64 ?? []) {
    inputParts.push({ type: "image", mime_type: ref.mimeType, data: ref.data });
  }
  inputParts.push({ type: "text", text: sanitizedPrompt });
  const interaction = await nb3Client.interactions.create({
    model: "gemini-nano-banana-3",
    input: inputParts.length === 1 ? sanitizedPrompt : inputParts,
    ...(opts.previousInteractionId && !isSvg ? { previous_interaction_id: opts.previousInteractionId } : {}),
    ...(isSvg ? { response_modalities: ["text", "image"] } : {}),
    generation_config: {
      thinking_level: opts.thinkingLevel ?? (isLayers ? "high" : "medium"),
      ...(isSvg ? { image_config: { task: "svg_layering" } } : {}),
    },
    response_format: {
      type: "image",
      aspect_ratio: opts.aspectRatio,
      image_size: opts.imageSize,
      mime_type: isTransparent || isLayers ? "image/png" : "image/jpeg",
      ...(isTransparent ? { background: "transparent" } : {}),
    },
  } as any);
  const outputs: Array<{ mimeType: string; base64: string }> = [];
  for (const step of (interaction as any).steps ?? []) {
    if (step.type !== "model_output") continue;
    for (const block of step.content ?? []) {
      if (block.type === "image" && block.data) outputs.push({ mimeType: block.mime_type ?? "image/png", base64: block.data });
    }
  }
  return { interactionId: interaction.id, outputs };
}
```

### 5.2 Alibaba HappyWan (`happywan`, `happywan-prime`)

Claims: launched commercially 2026-12-07/08 by Alibaba (consolidating Tongyi Wanxiang Wan and
HappyHorse); closed weights, cloud API only; continuous 2–45 s clips at 24 fps with native
synchronized audio (dialogue, music, SFX, on-screen text, 30+ languages); conditioned on up to 70
references (50 images, 10 videos, 10 audio clips). Pre-launch it topped the Higgsfield Video Arena
as "Black Falcon" (Elo 1194 ± 15, 35,517 rounds); reviewers rated its raw look below Seedance 2.5.

Editions (same creative contract): `happywan` (Standard: 1–5 parallel base concurrency; $0.05/s
480p, $0.10/s 720p, $0.20/s 1080p) and `happywan-prime` (Fast: 1–10 base parallel + floating;
Singapore tariff $0.068/s output / $0.0408/s input at 480p, $0.14/$0.084 at 720p, $0.28/$0.168 at
1080p). fal.ai's five HappyWan endpoints output up to 720p; DashScope, Kie.ai, each::labs and
WaveSpeedAI deliver 1080p. Route 1080p finals to Model Studio or Kie.ai; 480p/720p drafts to Kie.ai
or fal.ai; optional directional extensions (forward | backward | both) to WaveSpeedAI.

- **Alibaba Cloud Model Studio (primary official 1080p)** — `POST
  https://{WorkspaceId}.{region}.maas.aliyuncs.com/api/v1/services/aigc/video-generation/video-synthesis`
  (`happywan`, `happywan-prime`). Bearer API key + mandatory `X-DashScope-Async: enable`; poll `GET
  /api/v1/tasks/{task_id}`; up to 1080p. Regions: US-Virginia, Frankfurt, Singapore, Tokyo,
  Beijing, HK. Legacy `dashscope-intl.aliyuncs.com` unsupported. `task_id` and `video_url` expire
  after 24 h — mirror to R2 immediately. Queue cap 500 concurrent tasks.
- **Kie.ai Unified Task API (cost-parity 1080p)** — `POST https://api.kie.ai/api/v1/jobs/createTask`
  (`happywan/video`, `happywan/video-prime`). `Authorization: Bearer $KIE_API_KEY`; async polling;
  resolutions uppercase "480P"/"720P"/"1080P". $0.05/s 480P, $0.10/s 720P, $0.20/s 1080P (~10%
  lower on bulk credits). `return_last_frame: true` (lastFrameUrl JPEG) for shot chaining.
- **fal.ai Queue + Webhook API (720p draft / failover)** — routes
  `alibaba/happy-wan/{text-to-video, image-to-video, reference-to-video, edit-video, extend-video}`
  and `/prime/*`. `@fal-ai/client` `fal.queue.submit(endpoint, { input, webhookUrl })`. Ed25519 JWKS
  webhook signatures (not HMAC). Up to 720p. 50% launch discount through 2026-12-14. Webhook URL
  must not 3xx (permanent failure); retries up to 31×.
- **WaveSpeedAI (directional extend)** —
  `alibaba/happywan/{text-to-video, image-to-video, reference-to-video, video-edit, video-extend}`;
  async job + polling/webhook; up to 1080p; `direction: "forward" | "backward" | "both"`. Standard
  from $0.0475/s (480p), Prime $0.0665/s (480p).

Five invariants enforced in `src/lib/ai/providers/happywan.ts` before any request:

1. **Keyframe/reference mutual exclusion** — never combine `first_frame_url`/`last_frame_url` with
   `reference_image_urls`, `reference_video_urls` or `reference_audio_urls`.
2. **Indexed references and file bounds** — strict 1-based upload order (Image1, Video1, Audio1)
   in a prompt capped at 20,000 chars (Kie.ai 20,000; Model Studio 25,000; no prompt rewriting).
   <=50 images (240–8000 px, <=30 MB; flatten transparent PNGs onto neutral backgrounds), <=10
   videos (2–45 s each, <=45 s combined, <=100 MB MP4/MOV), <=10 audio clips (<=45 s combined,
   <=15 MB MP3/WAV, with at least one image or video reference).
3. **Edit/extend rules + FFmpeg stitching** — both require a clip in `reference_video_urls`,
   `aspect_ratio: "adaptive"`, combined input+output <=90 s; edit also requires `duration: -1`
   (or omitted on fal). Extend returns only the continuation, so the FFmpeg worker concatenates
   source + extension before saving.
4. **Meter input-plus-output seconds upfront** — reference images/audio are free; every
   reference video, edit or extend bills `output_duration + total_reference_video_duration` at the
   tier rate (Prime input video at 60% of Prime output rate on DashScope and fal). FFprobe every
   reference video before reserving credits.
5. **Mirror deliverables to R2 immediately** — fetch the MP4 and persist to
   `https://media.jockai.ai/{orgId}/{jobId}/...` inside the same durable task.

```ts
// src/lib/ai/providers/happywan.ts — spec's validator
import { z } from "zod";

export const HappyWanRequestSchema = z
  .object({
    tier: z.enum(["standard", "prime"]).default("standard"),
    taskType: z.enum(["text_to_video", "image_to_video", "reference_to_video", "edit", "extend"]),
    prompt: z.string().min(1).max(20000),
    resolution: z.enum(["480P", "720P", "1080P"]).default("1080P"),
    aspectRatio: z.enum(["adaptive", "21:9", "16:9", "4:3", "1:1", "3:4", "9:16"]).default("9:16"),
    duration: z.union([z.literal(-1), z.number().int().min(2).max(45)]).default(15),
    audio: z.boolean().default(true),
    firstFrameUrl: z.string().url().optional(),
    lastFrameUrl: z.string().url().optional(),
    referenceImageUrls: z.array(z.string().url()).max(50).optional(),
    referenceVideoUrls: z.array(z.string().url()).max(10).optional(),
    referenceAudioUrls: z.array(z.string().url()).max(10).optional(),
    returnLastFrame: z.boolean().default(false),
  })
  .superRefine((data, ctx) => {
    const hasKeyframes = Boolean(data.firstFrameUrl || data.lastFrameUrl);
    const hasRefs = Boolean(
      data.referenceImageUrls?.length || data.referenceVideoUrls?.length || data.referenceAudioUrls?.length,
    );
    if (hasKeyframes && hasRefs) ctx.addIssue({ code: "custom", message: "HappyWan forbids mixing first/last frame URLs with reference_*_urls." });
    if ((data.taskType === "edit" || data.taskType === "extend") && data.aspectRatio !== "adaptive")
      ctx.addIssue({ code: "custom", message: "edit and extend modes require aspectRatio='adaptive'." });
    if (data.taskType === "edit" && data.duration !== -1)
      ctx.addIssue({ code: "custom", message: "edit mode requires duration=-1 (auto match source)." });
    if ((data.taskType === "edit" || data.taskType === "extend") && !data.referenceVideoUrls?.length)
      ctx.addIssue({ code: "custom", message: "edit and extend modes require at least 1 referenceVideoUrl." });
  });
```

## 6. Self-correcting orchestration wrappers ("see, analyze, iterate until perfect")

A durable Trigger.dev v4 harness inspects generated assets visually and audibly, diagnoses
social-media defects and iterates until quality thresholds clear. Two pitfalls: uncalibrated VLM
judges (an Oct 2026 EMNLP study, VIABLE: best judge 52.6% single-failure diagnostic accuracy, 94.2%
self-preference; tool-based evidence + fine-grained taxonomy lifted human preference +15.0 pts) and
retry-tax blowups (2.5 naive 1080p retries: $7.590 per 15 s clip, $15.146 per 30 s; one 1080p
edit-video pass on 15 s: $9.07 over 45 billed seconds).

Each media tool dispatches one of `image-perfection-loop.ts`, `carousel-factory.ts`,
`video-perfection-loop.ts`, governed by five stages:

1. **Intent enrichment & brand-lock compiler** — `gemini-4-hydrogen` compiles prompt, dropdowns,
   Brand Kit (#HEX, fonts, reference indices) and platform constraints into a production brief; for
   HappyWan it specifies synchronized dialogue, ambient foley, tempo and beat-cut cues.
2. **Keyframe-first progressive-resolution drafts** — images/carousels draft at NB3 1K
   (`thinking_level: "medium"`); carousels perfect Slide 1 as the Master Visual Anchor and pass it
   into `image_input` for slides 2–N. Videos: generate and approve the Start Frame (optional End
   Frame / character turnaround) in NB3 at 2K (~$0.05/frame), then a 480p HappyWan draft ($0.05/s)
   to verify motion, camera and audio sync before authorizing 1080p.
3. **Deterministic preflight + multimodal VLM critique** — Sharp/FFprobe telemetry first: pixel
   dimensions, aspect-ratio delta, file size, luminance/contrast, color-histogram distance to the
   workspace #HEX swatches, alpha-edge bleed, integrated loudness (LUFS), clipping peaks,
   codec/fps. Then the critic: image as base64, video via `ai.files.upload()` URI so Gemini 4
   evaluates frames and audio. `gemini-4-hydrogen` on drafts ($0.00825/image, $0.01800 per 15 s
   video); `gemini-4-neon` for the final gate ($0.01650 / $0.03600). Five pillars: realism &
   artifact freedom, brand & identity fidelity, scroll-stop composition, platform safe-zone
   clearance (IG 3:4 grid crop; 9:16 top 14% / bottom 35%), native audio-visual sync.
4. **Anti-oscillation refinement & best-so-far retention** — every candidate, telemetry block and
   score persists to `generation_attempts`; `bestAttempt = argmax(weightedScore)` monotonically.
   `TARGETED_EDIT` for localized image defects → NB3 multi-turn edit (`previous_interaction_id`)
   or hard-mask edit, not regeneration. Videos never run automated 1080p edit-video loops: motion
   or audio defects trigger a refined 480p re-generation (max 2 drafts), then the winning prompt +
   locked NB3 keyframes promote to one 1080p render verified by one `gemini-4-neon` gate.
   Termination: (a) `weightedScore >=` threshold (88 Perfection / 92 Max Studio) with zero critical
   defects; (b) hard cap (3 drafts for images; 2 drafts + 1 final for video); (c) oscillation /
   diminishing returns (scoreDelta < 3 across two consecutive attempts); (d) user Stop via Trigger
   Input Stream; (e) the credit reservation ceiling is reached.
5. **Deterministic platform transcoding & R2 promotion** — Sharp (exact platform pixel targets,
   sRGB JPEG <=8 MB) or FFmpeg on medium-2x / large-1x (H.264 High, progressive, closed GOP, 4:2:0,
   `-movflags +faststart`, AAC-LC 48 kHz, `loudnorm=I=-14:TP=-1.5:LRA=11`). Upload to
   `media.jockai.ai`, settle exact micro-credits (refund the unused hold), emit the terminal
   completed chunk.

```ts
// src/lib/ai/rubrics/critique-schema.ts — flat schema for Gemini 4 (no minItems/maxItems/min/max)
import { z } from "zod";

export const MediaCritiqueZod = z.object({
  overallScore: z.number(), // 0-100 weighted integer (prompt + Zod post-check)
  realismScore: z.number(),
  brandFidelityScore: z.number(),
  socialHookScore: z.number(),
  safeZoneScore: z.number(),
  audioSyncScore: z.number().nullable(), // null for static images
  criticalDefects: z.array(z.string()), // e.g. ["garbled_text", "anatomy_hand", "safe_zone_overlap"]
  verdict: z.enum(["APPROVE", "TARGETED_EDIT", "REGENERATE"]),
  editInstruction: z.string(),
  revisedPrompt: z.string(),
  reasoningSummary: z.string(),
});

// Never pass temperature, top_p, top_k, or thinking_level="minimal".
export async function runMultimodalCritique(params: {
  ai: any;
  model: "gemini-4-hydrogen" | "gemini-4-neon";
  mediaPart: { type: "image"; mime_type: string; data: string } | { type: "video"; uri: string; mime_type: string };
  rubricPrompt: string;
  jsonSchema: Record<string, unknown>;
}) {
  const interaction = await params.ai.interactions.create({
    model: params.model,
    input: [params.mediaPart, { type: "text", text: params.rubricPrompt }],
    generation_config: { thinking_level: params.model === "gemini-4-neon" ? "high" : "medium" },
    response_format: { type: "text", mime_type: "application/json", schema: params.jsonSchema },
  });
  const textOut =
    interaction.output_text ?? interaction.steps?.at(-1)?.content?.find((c: any) => c.type === "text")?.text;
  return MediaCritiqueZod.parse(JSON.parse(textOut));
}
```

## 7. Cost engineering

Budget at post-promo list tariffs: `gemini-4-hydrogen` $1.50/$7.50 per 1M tokens, `gemini-4-neon`
$3.00/$15.00 (ignore the 50% AI Studio promo ending 2026-12-31); NB3 $0.0336 1K / $0.0504 2K /
$0.1134 4K; HappyWan Standard $0.05/s 480p / $0.20/s 1080p. The critic adds negligible overhead
(<0.6% of a 1080p render). Router policy: monthly-schedule image batches → Gemini Batch API (−50%);
standard synchronous 1K/2K drafts → Kie.ai when Interactions-only features are not needed; Google
v1beta Interactions for layer decomposition, `svg_layering`, hard masks, multi-turn edits; avoid
fal.ai for NB3 unless primary routes fail.

## 8. Instagram carousel engine

6–10 slides is the engagement sweet spot. Dual-track `trigger/carousel-factory.ts`:

- **Track A — hybrid programmatic compositor (default for educational/branded/listicle)** —
  `gemini-4-hydrogen` compiles a `CarouselBlueprint` JSON (hook on Slide 1, single-idea body slides
  2…N−1, closing CTA, background directions, one of three typographic hierarchies: Oversized
  Grotesk, Editorial Serif Authority, Single-Family Variable Weight). NB3 generates clean
  backgrounds or transparent RGBA cutouts without baked copy, chaining Slide 1 via `image_input`.
  Satori + Sharp load workspace .ttf/.woff buffers into memory (Satori cannot query system/Google
  fonts at runtime), render JSX onto 1080×1350 (4:5) with logos, swipe indicators and scrims, and
  encode progressive sRGB JPEGs (<=8 MB). Advanced layouts / panoramic split slides (3240×1350 master
  sliced into three 1080×1350 tiles) fall back to a Playwright worker screenshotting 432×540 HTML at
  2.5× before Sharp export. Fixing a headline typo re-renders in <250 ms for $0 AI cost.
- **Track B — NB3 layered SVG / multi-layer (art-directed posters)** — `task: "svg_layering"`
  (editable `image/svg+xml` with semantic `<g>` groups and live `<text>`) or 3–6 layer
  decomposition (opaque Layer 0 + pixel-registered RGBA layers). The Studio exposes editable SVG
  `<text>` and layer visibility toggles before Sharp rasterizes 1080×1350 sRGB JPEGs.
- **Deck-coherence critique** — one `gemini-4-neon` pass over a contact sheet of the whole deck:
  narrative arc, thumbnail legibility, color balance, safe zones.

Meta Graph API (v26.0/v27.0) guards, enforced in the Studio and
`src/lib/social/adapters/instagram.ts`:

- **Aspect ratio** — app accepts 1.91:1 to 3:4 (1080×1440); the profile grid crops to ~3:4
  (1013×1350). The API requires 4:5 (1080×1350) to 1.91:1; 3:4 returns Error 36003. Lock
  auto-scheduled carousels to 4:5; render a toggleable 3:4 profile-grid safe zone (~67 px cropped
  left/right + 10% top/bottom margin) on Slide 1; restrict 3:4 to the Manual Mobile Export Kit.
- **Slide count** — app allows 20; API reports a 2–10 child cap (error 100 / subcode 2207028),
  though some late-2026 guides note partial 20-item expansion. Default auto-scheduled carousels to
  2–10; for 11–20 offer Auto-Split into two scheduled 10-slide carousels (Part 1/Part 2) or a
  Mobile Export Kit (numbered ZIP + caption).
- **Format & size** — API: JPEG only (no PNG/WebP/MPO/JPS), sRGB, max 8 MB, 320–1440 px wide,
  uniform aspect ratio across slides; Reels cannot sit inside carousels. Export pipeline flattens
  alpha, converts to sRGB, resizes to 1080×1350, compresses progressive JPEG under 7.5 MB; reject
  mixed ratios.
- **AI disclosure** — `is_ai_generated: true` on the parent carousel container ONLY (on children
  it errors): `POST /{ig-id}/media?media_type=CAROUSEL`, never on `is_carousel_item=true`.
- **Container lifecycle & quota** — containers expire after 24 h; 100 API posts / 24 h (carousel
  = 1; 400 containers / 24 h; Meta's guide still prints 50 in one place — always read `GET
  /{ig-id}/content_publishing_limit` live). Never create containers when scheduling ahead: create
  children, poll until all FINISHED, create the parent, call `/media_publish` just-in-time.

## 9. Monthly schedule and multi-platform publishing

`/calendar` (also a drawer in chat): Month Grid, Week Timeline, Publishing Queue, Instagram 3:4
Profile Grid Preview (top 12–18 tiles). Drag-and-drop date changes (`@dnd-kit/core`), workspace
IANA timezone, per-platform readiness badges, "Fill My Month" batch generation (one chat request
drafts 15–30 posts across IG, TikTok, YouTube Shorts, LinkedIn and X, schedules overnight NB3 Batch
rendering, populates draft cards for bulk approval).

Postgres-first sweeper (Trigger.dev Cloud enforces a 14-day max TTL on queued runs, and calendars
change constantly, so no `delay: "28d"` runs):

1. PostgreSQL is the only schedule source of truth: `scheduled_posts.status` (DRAFT | SCHEDULED |
   CLAIMED | PUBLISHING | PUBLISHED | FAILED | NEEDS_REAUTH), indexed `scheduled_for_utc`,
   `workspace_timezone`, optimistic-lock `version` (incremented on every drag/edit), deterministic
   idempotency key.
2. Every 60 s a declarative `schedules.task` (`trigger/schedule-sweeper.ts`, `cron: "* * * * *"`,
   `ttl: "55s"`) runs the claim query below, plus a recovery query resetting CLAIMED rows older than
   10 minutes without an active run.
3. Fan out with `publishPostTask.batchTrigger(...)` keyed `pub:${post.id}:v${post.version}` on
   per-`social_account_id` concurrency-1 queues (TikTok 6 req/min per token; Meta burst rules).
   `publishPostTask` checks token freshness and live quotas, uploads just-in-time, publishes, and
   writes `published_platform_post_id` and `published_permalink`.

```sql
UPDATE scheduled_posts
SET status = 'CLAIMED', claimed_at = NOW(), updated_at = NOW()
WHERE id IN (
  SELECT id FROM scheduled_posts
  WHERE status = 'SCHEDULED'
    AND scheduled_for_utc <= NOW() + INTERVAL '2 minutes'
  ORDER BY scheduled_for_utc ASC
  LIMIT 50
  FOR UPDATE SKIP LOCKED
)
RETURNING id, organization_id, social_account_id, scheduled_for_utc, version;
```

Dual-track adapters behind one `SocialPublisherAdapter` (flag `SOCIAL_BRIDGE_ENABLED`): Track 1
native adapters in `src/lib/social/adapters/native/*` (zero per-post markup once Jockai's apps pass
review); Track 2 Day-1 audited bridge in `src/lib/social/adapters/bridge/*` via Outstand ($19/mo
incl. 3,000 posts, then $0.007/post with Managed Keys) or self-hosted MIT Postiz (avoid Ayrshare's
$149–$599+/mo per-profile pricing).

Platform claims (Dec 2026):

- **Instagram** — Graph API v26.0/v27.0 via Business Login for Instagram (`graph.instagram.com`,
  no Facebook Page); scopes `instagram_business_basic`, `instagram_business_content_publish`.
  60-day long-lived token (`grant_type=ig_exchange_token`), refreshed via `ig_refresh_token`.
  3-step container flow (POST `/{id}/media` → poll `status_code=FINISHED` → POST
  `/{id}/media_publish`). Feed/carousel JPEG <=8 MB sRGB, 4:5–1.91:1; Reels 9:16 H.264 MP4
  faststart <=300 MB (3–15 min). Oct 2026 caption add-ons (polls/comment prompts) and Story
  captions. 100 posts/24 h, 400 containers/24 h; Business/Creator accounts only; avoid
  `product_tags` in MVP (Meta HTTP 500 bug, Sep 2026).
- **TikTok** — Content Posting API v2 (`open.tiktokapis.com`); scopes `video.publish` (Direct Post)
  and `video.upload` (inbox drafts). 2-hour access / 180-day refresh token per TikTok's 2026-11-05
  docs (older guides: 24 h / 365 d); save the rotated `refresh_token` atomically on every refresh.
  Video: `POST /v2/post/publish/video/init/` (`PULL_FROM_URL` on a verified domain or
  `FILE_UPLOAD` in 5–64 MB chunks, final <=128 MB, MP4 H.264, 3 s–10 min). Photo carousel: `POST
  /v2/post/publish/content/init/` (`media_type: "PHOTO"`, up to 35 images, `PULL_FROM_URL` only from
  verified `media.jockai.ai`, JPEG/WebP only — PNG fails `file_format_check_failed`). 6 init
  req/min per token (poll status >=10 s); ~15 Direct Posts/day per creator; max 5 pending inbox
  drafts/24 h. Unaudited apps forced `SELF_ONLY` (5 users/24 h). Mandatory UX: fresh
  `creator_info`, un-defaulted privacy selector, off-by-default interaction and commercial toggles,
  `is_aigc: true`, explicit consent.
- **YouTube & Shorts** — Data API v3 `videos.insert`, scope `youtube.upload`. Short-lived access +
  persistent refresh token. Resumable upload (POST `?uploadType=resumable` → PUT chunks in 256 KB
  multiples → handle HTTP 308). Any 9:16 or 1:1 video <=180 s auto-classifies as a Short; H.264
  High MP4 faststart, AAC-LC 48 kHz, −14 LUFS. Dedicated 100 uploads/day bucket per project
  (separate from the 10,000-unit pool since June 2026); unverified projects no longer forced private
  (2026-11-02). Skip `thumbnails.set` on API Shorts; refresh/delete stored metadata after 30 days.
- **LinkedIn** — Posts API (`POST https://api.linkedin.com/rest/posts`, replaces `ugcPosts`);
  scopes `openid`, `profile`, `w_member_social` (self-serve), `w_organization_social` (vetted
  Community Management API). 60-day access token, no programmatic refresh for standard apps;
  changing scopes invalidates member tokens. Headers `Linkedin-Version: YYYYMM` (env-pinned;
  versions sunset yearly, e.g. 202511 sunset 2026-11-16) and `X-Restli-Protocol-Version: 2.0.0`.
  Two-step media upload → `urn:li:image` / `urn:li:video` / `urn:li:document` (PDF carousels or
  2–20 images). Escape reserved "little text" characters: `| { } @ [ ] ( ) < > # \ * _ ~`.
  No draft state (`lifecycleState: "PUBLISHED"`). Email members on day 50 and 57 to re-auth.
- **X** — API v2 (`api.x.com/2/tweets`, `/2/media/upload/*`); OAuth 2.0 PKCE scopes `tweet.read`,
  `tweet.write`, `users.read`, `media.write`, `offline.access`. 2-hour access token + refresh via
  `offline.access`. Images <=5 MB: single-shot `POST /2/media/upload`. Video: `POST
  /2/media/upload/initialize` (JSON) → `POST /2/media/upload/{id}/append` (4 MB chunks) → `POST
  /2/media/upload/{id}/finalize` → `GET /2/media/upload?command=STATUS&media_id=...`; `media_id`
  expires in 24 h. 100 posts/15 min per user, 10,000/24 h per app. Pay-per-use credits
  ($0.015/post, $0.200 with URL; upload bytes unbilled as of Oct 2026). Never call v1.1 or
  `command=INIT`.

`trigger/token-refresher.ts` runs every 30 minutes: refresh tokens expiring within 45 minutes
(2-hour platforms) or 7 days (60-day Instagram), under PostgreSQL row locks so workers never race on
TikTok's rotated refresh token. LinkedIn (no refresh token): re-auth emails on day 50 and day 57.

## 10. Database, ledger and unit economics

Drizzle ORM on Neon: `drizzle-kit generate`/`migrate` against unpooled `DIRECT_URL`; stateless
Next.js reads via `drizzle-orm/neon-http` on the `-pooler` URL; transactional routes and Trigger.dev
workers via `drizzle-orm/node-postgres` `pg.Pool`, detached across long waits via Trigger.dev v4
`locals` middleware. Better Auth >=1.7.7 (Drizzle adapter + Organization plugin) keeps `user`,
`session`, `account`, `organization`, `member` in Jockai's own database. Every tenant-owned table
leads its indexes with `organization_id`. Full schema: `src/lib/db/schema.ts` (implemented).

Ledger: Stripe removed legacy Usage Records (2025-03-31.basil) for Billing Meters and acquired
Metronome (Jan 2026). Meters settle at invoice time and cannot stop negative balances mid-run, so
Jockai keeps a PostgreSQL double-entry BIGINT micro-credit ledger with Stripe Subscriptions and
one-click top-up Checkout:

1. **Reserve worst case** — `reserveCredits(orgId, worstCaseMicroCredits, idempotencyKey)` locks
   the account row, checks `available >= worstCase`, moves it to `held`, writes a RESERVE row.
2. **Settle exact consumption** — `settleReservation(reservationId, actualMicroCredits)` clears
   the hold, returns `reserved − actual` to available, writes a deduplicated SETTLE row
   (at-least-once retries are no-ops).
3. **Release on failure** — any unrecoverable provider error or pre-flight safety rejection calls
   `releaseReservation(reservationId)`, restoring the full hold.

Pricing model (claims): ~$0.045 retail per credit ($0.0483 Creator, $0.0439 Pro, $0.0383 Agency)
vs ~$0.0145/credit blended progressive-wrapper COGS + $1.50/month fixed per-tenant overhead →
70.8%–73.3% gross margin at 75% utilization, 61.4%–65.1% at 100%. Free trial: 25 credits, gated
from 1080p HappyWan until card verification (max trial burn ~$0.51 per signup).

## 11. Security, compliance, observability

- **Next.js defense in depth + CSP nonces** — auth and workspace RBAC in `src/lib/dal/*`
  (`import 'server-only'`) on every Server Action, Route Handler and RSC query. `proxy.ts`: fresh
  128-bit nonce per request via `x-nonce`; strict CSP (`script-src 'self' 'nonce-${nonce}'
  'strict-dynamic'`, no `'unsafe-inline'`; `img-src`/`media-src` allow `https://media.jockai.ai`,
  `data:`, `blob:`; `connect-src` allows Trigger.dev Realtime and Stripe). Better Auth cookies
  `httpOnly`, `secure`, `sameSite: "lax"` (never localStorage); WebAuthn/Passkeys + Fetch Metadata
  first-login CSRF protection; rate limiter backed by PostgreSQL or Redis, not in-memory (single
  trusted proxy header for client IP).
- **AES-256-GCM OAuth vault** — `crypto.createCipheriv("aes-256-gcm", masterKey, random12ByteIv)`,
  framing `v1:<iv>:<authTag>:<ciphertext>`; decrypt only inside Trigger.dev worker memory; never in
  prompts, logs or DTOs.
- **fal.ai Ed25519 JWKS webhooks** — read raw bytes (`await req.arrayBuffer()`); headers
  `X-Fal-Webhook-Request-Id`, `-User-Id`, `-Timestamp`, `-Signature`; reject skew > ±300 s; cache
  `https://rest.fal.ai/.well-known/jwks.json` 24 h; message
  `${requestId}\n${userId}\n${timestamp}\n${sha256Hex(rawBody)}`; hex signature via
  `crypto.verify(null, message, publicKey, signature)`. (Implemented: `src/lib/webhooks/verify-fal.ts`.)
- **Moderation & disclosure** — screen every prompt and uploaded reference through OpenAI's free
  multimodal `omni-moderation-latest` before paid jobs; preserve SynthID/C2PA where transforms
  allow; default `is_ai_generated: true` (IG carousel parent) and `is_aigc: true` (TikTok); render
  TikTok's mandatory export review dialog before Direct Post.
- **Telemetry & reconciliation** — register `@ai-sdk/otel` globally; tag every Trigger.dev task
  `[orgId, assetType, provider]`; nightly reconciliation of
  `sum(generation_attempts.upstream_cost_usd_micros)` vs settled micro-credits, flagging tariff
  changes or retry ratios above 2.2×.

## 12. Environment variables

- **Core app & security** — `NEXT_PUBLIC_APP_URL=https://jockai.ai`, `BETTER_AUTH_SECRET`,
  `BETTER_AUTH_URL=https://jockai.ai`, `OAUTH_TOKEN_ENC_KEY` (32-byte hex), `GOOGLE_CLIENT_ID`,
  `GOOGLE_CLIENT_SECRET`.
- **Database & storage** — `DATABASE_URL` (Neon `-pooler`), `DIRECT_URL` (unpooled),
  `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET_NAME`,
  `NEXT_PUBLIC_MEDIA_CDN_URL=https://media.jockai.ai`.
- **AI & media providers** — `GEMINI_API_KEY` (paid tier), `ALIBABA_DASHSCOPE_API_KEY`,
  `ALIBABA_WORKSPACE_ID`, `ALIBABA_REGION`, `KIE_API_KEY`, `FAL_KEY`, `WAVESPEED_API_KEY`,
  `OPENAI_API_KEY` (moderation).
- **Durable execution & billing** — `TRIGGER_SECRET_KEY`, `STRIPE_SECRET_KEY`,
  `STRIPE_WEBHOOK_SECRET`, `STRIPE_PRICE_CREATOR`, `STRIPE_PRICE_PRO`, `STRIPE_PRICE_AGENCY`,
  `STRIPE_PRICE_TOPUP_500`.
- **Social OAuth** — `META_APP_ID`, `META_APP_SECRET`, `TIKTOK_CLIENT_KEY`, `TIKTOK_CLIENT_SECRET`,
  `YOUTUBE_CLIENT_ID`, `YOUTUBE_CLIENT_SECRET`, `LINKEDIN_CLIENT_ID`, `LINKEDIN_CLIENT_SECRET`,
  `LINKEDIN_API_VERSION=202601`, `X_CLIENT_ID`, `X_CLIENT_SECRET`, `SOCIAL_BRIDGE_ENABLED`,
  `OUTSTAND_API_KEY`.

## 13. Six-phase build sequence (each phase's acceptance gate must pass before the next)

1. **Foundation, database, Better Auth, DAL, R2** — scaffold Next.js 16 (App Router, Turbopack, TS
   strict, Tailwind v4, ESM), pin sharp, install drizzle-orm, @neondatabase/serverless, pg,
   better-auth, @aws-sdk/client-s3; implement `proxy.ts` (128-bit CSP nonce), schema, Better Auth +
   Organization plugin, `src/lib/dal/*` (server-only), AES-256-GCM vault, R2 upload/mirror.
   *Gate:* `npx drizzle-kit migrate` runs cleanly on `DIRECT_URL`; unauthenticated calls to any
   Server Action or `/api/*` return 401; responses carry a per-request CSP nonce with zero
   `'unsafe-inline'` in `script-src`.
2. **Chat landing page, social dropdowns, AI SDK v7 stream** — install ai, @ai-sdk/react,
   @ai-sdk/google, @ai-sdk/otel, zod 4, zustand, shadcn chat components; build the chat-first
   landing/workspace, six cross-validated dropdown pills with live credit estimation, Studio Canvas
   shell, and `/api/chat`. *Gate:* multi-turn responses stream without scroll jump; refresh restores
   full `UIMessage[]` threads from Postgres; IG Carousel + 3:4 shows the Meta Error 36003 warning
   immediately.
3. **NB3 and HappyWan adapters + Ed25519 webhooks** — `@google/genai`, `@fal-ai/client`;
   `nano-banana-3.ts` (all modes, Kie.ai and Batch routing), `happywan.ts` (Zod invariants,
   DashScope + Kie.ai + fal.ai + WaveSpeedAI routing, FFprobe duration check, immediate R2
   archival), `/api/webhooks/fal`. *Gate:* unit tests prove `HappyWanRequestSchema` blocks mixed
   keyframes+references, non-adaptive edit/extend and >50 images; `verifyFalWebhook` rejects
   tampered payloads and timestamps >300 s old; NB3 transparent processing zeroes alpha < 16.
4. **Trigger.dev self-correcting wrappers + FFmpeg** — `@trigger.dev/sdk`, `react-hooks`, `build`
   (ffmpeg extension, fluent-ffmpeg external, locals DB-disconnect middleware); define
   `wrapperProgressStream` and `wrapperControlInput`; implement image and video perfection loops
   across all five stages incl. −14 LUFS H.264 faststart normalization. *Gate:* live chat cards show
   draft thumbnails and rubric scores; Stop aborts via Input Stream; 15 s videos follow NB3 2K
   keyframe → 480p drafts → single 1080p promote and never trigger automated 1080p edit-video.
5. **Dual-track carousel factory + Studio** — satori with bundled font buffers; Track A and Track
   B; Carousel Studio (drag reorder, zero-cost inline edit, 3:4 overlay, 11–20 Auto-Split / ZIP).
   *Gate:* a 7-slide export yields 7 uniform 1080×1350 sRGB JPEGs <8 MB; editing slide 3 text
   re-renders in <250 ms with $0 AI spend; the `gemini-4-neon` deck critique evaluates all slides
   together.
6. **Calendar, sweeper, publishers, ledger, billing** — `/calendar` (Month, Week, Queue, IG 3:4
   grid), `trigger/schedule-sweeper.ts` (`FOR UPDATE SKIP LOCKED`), `trigger/token-refresher.ts`,
   native adapters + Outstand/Postiz bridge flag, BIGINT ledger, Stripe Checkout/Webhook handlers,
   `omni-moderation-latest` preflight. *Gate:* concurrent reservation stress tests never allow
   negative balances; duplicate Stripe/fal webhooks are strict no-ops; dragging a calendar card
   increments `version` without orphaned publishes; TikTok photo carousels auto-convert PNG → JPEG
   and validate the `media.jockai.ai` prefix before submission.

## Appendix: key sources cited by the original report (titles only; no URLs were provided)

fal "Launches Alibaba's HappyWan" (PR Newswire/Morningstar); Kie.ai "HappyWan API"; Venice AI
"HappyWan API — 45s Video, Pricing & Specs"; Higgsfield "HappyWan, Formerly Black Falcon"; OmniArt
"HappyWan release status" and "HappyWan API pricing and open weights"; AIVideoWatch "Nano Banana 3
Pricing Guide (Dec 2026)"; EvoLink "Nano Banana 3 API"; Google AI Studio "Gemini Developer API
pricing" and "What's new in Gemini 4 Hydrogen"; "Gemini Interactions API Breaking Changes (2026
Sunset)"; TikTok "Content Posting API" docs; Meta "IG User Content Publishing Limit", "Instagram
Platform error codes", "IG User Media"; Trigger.dev docs ("Streaming data from tasks", "Realtime",
"Scheduled tasks", "Machines", "FFmpeg", "Max duration", "Wait for", v4 GA); AI SDK "Migrate AI SDK
6.x to 7.0", "createUIMessageStream", "Streaming Custom Data"; "Vercel's AI Elements is being
deprecated"; shadcn/ui "June 2026 - Components for Chat Interfaces"; Better Auth "Security"; fal.ai
"Webhooks"; Cloudflare R2 "Presigned URLs"; Neon "Drizzle ORM"; Next.js "How to set a Content
Security Policy"; "Next.js vulnerabilities 2026 (16.4.6)"; OpenAI "Upgrading the Moderation API";
VIABLE (EMNLP 2026) VLM-as-a-Judge benchmark; X API media upload v2 guides; LinkedIn Posts API
guides; YouTube Shorts upload requirements 2026.
