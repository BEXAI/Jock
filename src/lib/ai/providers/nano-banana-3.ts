import "server-only";
import { z } from "zod";
import { getServerApiKeys } from "../server-keys";
import { FalError, falSubmit, falWait, type FalClientOptions } from "./fal-queue";

/**
 * Google Nano Banana 3 (`gemini-nano-banana-3`) adapter (spec §5.1).
 *
 * Two routes to the same model:
 *  - Google official (Interactions API, v1beta): every mode, including layer decomposition,
 *    editable layered SVG and multi-turn edits. Needs a paid-tier GEMINI_API_KEY.
 *  - fal.ai (`google/nano-banana-3`): standard and transparent generation. Needs FAL_KEY.
 *
 * Pure builders (`toGoogleInteraction`, `toFalNb3Input`) are exported for tests; the invoke
 * functions do the network calls.
 */

export const NB3_MODEL_ID = "gemini-nano-banana-3";
export const NB3_FAL_ENDPOINT = "google/nano-banana-3";
export const NB3_FAL_EDIT_ENDPOINT = "google/nano-banana-3/edit";

export const NB3_ASPECT_RATIOS = [
  "auto",
  "1:1",
  "1:4",
  "4:1",
  "1:8",
  "8:1",
  "2:3",
  "3:2",
  "3:4",
  "4:3",
  "4:5",
  "5:4",
  "9:16",
  "16:9",
  "21:9",
] as const;
export const NB3_IMAGE_SIZES = ["1K", "2K", "4K", "8K"] as const;
export const NB3_MODES = ["standard", "transparent", "layer_decomposition", "svg_layering"] as const;
export type Nb3Mode = (typeof NB3_MODES)[number];

/** Only these modes exist on fal; the rest need Google's Interactions API. */
export const FAL_SUPPORTED_MODES: readonly Nb3Mode[] = ["standard", "transparent"];

const ReferenceImageSchema = z.object({
  mimeType: z.enum(["image/png", "image/jpeg", "image/webp"]),
  /** base64 without the data: prefix */
  data: z.string().min(1).max(30_000_000),
});

const httpsOrImageDataUrl = z.union([
  z.url({ protocol: /^https$/ }),
  z.string().regex(/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/i, "Must be an https URL or base64 image data URI."),
]);

export const Nb3RequestSchema = z
  .object({
    prompt: z.string().trim().min(1).max(20_000),
    aspectRatio: z.enum(NB3_ASPECT_RATIOS).default("auto"),
    imageSize: z.enum(NB3_IMAGE_SIZES).default("2K"),
    mode: z.enum(NB3_MODES).default("standard"),
    thinkingLevel: z.enum(["medium", "high"]).optional(),
    previousInteractionId: z.string().regex(/^[A-Za-z0-9_\-/.]{1,200}$/).optional(),
    referenceImages: z.array(ReferenceImageSchema).max(14).optional(),
    /** Public HTTPS image URLs or base64 image data URIs for fal.ai's `google/nano-banana-3/edit` endpoint. */
    referenceImageUrls: z.array(httpsOrImageDataUrl).max(14).optional(),
  })
  .superRefine((d, ctx) => {
    if (d.mode === "svg_layering" && d.previousInteractionId) {
      ctx.addIssue({ code: "custom", message: "svg_layering is single-turn: omit previousInteractionId.", path: ["previousInteractionId"] });
    }
  });

export type Nb3RequestInput = z.input<typeof Nb3RequestSchema>;
export type Nb3Request = z.output<typeof Nb3RequestSchema>;

/** Strips phrases that fight a transparent background ("white background", "checkerboard"...). */
export function sanitizeTransparentPrompt(prompt: string): string {
  return prompt
    .replace(/\b(on\s+(a\s+)?)?(plain\s+)?(white|solid|checkerboard|checkered)\s+background\b/gi, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

/** Builds the Interactions API request body for Google's official endpoint. */
export function toGoogleInteraction(req: Nb3Request): Record<string, unknown> {
  const isSvg = req.mode === "svg_layering";
  const isTransparent = req.mode === "transparent";
  const isLayers = req.mode === "layer_decomposition";
  const prompt = isTransparent ? sanitizeTransparentPrompt(req.prompt) : req.prompt;

  const parts: Array<Record<string, unknown>> = (req.referenceImages ?? []).map((r) => ({
    type: "image",
    mime_type: r.mimeType,
    data: r.data,
  }));
  parts.push({ type: "text", text: prompt });

  return {
    model: NB3_MODEL_ID,
    input: parts.length === 1 ? prompt : parts,
    ...(req.previousInteractionId && !isSvg ? { previous_interaction_id: req.previousInteractionId } : {}),
    ...(isSvg ? { response_modalities: ["text", "image"] } : {}),
    generation_config: {
      thinking_level: req.thinkingLevel ?? (isLayers ? "high" : "medium"),
      ...(isSvg ? { image_config: { task: "svg_layering" } } : {}),
    },
    response_format: {
      type: "image",
      ...(req.aspectRatio !== "auto" ? { aspect_ratio: req.aspectRatio } : {}),
      image_size: req.imageSize,
      // Transparent output must be PNG (JPEG + transparent is an HTTP 400).
      mime_type: isTransparent || isLayers ? "image/png" : "image/jpeg",
      // Leave background unset for layers so Layer 0 stays opaque.
      ...(isTransparent ? { background: "transparent" } : {}),
    },
  };
}

export function falNb3Endpoint(req: Pick<Nb3Request, "referenceImageUrls">): string {
  return req.referenceImageUrls && req.referenceImageUrls.length > 0 ? NB3_FAL_EDIT_ENDPOINT : NB3_FAL_ENDPOINT;
}

export function toFalNb3Input(req: Nb3Request): Record<string, unknown> {
  if (!FAL_SUPPORTED_MODES.includes(req.mode)) {
    throw new FalError(`${req.mode} needs Google's Interactions API; fal only supports standard and transparent.`);
  }
  const transparent = req.mode === "transparent";
  return {
    prompt: transparent ? sanitizeTransparentPrompt(req.prompt) : req.prompt,
    ...(req.referenceImageUrls && req.referenceImageUrls.length > 0 ? { image_urls: req.referenceImageUrls } : {}),
    resolution: req.imageSize,
    aspect_ratio: req.aspectRatio,
    num_images: 1,
    background: transparent ? "transparent" : "auto",
    output_format: transparent ? "png" : "jpeg",
    thinking_level: req.thinkingLevel ?? "medium",
  };
}

export interface Nb3Output {
  mimeType: string;
  /** base64 (Google) */
  base64?: string;
  /** https URL (fal) */
  url?: string;
}

export interface Nb3Result {
  provider: "google" | "fal";
  interactionId: string | null;
  outputs: Nb3Output[];
  svg: string | null;
}

/** Collects images (and an SVG document, for svg_layering) from an Interaction's steps. */
export function extractInteractionOutputs(interaction: unknown): { outputs: Nb3Output[]; svg: string | null } {
  const outputs: Nb3Output[] = [];
  let svg: string | null = null;
  const steps = (interaction as { steps?: unknown[] })?.steps ?? [];
  for (const step of steps as Array<{ type?: string; content?: unknown[] }>) {
    if (step?.type !== "model_output") continue;
    for (const block of (step.content ?? []) as Array<{ type?: string; data?: string; mime_type?: string; text?: string }>) {
      if (block.type === "image" && block.data) {
        if (block.mime_type === "image/svg+xml") svg = Buffer.from(block.data, "base64").toString("utf8");
        else outputs.push({ mimeType: block.mime_type ?? "image/png", base64: block.data });
      } else if (block.type === "text" && block.text && /<svg[\s>]/i.test(block.text)) {
        svg = block.text.slice(block.text.search(/<svg[\s>]/i));
      }
    }
  }
  return { outputs, svg };
}

type InteractionsClient = { interactions: { create: (body: unknown) => Promise<unknown> } };

export async function invokeNanoBanana3Google(
  input: Nb3RequestInput,
  opts: { apiKey?: string; client?: InteractionsClient } = {},
): Promise<Nb3Result> {
  const req = Nb3RequestSchema.parse(input);
  let client = opts.client;
  if (!client) {
    const apiKey = opts.apiKey ?? getServerApiKeys().geminiApiKey;
    if (!apiKey) throw new Error("Missing GEMINI_API_KEY on the server.");
    const { GoogleGenAI } = await import("@google/genai");
    client = new GoogleGenAI({ apiKey, httpOptions: { apiVersion: "v1beta", timeout: 300_000 } }) as unknown as InteractionsClient;
  }
  const interaction = await client.interactions.create(toGoogleInteraction(req));
  const { outputs, svg } = extractInteractionOutputs(interaction);
  if (outputs.length === 0 && !svg) throw new Error("Nano Banana 3 returned no image.");
  return { provider: "google", interactionId: (interaction as { id?: string })?.id ?? null, outputs, svg };
}

const FalNb3ResultSchema = z.object({
  images: z.array(z.object({ url: z.string(), content_type: z.string().nullish() })).min(1),
});

export async function invokeNanoBanana3Fal(
  input: Nb3RequestInput,
  opts: FalClientOptions & { sleep?: (ms: number) => Promise<void>; timeoutMs?: number } = {},
): Promise<Nb3Result> {
  const req = Nb3RequestSchema.parse(input);
  const endpoint = falNb3Endpoint(req);
  const handle = await falSubmit(endpoint, toFalNb3Input(req), opts);
  const raw = await falWait(handle, { ...opts, intervalMs: 1_500, timeoutMs: opts.timeoutMs ?? 180_000 });
  const parsed = FalNb3ResultSchema.safeParse(raw);
  if (!parsed.success) throw new FalError("fal.ai Nano Banana 3 returned no image.");
  return {
    provider: "fal",
    interactionId: null,
    svg: null,
    outputs: parsed.data.images.map((i) => ({ mimeType: i.content_type ?? "image/png", url: i.url })),
  };
}

/**
 * Zeroes near-transparent alpha (< 16) so cutouts don't carry a faint halo (spec §5.1).
 * Accepts and returns PNG bytes.
 */
export async function cleanAlphaFringe(png: Uint8Array, threshold = 16): Promise<Buffer> {
  const sharp = (await import("sharp")).default;
  const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  for (let i = 3; i < data.length; i += info.channels) {
    if (data[i] < threshold) {
      data[i] = 0;
      data[i - 1] = 0;
      data[i - 2] = 0;
      data[i - 3] = 0;
    }
  }
  return sharp(data, { raw: { width: info.width, height: info.height, channels: info.channels } }).png().toBuffer();
}
