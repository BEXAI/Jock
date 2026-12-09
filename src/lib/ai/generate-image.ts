import "server-only";
import { GoogleGenAI } from "@google/genai";
import { extractGeminiError, recordModelFailure, recordModelSuccess, selectImageModels } from "./gemini-router";
import { ensureHttpsAssetUrl, ensureInlineImageBase64 } from "./media-host";
import { getServerApiKeys } from "./server-keys";
import { invokeNanoBanana3Fal, NB3_FAL_EDIT_ENDPOINT, NB3_FAL_ENDPOINT } from "./providers/nano-banana-3";

export interface ImageReferenceInput {
  url: string;
  mimeType: string;
  filename?: string;
}

export interface GenerateImageOptions {
  prompt: string;
  aspectRatio?: string;
  imageSize?: "1K" | "2K" | "4K" | "8K";
  transparent?: boolean;
  apiKey?: string;
  /** Attached or prior generated images to edit / restyle / condition on. */
  referenceImages?: ImageReferenceInput[];
}

export interface GenerateImageResult {
  dataUrl: string;
  mimeType: string;
  modelUsed: string;
}

/** Shown to users when every image route fails; provider details go to the server log only. */
export const IMAGE_UNAVAILABLE_MESSAGE =
  "Image generation is unavailable right now (the image provider refused the request). Try again later.";

const FAL_ASPECTS = new Set(["1:1", "4:5", "3:4", "9:16", "16:9", "2:3", "3:2", "4:3", "5:4", "21:9", "auto"]);

/**
 * Generates an image with Nano Banana 3: Google's official API first (GEMINI_API_KEY), then
 * fal.ai's hosted Nano Banana 3 (FAL_KEY) if Google fails or isn't configured.
 * Throws IMAGE_UNAVAILABLE_MESSAGE (never raw provider JSON) when every route fails.
 */
export async function generateImageWithGemini(opts: GenerateImageOptions): Promise<GenerateImageResult> {
  const keys = getServerApiKeys();
  const googleKey = opts.apiKey ?? keys.geminiApiKey;
  const failures: string[] = [];

  if (googleKey) {
    try {
      return await generateWithGoogle(opts, googleKey);
    } catch (err) {
      failures.push(`google: ${(err as Error).message}`);
    }
  }

  // fal bills the server's account, so skip it only for a caller's own (BYO) Gemini key.
  // /api/chat passes the server key itself, which must not disable the fallback.
  const byoKey = Boolean(opts.apiKey && opts.apiKey !== keys.geminiApiKey);
  if (keys.falKey && !byoKey) {
    try {
      const aspect = opts.aspectRatio && FAL_ASPECTS.has(opts.aspectRatio) ? opts.aspectRatio : "auto";
      const referenceImageUrls = opts.referenceImages?.length
        ? await Promise.all(
            opts.referenceImages.slice(0, 14).map(async (ref) => {
              try {
                return await ensureHttpsAssetUrl(ref, { falApiKey: keys.falKey ?? undefined });
              } catch {
                // fal's google/nano-banana-3/edit natively accepts base64 image data URIs in image_urls.
                const inline = await ensureInlineImageBase64(ref);
                return `data:${inline.mimeType};base64,${inline.base64}`;
              }
            }),
          )
        : undefined;
      const res = await invokeNanoBanana3Fal({
        prompt: opts.prompt,
        aspectRatio: aspect as "auto",
        imageSize: opts.imageSize ?? "2K",
        mode: opts.transparent ? "transparent" : "standard",
        ...(referenceImageUrls?.length ? { referenceImageUrls } : {}),
      });
      const out = res.outputs[0];
      if (out?.url) {
        const endpoint = referenceImageUrls?.length ? NB3_FAL_EDIT_ENDPOINT : NB3_FAL_ENDPOINT;
        return { dataUrl: out.url, mimeType: out.mimeType, modelUsed: `fal:${endpoint}` };
      }
      failures.push("fal: no image returned");
    } catch (err) {
      failures.push(`fal: ${(err as Error).message}`);
    }
  }

  if (!googleKey && !keys.falKey) {
    throw new Error("Image generation is not configured on this server (no GEMINI_API_KEY or FAL_KEY).");
  }
  console.error("[generate-image] all image routes failed:", failures.join(" | "));
  throw new Error(IMAGE_UNAVAILABLE_MESSAGE);
}

async function generateWithGoogle(opts: GenerateImageOptions, apiKey: string): Promise<GenerateImageResult> {

  const ai = new GoogleGenAI({ apiKey });
  const sanitizedPrompt = opts.transparent
    ? opts.prompt.replace(/\b(white|solid|checkerboard)\s+background\b/gi, "").trim()
    : opts.prompt.trim();

  const inlineRefs = opts.referenceImages?.length
    ? await Promise.all(opts.referenceImages.slice(0, 14).map((ref) => ensureInlineImageBase64(ref)))
    : [];

  const contents =
    inlineRefs.length > 0
      ? [
          ...inlineRefs.map((ref) => ({ inlineData: { mimeType: ref.mimeType, data: ref.base64 } })),
          { text: sanitizedPrompt },
        ]
      : sanitizedPrompt;

  const models = selectImageModels();
  let lastMessage = "Failed to generate image with configured Gemini models.";

  for (const model of models) {
    const configs = [
      {
        responseModalities: ["IMAGE", "TEXT"] as string[],
        imageConfig: {
          ...(opts.aspectRatio && opts.aspectRatio !== "auto" ? { aspectRatio: opts.aspectRatio } : {}),
          ...(opts.imageSize ? { imageSize: opts.imageSize } : {}),
        },
      },
      {
        responseModalities: ["IMAGE", "TEXT"] as string[],
        ...(opts.aspectRatio && opts.aspectRatio !== "auto" ? { imageConfig: { aspectRatio: opts.aspectRatio } } : {}),
      },
    ];

    for (let i = 0; i < configs.length; i++) {
      try {
        const res = await ai.models.generateContent({
          model,
          contents,
          config: configs[i],
        });

        const parts = res.candidates?.[0]?.content?.parts ?? [];
        for (const part of parts) {
          if (part.inlineData?.data) {
            const mimeType = part.inlineData.mimeType || "image/png";
            recordModelSuccess(model);
            return {
              dataUrl: `data:${mimeType};base64,${part.inlineData.data}`,
              mimeType,
              modelUsed: model,
            };
          }
        }
        lastMessage = `Model ${model} returned no image bytes.`;
        break;
      } catch (err) {
        const info = extractGeminiError(err, apiKey);
        lastMessage = info.message;
        // If the first config failed because imageSize wasn't supported, try the simpler config on the same model.
        if (i === 0 && /image_size|imageSize|invalid argument|400/i.test(info.message)) {
          continue;
        }
        recordModelFailure(model, err, apiKey);
        if (!info.failover) {
          throw new Error(info.message);
        }
        break;
      }
    }
  }

  throw new Error(lastMessage);
}
