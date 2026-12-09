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
  createGeminiProvider,
  extractGeminiError,
  getGoogleChatProviderOptions,
  recordModelFailure,
  recordModelSuccess,
  selectChatModels,
} from "@/lib/ai/gemini-router";
import { generateImageWithGemini } from "@/lib/ai/generate-image";
import { HAPPYWAN_ASPECT_RATIOS, submitHappyWan } from "@/lib/ai/providers/happywan";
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

function buildInstructions(composer: ComposerControlState): string {
  const resolved = resolveComposer(composer);
  const spec = PLATFORM_SPECS[composer.platform];
  const hookLabel = HOOK_LABELS[composer.hook];
  const polishLabel = POLISH_LABELS[composer.polish].label;
  const publishLabel = PUBLISH_LABELS[composer.publish].label;

  return [
    "You are Jockai, a chat-first autonomous social media creative director and content producer.",
    "Respond fast, concisely, and helpfully. For casual greetings or questions, reply directly in text without calling tools.",
    "When the user asks to create social content, deliver concrete, publish-ready creative work.",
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
    "",
    "Tool usage rules:",
    "- Only call media generation tools when the user asks to generate/create a visual, post graphic, carousel, video, Reel, TikTok, or Short.",
    "- When the user asks for a VIDEO, clip, Reel, TikTok video, or YouTube Short, ALWAYS call `generate_social_video` (powered by Alibaba HappyWan with native synchronized audio). Do NOT call `generate_social_image` when they asked for a video.",
    "- For a single still image, graphic, poster, or thumbnail, call `generate_social_image`.",
    "- For a carousel or multi-slide deck, call `generate_carousel_slides` (2 to 6 visual slides for fast response; include full copy for all slides in your reply).",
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
  opts: { aspectRatio: string; imageSize: "1K" | "2K" | "4K" | "8K"; transparent: boolean; apiKey: string },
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
    const { auth } = await import("@/lib/auth");
    const session = await auth.api.getSession({ headers: req.headers });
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
  const modelMessages = await convertToModelMessages(messages);
  const instructions = buildInstructions(composer);
  const tier = composer.polish === "max_studio" ? "studio" : "fast";

  const stream = createUIMessageStream<JockaiUIMessage>({
    originalMessages: messages,
    onError: (err) => extractGeminiError(err, apiKey).message,
    execute: async ({ writer }) => {
      // Keep JSON Schemas flat and minimal for universal Gemini 2.0/2.5/3/4 tool compatibility.
      const tools = {
        generate_social_image: tool({
          description:
            "Generate a high-impact social media image or video keyframe matching the creator's selected aspect ratio and style.",
          inputSchema: z.object({
            title: z.string().describe("Short display title for this asset"),
            prompt: z
              .string()
              .describe("Detailed visual art direction prompt including subject, lighting, composition, and safe-zone clearance"),
            aspectRatio: z
              .string()
              .optional()
              .describe("Aspect ratio like 4:5, 9:16, 1:1, 16:9. Defaults to the selected composer ratio."),
            kind: z.enum(["image", "video_plan"]).optional().describe("Use video_plan for a Reel/TikTok/Short keyframe"),
            caption: z.string().optional().describe("Publish-ready social caption"),
            hashtags: z.array(z.string()).optional().describe("Relevant hashtags"),
          }),
          execute: async ({ title, prompt, aspectRatio, kind, caption, hashtags }) => {
            const ratio = aspectRatio && aspectRatio !== "auto" ? aspectRatio : resolved.aspect;
            const img = await generateImageWithGemini({
              prompt: prompt.slice(0, 4000),
              aspectRatio: ratio,
              imageSize: composer.imageResolution,
              transparent: composer.model === "nb3_cutout",
              apiKey,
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
              note: "Asset rendered and sent to Studio Canvas.",
            };
          },
        }),

        generate_carousel_slides: tool({
          description: "Generate a cohesive multi-slide social media carousel deck with visuals and per-slide copy.",
          inputSchema: z.object({
            title: z.string().describe("Carousel title"),
            caption: z.string().optional().describe("Post caption"),
            hashtags: z.array(z.string()).optional().describe("Relevant hashtags"),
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
          execute: async ({ title, caption, hashtags, slides }) => {
            const clampedSlides = slides.slice(0, 6);
            if (clampedSlides.length === 0) {
              return { ok: false, error: "At least one slide is required." };
            }
            const ratio = resolved.aspect;
            const { slides: rendered, modelUsed } = await generateSlidesInBatches(clampedSlides, {
              aspectRatio: ratio,
              imageSize: composer.imageResolution === "8K" ? "2K" : composer.imageResolution,
              transparent: false,
              apiKey,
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
              note: "Carousel deck rendered and sent to Studio Canvas.",
            };
          },
        }),

        generate_social_video: tool({
          description:
            "Generate a real video with synchronized audio using Alibaba HappyWan on fal.ai. Use this whenever the user asks for a video, Reel, TikTok video, or YouTube Short.",
          inputSchema: z.object({
            title: z.string().describe("Short display title for this video"),
            prompt: z
              .string()
              .describe(
                "Detailed cinematic video prompt including subject, motion, camera movement, lighting, dialogue/voiceover, ambient audio, and SFX cues",
              ),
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
          execute: async ({ title, prompt, aspectRatio, durationSec, caption, hashtags }) => {
            if (!keys.falKey) {
              return {
                ok: false,
                error: "HappyWan video generation requires FAL_KEY on the server.",
              };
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
              const handle = await submitHappyWan({
                tier,
                taskType: "text_to_video",
                prompt: prompt.slice(0, 20_000),
                resolution: falResolution,
                aspectRatio: safeAspect,
                duration: safeDuration,
                audio: true,
              });

              const baseEst = safeDuration <= 5 ? 65 : safeDuration <= 10 ? 95 : 135;
              const estimatedSeconds = Math.round(
                baseEst * (tier === "prime" ? 0.75 : 1) * (falResolution === "720p" ? 1.15 : 0.9),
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
                resolution: falResolution,
                durationSec: safeDuration,
                estimatedSeconds,
                note: "HappyWan video job queued on fal.ai. A live countdown and video player are now running in the chat.",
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
