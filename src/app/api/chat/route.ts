import {
  convertToModelMessages,
  createUIMessageStream,
  createUIMessageStreamResponse,
  isStepCount,
  streamText,
  tool,
  type InferUIMessageChunk,
} from "ai";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  buildTurnAssetRegistry,
  prepareMessagesForGemini,
  stripOrphanToolCalls,
} from "@/lib/ai/attachments-server";
import {
  createGeminiProvider,
  extractGeminiError,
  getGoogleChatProviderOptions,
  recordModelFailure,
  recordModelSuccess,
  selectChatModels,
} from "@/lib/ai/gemini-router";
import { generateImageWithGemini, type ImageReferenceInput } from "@/lib/ai/generate-image";
import { ensureHttpsAssetUrl } from "@/lib/ai/media-host";
import { HAPPYWAN_ASPECT_RATIOS, submitHappyWan, type HappyWanRequestInput } from "@/lib/ai/providers/happywan";
import { getServerApiKeys, isAuthRequired } from "@/lib/ai/server-keys";
import { compactMessagesForRequest, MAX_CHAT_BODY_BYTES, MAX_CHAT_MESSAGES } from "@/lib/chat/payload";
import { clientIp, createRateLimiter } from "@/lib/http/rate-limit";
import { hasBlockingIssue, resolveComposer, validateComposer } from "@/lib/composer/constraints";
import { HOOK_LABELS, PLATFORM_SPECS, POLISH_LABELS, PUBLISH_LABELS } from "@/lib/composer/options";
import { ComposerControlStateSchema, DEFAULT_COMPOSER_STATE, type ComposerControlState } from "@/lib/composer/schema";
import type { GeneratedSlide, JockaiUIMessage } from "@/types/chat";

export const maxDuration = 60;

// Each turn can call the image model several times, so keep this tight.
export const chatRateLimiter = createRateLimiter({ limit: 12, windowMs: 60_000 });

const ChatMessageSchema = z
  .object({
    id: z.string().max(200).optional(),
    role: z.enum(["user", "assistant", "system"]),
    parts: z.array(z.object({ type: z.string().max(100) }).passthrough()).max(200),
  })
  .passthrough();

const ChatBodySchema = z.object({
  messages: z.array(ChatMessageSchema).min(1).max(MAX_CHAT_MESSAGES),
  composer: ComposerControlStateSchema.optional(),
});

function buildInstructions(composer: ComposerControlState, assetManifest: string | null): string {
  const resolved = resolveComposer(composer);
  const spec = PLATFORM_SPECS[composer.platform];
  const hookLabel = HOOK_LABELS[composer.hook];
  const polishLabel = POLISH_LABELS[composer.polish].label;
  const publishLabel = PUBLISH_LABELS[composer.publish].label;

  return [
    "You are Jockai, a chat-first autonomous social media creative director and content producer.",
    "Respond fast, concisely, and helpfully. For casual greetings or questions, reply directly in text without calling tools.",
    "When the user asks to create or modify social content, deliver concrete, publish-ready creative work.",
    "",
    "Current composer settings selected by the creator:",
    `- Platform & Format: ${spec.label} (${composer.platform}), asset kind: ${resolved.kind}`,
    `- Aspect Ratio: ${resolved.aspect}`,
    `- Image Resolution: ${composer.imageResolution}`,
    `- Video Resolution: ${composer.videoResolution}, Duration: ${composer.durationSec === -1 ? "Auto" : `${composer.durationSec}s`}`,
    resolved.kind === "carousel" ? `- Carousel Slides: ${resolved.slides}` : null,
    `- Hook Preset: ${hookLabel}`,
    `- Safe-Zone Guides: ${composer.safeZoneGuides ? "ON (keep text clear of IG 3:4 grid edges and 9:16 top 14% / bottom 35% UI occlusion)" : "OFF"}`,
    `- AI Disclosure: ${composer.aiDisclosure ? "ON" : "OFF"}`,
    `- Polish Mode: ${polishLabel}`,
    `- Publish Action: ${publishLabel}`,
    assetManifest ? `\n${assetManifest}` : null,
    "",
    "Tool usage rules:",
    "- Only call media generation tools when the user asks to generate, edit, animate, or iterate on a visual, post graphic, carousel, video, Reel, TikTok, or Short.",
    "- CRITICAL when reference images are attached (e.g. Image1): inspect the attached image(s) closely (product labels, packaging, colors, person, branding) and ALWAYS pass `referenceIds: [\"Image1\"]` to `generate_social_image` or `generate_carousel_slides` so the exact subject/product from the attachment is preserved in the output.",
    "- When the user asks for a VIDEO, clip, Reel, TikTok video, or YouTube Short, ALWAYS call `generate_social_video` (powered by Alibaba HappyWan with native synchronized audio):",
    "  * Animating an attached image -> mode=\"image_to_video\" with firstFrameRefId=\"Image1\" (optionally lastFrameRefId=\"Image2\").",
    "  * Locking multiple attached reference images -> mode=\"reference_to_video\" with referenceImageIds=[\"Image1\", \"Image2\"].",
    "  * Modifying an attached video -> mode=\"edit\" with sourceVideoRefId=\"Video1\".",
    "  * Continuing/extending an attached video -> mode=\"extend\" with sourceVideoRefId=\"Video1\".",
    "  * Pure text prompt -> mode=\"text_to_video\".",
    "- For a single still image, graphic, poster, or thumbnail, call `generate_social_image`.",
    "- For a carousel or multi-slide deck, call `generate_carousel_slides` (2 to 6 visual slides for fast response; pass `referenceIds` if matching an attached visual style or subject).",
    "- For scheduling requests with a date/time, also call `create_schedule_draft`.",
    "- Keep your final chat response crisp: hook, caption, hashtags, and next tweak ideas.",
  ]
    .filter((line): line is string => line !== null)
    .join("\n");
}

function isSubstantiveChunk(chunk: InferUIMessageChunk<JockaiUIMessage>): boolean {
  return (
    chunk.type === "text-start" ||
    chunk.type === "text-delta" ||
    chunk.type === "reasoning-start" ||
    chunk.type === "reasoning-delta" ||
    chunk.type === "tool-input-start" ||
    chunk.type === "tool-input-available" ||
    chunk.type === "tool-output-available" ||
    chunk.type === "file" ||
    chunk.type.startsWith("data-")
  );
}

async function generateSlidesInBatches(
  slides: Array<{ title: string; body: string; imagePrompt: string }>,
  opts: {
    aspectRatio: string;
    imageSize: "1K" | "2K" | "4K" | "8K";
    transparent: boolean;
    apiKey: string;
    referenceImages?: ImageReferenceInput[];
  },
): Promise<{ slides: GeneratedSlide[]; modelUsed: string }> {
  const results: GeneratedSlide[] = [];
  let modelUsed = "gemini";
  const batchSize = 2;

  for (let i = 0; i < slides.length; i += batchSize) {
    const batch = slides.slice(i, i + batchSize);
    const settled = await Promise.all(
      batch.map(async (s, offset) => {
        const img = await generateImageWithGemini({
          prompt: s.imagePrompt,
          aspectRatio: opts.aspectRatio,
          imageSize: opts.imageSize,
          transparent: opts.transparent,
          apiKey: opts.apiKey,
          referenceImages: opts.referenceImages,
        });
        modelUsed = img.modelUsed;
        return {
          index: i + offset + 1,
          title: s.title,
          body: s.body,
          imageUrl: img.dataUrl,
          mimeType: img.mimeType,
        } satisfies GeneratedSlide;
      }),
    );
    results.push(...settled);
  }

  return { slides: results, modelUsed };
}

/** Reads the body as UTF-8, stopping as soon as it exceeds maxBytes (returns null then). */
async function readBodyCapped(req: Request, maxBytes: number): Promise<string | null> {
  if (!req.body) return "";
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export async function POST(req: Request) {
  let userId: string | null = null;
  if (isAuthRequired()) {
    let session: { user?: { id: string } } | null = null;
    try {
      const { auth } = await import("@/lib/auth");
      session = await auth.api.getSession({ headers: req.headers });
    } catch {
      return Response.json({ error: "Sign-in is not configured on this server yet." }, { status: 503 });
    }
    if (!session?.user) {
      return Response.json({ error: "Unauthorized. Sign in to generate." }, { status: 401 });
    }
    userId = session.user.id;
  }

  const limit = chatRateLimiter.check(userId ? `user:${userId}` : `ip:${clientIp(req)}`);
  if (!limit.ok) {
    return Response.json(
      { error: `Too many requests. Try again in ${limit.retryAfterSec}s.` },
      { status: 429, headers: { "retry-after": String(limit.retryAfterSec) } },
    );
  }

  const declaredLength = Number(req.headers.get("content-length") ?? 0);
  if (declaredLength > MAX_CHAT_BODY_BYTES) {
    return Response.json({ error: "Request body too large." }, { status: 413 });
  }

  let rawBody: unknown;
  try {
    const text = await readBodyCapped(req, MAX_CHAT_BODY_BYTES);
    if (text === null) {
      return Response.json({ error: "Request body too large." }, { status: 413 });
    }
    rawBody = JSON.parse(text);
  } catch {
    return Response.json({ error: "Invalid JSON request body." }, { status: 400 });
  }

  const parsed = ChatBodySchema.safeParse(rawBody);
  if (!parsed.success) {
    return Response.json({ error: "Invalid chat payload.", details: parsed.error.flatten() }, { status: 400 });
  }

  const composer = parsed.data.composer ?? DEFAULT_COMPOSER_STATE;
  const issues = validateComposer(composer);
  if (hasBlockingIssue(issues)) {
    return Response.json(
      { error: issues.find((i) => i.severity === "error")?.message ?? "Invalid composer settings." },
      { status: 422 },
    );
  }

  const keys = getServerApiKeys();
  if (!keys.geminiApiKey) {
    return Response.json(
      {
        error:
          "Server API key not configured. Add GEMINI_API_KEY (or GOOGLE_GENERATIVE_AI_API_KEY) to your deployment environment variables.",
      },
      { status: 503 },
    );
  }

  const apiKey = keys.geminiApiKey;
  const google = createGeminiProvider(apiKey);
  const resolved = resolveComposer(composer);
  const spec = PLATFORM_SPECS[composer.platform];
  const messages = compactMessagesForRequest(parsed.data.messages as unknown as JockaiUIMessage[]);
  const registry = buildTurnAssetRegistry(messages);
  const geminiMessages = await prepareMessagesForGemini(messages, registry);
  const modelMessages = stripOrphanToolCalls(await convertToModelMessages(geminiMessages));
  const instructions = buildInstructions(composer, registry.formatPromptManifest());
  const tier = composer.polish === "max_studio" ? "studio" : "fast";

  const stream = createUIMessageStream<JockaiUIMessage>({
    originalMessages: messages,
    onError: (err) => extractGeminiError(err, apiKey).message,
    execute: async ({ writer }) => {
      // Keep JSON Schemas flat and minimal for universal Gemini 2.0/2.5/3/4 tool compatibility.
      const tools = {
        generate_social_image: tool({
          description:
            "Generate a new social media image OR edit/modify attached reference image(s) using Nano Banana 3.",
          inputSchema: z.object({
            title: z.string().describe("Short display title for this asset"),
            prompt: z
              .string()
              .describe("Detailed visual art direction or modification prompt including subject, lighting, composition, and safe-zone clearance"),
            referenceIds: z
              .array(z.string())
              .optional()
              .describe("Ref IDs of attached/prior images to edit or condition on (e.g. [\"Image1\"])."),
            aspectRatio: z
              .string()
              .optional()
              .describe("Aspect ratio like 4:5, 9:16, 1:1, 16:9. Defaults to the selected composer ratio."),
            kind: z.enum(["image", "video_plan"]).optional().describe("Use video_plan for a Reel/TikTok/Short keyframe"),
            caption: z.string().optional().describe("Publish-ready social caption"),
            hashtags: z.array(z.string()).optional().describe("Relevant hashtags"),
          }),
          execute: async ({ title, prompt, referenceIds, aspectRatio, kind, caption, hashtags }) => {
            try {
              const ratio = aspectRatio && aspectRatio !== "auto" ? aspectRatio : resolved.aspect;
              const explicitRefs = registry.resolveImages(referenceIds);
              // If the user explicitly attached images on this turn, ground on them automatically even if referenceIds was omitted.
              const chosenRefs = explicitRefs.length > 0 ? explicitRefs : registry.activeTurnImages;
              const referenceImages: ImageReferenceInput[] | undefined = chosenRefs.length
                ? chosenRefs.map((r) => ({ url: r.url, mimeType: r.mimeType, filename: r.filename }))
                : undefined;

              const img = await generateImageWithGemini({
                prompt: prompt.slice(0, 4000),
                aspectRatio: ratio,
                imageSize: composer.imageResolution,
                transparent: composer.model === "nb3_cutout",
                apiKey,
                referenceImages,
              });
              const assetId = `ast_${randomUUID().slice(0, 8)}`;
              writer.write({
                type: "data-generated-asset",
                data: {
                  assetId,
                  kind: kind ?? "image",
                  title: title.slice(0, 120),
                  platform: spec.label,
                  aspectRatio: ratio,
                  modelUsed: img.modelUsed,
                  caption: caption?.slice(0, 2200),
                  hashtags: hashtags?.slice(0, 30),
                  slides: [{ index: 1, title: title.slice(0, 120), imageUrl: img.dataUrl, mimeType: img.mimeType }],
                  createdAtIso: new Date().toISOString(),
                },
              });
              return {
                ok: true,
                assetId,
                modelUsed: img.modelUsed,
                aspectRatio: ratio,
                usedReferences: chosenRefs.map((r) => r.refId),
                note:
                  chosenRefs.length > 0
                    ? `Edited image using ${chosenRefs.map((r) => r.refId).join(", ")} and sent to Studio Canvas.`
                    : "Asset rendered and sent to Studio Canvas.",
              };
            } catch (err) {
              return {
                ok: false,
                error: err instanceof Error ? err.message : "Image generation failed.",
              };
            }
          },
        }),

        generate_carousel_slides: tool({
          description: "Generate a cohesive multi-slide social media carousel deck with visuals and per-slide copy.",
          inputSchema: z.object({
            title: z.string().describe("Carousel title"),
            caption: z.string().optional().describe("Post caption"),
            hashtags: z.array(z.string()).optional().describe("Relevant hashtags"),
            referenceIds: z
              .array(z.string())
              .optional()
              .describe("Optional ref IDs of attached images (e.g. [\"Image1\"]) to keep subject/style consistent across slides."),
            slides: z
              .array(
                z.object({
                  title: z.string(),
                  body: z.string(),
                  imagePrompt: z.string(),
                }),
              )
              .describe("Slides to render (between 2 and 6 slides for fast interactive generation)"),
          }),
          execute: async ({ title, caption, hashtags, referenceIds, slides }) => {
            try {
              const clampedSlides = slides.slice(0, 6);
              if (clampedSlides.length === 0) {
                return { ok: false, error: "At least one slide is required." };
              }
              const explicitRefs = registry.resolveImages(referenceIds);
              const chosenRefs = explicitRefs.length > 0 ? explicitRefs : registry.activeTurnImages;
              const referenceImages: ImageReferenceInput[] | undefined = chosenRefs.length
                ? chosenRefs.map((r) => ({ url: r.url, mimeType: r.mimeType, filename: r.filename }))
                : undefined;

              const ratio = resolved.aspect;
              const { slides: rendered, modelUsed } = await generateSlidesInBatches(clampedSlides, {
                aspectRatio: ratio,
                imageSize: composer.imageResolution === "8K" ? "2K" : composer.imageResolution,
                transparent: false,
                apiKey,
                referenceImages,
              });
              const assetId = `car_${randomUUID().slice(0, 8)}`;
              writer.write({
                type: "data-generated-asset",
                data: {
                  assetId,
                  kind: "carousel",
                  title: title.slice(0, 120),
                  platform: spec.label,
                  aspectRatio: ratio,
                  modelUsed,
                  caption: caption?.slice(0, 2200),
                  hashtags: hashtags?.slice(0, 30),
                  slides: rendered,
                  createdAtIso: new Date().toISOString(),
                },
              });
              return {
                ok: true,
                assetId,
                slideCount: rendered.length,
                modelUsed,
                aspectRatio: ratio,
                usedReferences: chosenRefs.map((r) => r.refId),
                note: "Carousel deck rendered and sent to Studio Canvas.",
              };
            } catch (err) {
              return {
                ok: false,
                error: err instanceof Error ? err.message : "Carousel generation failed.",
              };
            }
          },
        }),

        generate_social_video: tool({
          description:
            "Generate, animate, edit, or extend a real video with synchronized audio using Alibaba HappyWan on fal.ai. Supports text_to_video, image_to_video (from Image1), reference_to_video (from Image1..N), edit (from Video1), and extend (from Video1).",
          inputSchema: z.object({
            title: z.string().describe("Short display title for this video"),
            prompt: z
              .string()
              .describe(
                "Detailed cinematic video prompt including subject, motion, camera movement, lighting, dialogue/voiceover, ambient audio, and SFX cues",
              ),
            mode: z
              .enum(["text_to_video", "image_to_video", "reference_to_video", "edit", "extend"])
              .optional()
              .describe("HappyWan mode. Auto-inferred from attached images/videos if omitted."),
            firstFrameRefId: z.string().optional().describe("Image refId (e.g. \"Image1\") for image_to_video start frame."),
            lastFrameRefId: z.string().optional().describe("Optional Image refId (e.g. \"Image2\") for image_to_video end frame."),
            referenceImageIds: z.array(z.string()).optional().describe("Image refIds (e.g. [\"Image1\", \"Image2\"]) for reference_to_video."),
            sourceVideoRefId: z.string().optional().describe("Video refId (e.g. \"Video1\") for edit or extend mode."),
            aspectRatio: z
              .string()
              .optional()
              .describe("Aspect ratio: 9:16 (Reels/TikTok/Shorts), 16:9 (landscape), 1:1, 3:4, or 4:3."),
            durationSec: z
              .number()
              .optional()
              .describe("Video length in seconds (2 to 45). Default 5-10 seconds for fast interactive rendering."),
            caption: z.string().optional().describe("Publish-ready social caption"),
            hashtags: z.array(z.string()).optional().describe("Relevant hashtags"),
          }),
          execute: async ({
            title,
            prompt,
            mode,
            firstFrameRefId,
            lastFrameRefId,
            referenceImageIds,
            sourceVideoRefId,
            aspectRatio,
            durationSec,
            caption,
            hashtags,
          }) => {
            if (!keys.falKey) {
              return {
                ok: false,
                error: "HappyWan video generation requires FAL_KEY on the server.",
              };
            }

            const sourceVideo = registry.resolveVideo(sourceVideoRefId);
            const firstFrame = firstFrameRefId ? registry.get(firstFrameRefId) : undefined;
            const lastFrame = lastFrameRefId ? registry.get(lastFrameRefId) : undefined;
            const explicitRefImages = registry.resolveImages(referenceImageIds);

            // Auto-infer HappyWan taskType from explicit refs or active-turn attachments.
            let taskType: "text_to_video" | "image_to_video" | "reference_to_video" | "edit" | "extend";
            if (mode) {
              taskType = mode;
            } else if (sourceVideo) {
              taskType = /\b(extend|continue|longer|add \d+s)\b/i.test(prompt) ? "extend" : "edit";
            } else if (firstFrame || lastFrame) {
              taskType = "image_to_video";
            } else if (explicitRefImages.length > 0) {
              taskType = "reference_to_video";
            } else if (registry.activeTurnImages.length === 1) {
              taskType = "image_to_video";
            } else if (registry.activeTurnImages.length > 1) {
              taskType = "reference_to_video";
            } else {
              taskType = "text_to_video";
            }

            const allowedRatios = new Set<string>(HAPPYWAN_ASPECT_RATIOS);
            const preferredRatio =
              aspectRatio && allowedRatios.has(aspectRatio)
                ? aspectRatio
                : allowedRatios.has(resolved.aspect)
                  ? resolved.aspect
                  : resolved.kind === "video"
                    ? "9:16"
                    : "16:9";
            const safeAspect = (preferredRatio === "adaptive" ? "9:16" : preferredRatio) as
              | "21:9"
              | "16:9"
              | "4:3"
              | "1:1"
              | "3:4"
              | "9:16";

            // fal.ai HappyWan supports 480p and 720p; clamp 1080p to 720p so fal never rejects it.
            const falResolution: "480p" | "720p" = composer.videoResolution === "480p" ? "480p" : "720p";
            const rawDuration =
              typeof durationSec === "number" && Number.isFinite(durationSec)
                ? durationSec
                : composer.durationSec > 0
                  ? Math.min(composer.durationSec, 15)
                  : 8;
            const safeDuration = Math.min(45, Math.max(2, Math.round(rawDuration)));
            const tier: "standard" | "prime" =
              composer.model === "happywan_prime" || composer.polish === "max_studio" ? "prime" : "standard";

            try {
              const hostOpts = { falApiKey: keys.falKey };
              let hwInput: HappyWanRequestInput;
              const usedRefIds: string[] = [];

              if (taskType === "edit" || taskType === "extend") {
                const targetVideo = sourceVideo ?? registry.videos[0];
                if (!targetVideo) {
                  return { ok: false, error: `HappyWan ${taskType} mode requires an attached or prior video.` };
                }
                const videoUrl = await ensureHttpsAssetUrl(targetVideo, hostOpts);
                usedRefIds.push(targetVideo.refId);
                const refImages = explicitRefImages.length > 0 ? explicitRefImages : [];
                const refImageUrls = refImages.length
                  ? await Promise.all(refImages.map((img) => ensureHttpsAssetUrl(img, hostOpts)))
                  : undefined;
                usedRefIds.push(...refImages.map((img) => img.refId));
                hwInput = {
                  tier,
                  taskType,
                  prompt: prompt.slice(0, 20_000),
                  resolution: falResolution,
                  aspectRatio: "adaptive",
                  duration: taskType === "edit" ? -1 : safeDuration,
                  audio: true,
                  referenceVideoUrls: [videoUrl],
                  ...(refImageUrls?.length ? { referenceImageUrls: refImageUrls } : {}),
                };
              } else if (taskType === "image_to_video") {
                const startAsset = firstFrame?.kind === "image" ? firstFrame : registry.activeTurnImages[0] ?? registry.images[0];
                const endAsset = lastFrame?.kind === "image" ? lastFrame : undefined;
                if (!startAsset && !endAsset) {
                  return { ok: false, error: "HappyWan image_to_video requires an attached image." };
                }
                const firstFrameUrl = startAsset ? await ensureHttpsAssetUrl(startAsset, hostOpts) : undefined;
                const lastFrameUrl = endAsset ? await ensureHttpsAssetUrl(endAsset, hostOpts) : undefined;
                if (startAsset) usedRefIds.push(startAsset.refId);
                if (endAsset) usedRefIds.push(endAsset.refId);
                hwInput = {
                  tier,
                  taskType: "image_to_video",
                  prompt: prompt.slice(0, 20_000),
                  resolution: falResolution,
                  aspectRatio: safeAspect,
                  duration: safeDuration,
                  audio: true,
                  ...(firstFrameUrl ? { firstFrameUrl } : {}),
                  ...(lastFrameUrl ? { lastFrameUrl } : {}),
                };
              } else if (taskType === "reference_to_video") {
                const refs = explicitRefImages.length > 0 ? explicitRefImages : registry.activeTurnImages;
                if (refs.length === 0) {
                  return { ok: false, error: "HappyWan reference_to_video requires at least one attached image." };
                }
                const referenceImageUrls = await Promise.all(refs.slice(0, 14).map((r) => ensureHttpsAssetUrl(r, hostOpts)));
                usedRefIds.push(...refs.slice(0, 14).map((r) => r.refId));
                hwInput = {
                  tier,
                  taskType: "reference_to_video",
                  prompt: prompt.slice(0, 20_000),
                  resolution: falResolution,
                  aspectRatio: safeAspect,
                  duration: safeDuration,
                  audio: true,
                  referenceImageUrls,
                };
              } else {
                hwInput = {
                  tier,
                  taskType: "text_to_video",
                  prompt: prompt.slice(0, 20_000),
                  resolution: falResolution,
                  aspectRatio: safeAspect,
                  duration: safeDuration,
                  audio: true,
                };
              }

              const handle = await submitHappyWan(hwInput);

              // Realistic fal.ai HappyWan ETAs: Standard 720p ~3–4 min; Prime ~2–2.5 min.
              const baseEst = safeDuration <= 5 ? 180 : safeDuration <= 10 ? 225 : 270;
              const estimatedSeconds = Math.round(
                baseEst * (tier === "prime" ? 0.68 : 1) * (falResolution === "720p" ? 1.1 : 0.85),
              );
              const jobId = `vid_${randomUUID().slice(0, 8)}`;

              writer.write({
                type: "data-video-job",
                data: {
                  jobId,
                  endpoint: handle.endpoint,
                  requestId: handle.requestId,
                  title: title.slice(0, 120),
                  prompt: prompt.slice(0, 2000),
                  platform: spec.label,
                  aspectRatio: safeAspect,
                  resolution: falResolution,
                  durationSec: safeDuration,
                  tier,
                  estimatedSeconds,
                  startedAtIso: new Date().toISOString(),
                  caption: caption?.slice(0, 2200),
                  hashtags: hashtags?.slice(0, 30),
                },
              });

              return {
                ok: true,
                jobId,
                requestId: handle.requestId,
                endpoint: handle.endpoint,
                mode: taskType,
                usedReferences: usedRefIds,
                resolution: falResolution,
                durationSec: safeDuration,
                estimatedSeconds,
                note: `HappyWan ${taskType} job queued on fal.ai. A live countdown, fal.ai heartbeat, and video player are now running in the chat.`,
              };
            } catch (err) {
              return {
                ok: false,
                error: err instanceof Error ? err.message : "Failed to submit HappyWan video job.",
              };
            }
          },
        }),

        create_schedule_draft: tool({
          description: "Create a scheduled post draft card when the creator specifies a target publish time.",
          inputSchema: z.object({
            platform: z.string().describe("Target social platform name"),
            scheduledForIso: z.string().describe("ISO-8601 timestamp"),
            timezone: z.string().optional().describe("IANA timezone, e.g. America/New_York"),
          }),
          execute: async ({ platform, scheduledForIso, timezone }) => {
            const postId = `post_${randomUUID().slice(0, 8)}`;
            const tz = timezone?.trim() || "America/New_York";
            writer.write({
              type: "data-schedule-draft",
              data: { postId, platform, scheduledForIso, timezone: tz },
            });
            return { ok: true, postId, platform, scheduledForIso, timezone: tz };
          },
        }),
      };

      const candidates = selectChatModels(tier);
      let lastMessage = "No configured Gemini chat model succeeded.";

      for (const modelId of candidates) {
        let capturedErr: unknown = null;
        const result = streamText({
          model: google(modelId),
          instructions,
          messages: modelMessages,
          tools,
          stopWhen: isStepCount(4),
          maxRetries: 0,
          providerOptions: getGoogleChatProviderOptions(modelId),
        });

        const uiStream = result.toUIMessageStream<JockaiUIMessage>({
          sendStart: false,
          onError: (err) => {
            capturedErr = err;
            return extractGeminiError(err, apiKey).message;
          },
        });

        const reader = uiStream.getReader();
        const pendingFrameChunks: InferUIMessageChunk<JockaiUIMessage>[] = [];
        let emittedContent = false;

        try {
          while (true) {
            const { value, done } = await reader.read();
            if (done) break;

            if (value.type === "error") {
              const errObj = capturedErr ?? new Error(value.errorText);
              const info = recordModelFailure(modelId, errObj, apiKey);
              lastMessage = info.message;
              if (!emittedContent && info.failover) {
                throw Object.assign(new Error(info.message), { __failover: true });
              }
              writer.write({ type: "error", errorText: info.message });
              return;
            }

            if (!emittedContent) {
              if (isSubstantiveChunk(value)) {
                emittedContent = true;
                recordModelSuccess(modelId);
                for (const buffered of pendingFrameChunks) writer.write(buffered);
                pendingFrameChunks.length = 0;
                writer.write(value);
              } else {
                pendingFrameChunks.push(value);
              }
            } else {
              writer.write(value);
            }
          }

          if (emittedContent) return;
          // Flush if the stream completed cleanly with only framing chunks.
          for (const buffered of pendingFrameChunks) writer.write(buffered);
          return;
        } catch (err) {
          try {
            await reader.cancel();
          } catch {
            // ignore cancel error
          }
          if (err && typeof err === "object" && "__failover" in err) {
            continue;
          }
          const info = recordModelFailure(modelId, err, apiKey);
          lastMessage = info.message;
          if (!emittedContent && info.failover) {
            continue;
          }
          throw new Error(info.message);
        }
      }

      throw new Error(lastMessage);
    },
  });

  return createUIMessageStreamResponse({ stream });
}
