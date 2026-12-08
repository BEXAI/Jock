import { createGoogleGenerativeAI } from "@ai-sdk/google";
import {
  convertToModelMessages,
  createUIMessageStream,
  createUIMessageStreamResponse,
  isStepCount,
  streamText,
  tool,
} from "ai";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { generateImageWithGemini } from "@/lib/ai/generate-image";
import { getChatModelCandidates, getServerApiKeys, isAuthRequired } from "@/lib/ai/server-keys";
import { hasBlockingIssue, resolveComposer, validateComposer } from "@/lib/composer/constraints";
import { HOOK_LABELS, PLATFORM_SPECS, POLISH_LABELS, PUBLISH_LABELS } from "@/lib/composer/options";
import { ComposerControlStateSchema, DEFAULT_COMPOSER_STATE, type ComposerControlState } from "@/lib/composer/schema";
import type { GeneratedSlide, JockaiUIMessage } from "@/types/chat";

export const maxDuration = 60;

const ChatBodySchema = z.object({
  messages: z.array(z.any()).min(1),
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
    "Always deliver concrete, publish-ready creative work — never stall with generic disclaimers.",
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
    "- When the user asks for an image, static post, graphic, poster, thumbnail, or single visual, call `generate_social_image` with a rich, art-directed visual prompt and matching platform caption.",
    "- When the user asks for a carousel, deck, or multi-slide post, call `generate_carousel_slides` with a cohesive hook-to-CTA narrative across the requested slide count (cap generated visuals at 6 slides for fast interactive response if they ask for more, and provide full copy for all slides in your reply).",
    "- When the user asks for a Reel, TikTok video, or YouTube Short, call `generate_social_image` first to generate the hero Start Keyframe (9:16), then write the complete beat-synced shot list, dialogue/audio cues, and platform caption.",
    "- When the user explicitly asks to schedule a post for a date/time, also call `create_schedule_draft`.",
    "- Keep your final chat response crisp: present the hook, caption, hashtags, and a short creative rationale after the tool finishes.",
  ]
    .filter((line): line is string => line !== null)
    .join("\n");
}

function isModelUnavailableError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /404|not found|not supported|unsupported|permission|403|does not exist|model/i.test(msg);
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

export async function POST(req: Request) {
  if (isAuthRequired()) {
    const { auth } = await import("@/lib/auth");
    const session = await auth.api.getSession({ headers: req.headers });
    if (!session?.user) {
      return Response.json({ error: "Unauthorized. Sign in to generate." }, { status: 401 });
    }
  }

  let rawBody: unknown;
  try {
    rawBody = await req.json();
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
  const google = createGoogleGenerativeAI({ apiKey });
  const resolved = resolveComposer(composer);
  const spec = PLATFORM_SPECS[composer.platform];
  const messages = parsed.data.messages as JockaiUIMessage[];
  const modelMessages = await convertToModelMessages(messages);
  const instructions = buildInstructions(composer);

  const stream = createUIMessageStream<JockaiUIMessage>({
    originalMessages: messages,
    onError: (err) => {
      const msg = err instanceof Error ? err.message : "Failed to generate reply.";
      return msg;
    },
    execute: async ({ writer }) => {
      const tools = {
        generate_social_image: tool({
          description:
            "Generate a high-impact social media image or video keyframe matching the creator's selected aspect ratio and style.",
          inputSchema: z.object({
            title: z.string().min(1).max(120).describe("Short display title for this asset"),
            prompt: z
              .string()
              .min(10)
              .max(4000)
              .describe("Detailed visual art direction prompt including subject, lighting, composition, typography, and safe-zone clearance"),
            aspectRatio: z
              .string()
              .optional()
              .describe("Aspect ratio like 4:5, 9:16, 1:1, 16:9. Defaults to the selected composer ratio."),
            kind: z.enum(["image", "video_plan"]).optional().describe("Use video_plan when generating a keyframe for a Reel/TikTok/Short"),
            caption: z.string().max(2200).optional().describe("Publish-ready social caption"),
            hashtags: z.array(z.string()).max(30).optional().describe("Relevant hashtags"),
          }),
          execute: async ({ title, prompt, aspectRatio, kind, caption, hashtags }) => {
            const ratio = aspectRatio && aspectRatio !== "auto" ? aspectRatio : resolved.aspect;
            const img = await generateImageWithGemini({
              prompt,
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
                title,
                platform: spec.label,
                aspectRatio: ratio,
                modelUsed: img.modelUsed,
                caption,
                hashtags,
                slides: [{ index: 1, title, imageUrl: img.dataUrl, mimeType: img.mimeType }],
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
            title: z.string().min(1).max(120).describe("Carousel title"),
            caption: z.string().max(2200).optional().describe("Post caption"),
            hashtags: z.array(z.string()).max(30).optional().describe("Relevant hashtags"),
            slides: z
              .array(
                z.object({
                  title: z.string().min(1).max(140),
                  body: z.string().max(500),
                  imagePrompt: z.string().min(10).max(2000),
                }),
              )
              .min(2)
              .max(6)
              .describe("Slides to render (2 to 6 slides for fast interactive generation)"),
          }),
          execute: async ({ title, caption, hashtags, slides }) => {
            const ratio = resolved.aspect;
            const { slides: rendered, modelUsed } = await generateSlidesInBatches(slides, {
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
                title,
                platform: spec.label,
                aspectRatio: ratio,
                modelUsed,
                caption,
                hashtags,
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

        create_schedule_draft: tool({
          description: "Create a scheduled post draft card when the creator specifies a target publish time.",
          inputSchema: z.object({
            platform: z.string().min(1).max(64),
            scheduledForIso: z.string().min(1).describe("ISO-8601 timestamp"),
            timezone: z.string().min(1).default("America/New_York"),
          }),
          execute: async ({ platform, scheduledForIso, timezone }) => {
            const postId = `post_${randomUUID().slice(0, 8)}`;
            writer.write({
              type: "data-schedule-draft",
              data: { postId, platform, scheduledForIso, timezone },
            });
            return { ok: true, postId, platform, scheduledForIso, timezone };
          },
        }),
      };

      const candidates = getChatModelCandidates();
      let lastErr: unknown = null;

      for (const modelId of candidates) {
        const result = streamText({
          model: google(modelId),
          instructions,
          messages: modelMessages,
          tools,
          stopWhen: isStepCount(4),
        });

        const uiStream = result.toUIMessageStream<JockaiUIMessage>({ sendStart: false });
        const reader = uiStream.getReader();
        let emittedAny = false;

        try {
          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            if (value.type === "error" && !emittedAny && isModelUnavailableError(value.errorText)) {
              throw new Error(value.errorText);
            }
            emittedAny = true;
            writer.write(value);
          }
          return;
        } catch (err) {
          lastErr = err;
          try {
            await reader.cancel();
          } catch {
            // ignore cancel error
          }
          if (emittedAny || !isModelUnavailableError(err)) {
            throw err;
          }
        }
      }

      throw lastErr instanceof Error ? lastErr : new Error("No configured Gemini chat model succeeded.");
    },
  });

  return createUIMessageStreamResponse({ stream });
}
