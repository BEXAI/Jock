import "server-only";
import { GoogleGenAI } from "@google/genai";
import { getImageModelCandidates, getServerApiKeys } from "./server-keys";

export interface GenerateImageOptions {
  prompt: string;
  aspectRatio?: string;
  imageSize?: "1K" | "2K" | "4K" | "8K";
  transparent?: boolean;
  apiKey?: string;
}

export interface GenerateImageResult {
  dataUrl: string;
  mimeType: string;
  modelUsed: string;
}

function isRetryableModelError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /404|not found|not supported|unsupported|permission|403|invalid argument|image_size|aspect_ratio|model/i.test(
    msg,
  );
}

/**
 * Generates an image via Google GenAI using the server's GEMINI_API_KEY, falling back
 * across available Gemini image models when a newer frontier model isn't enabled on the key.
 */
export async function generateImageWithGemini(opts: GenerateImageOptions): Promise<GenerateImageResult> {
  const apiKey = opts.apiKey ?? getServerApiKeys().geminiApiKey;
  if (!apiKey) {
    throw new Error("Missing GEMINI_API_KEY (or GOOGLE_GENERATIVE_AI_API_KEY) on the server.");
  }

  const ai = new GoogleGenAI({ apiKey });
  const sanitizedPrompt = opts.transparent
    ? opts.prompt.replace(/\b(white|solid|checkerboard)\s+background\b/gi, "").trim()
    : opts.prompt.trim();

  const models = getImageModelCandidates();
  let lastError: unknown = null;

  for (const model of models) {
    // First try with aspectRatio + imageSize, then retry with just aspectRatio if imageSize is unsupported.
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

    for (const config of configs) {
      try {
        const res = await ai.models.generateContent({
          model,
          contents: sanitizedPrompt,
          config,
        });

        const parts = res.candidates?.[0]?.content?.parts ?? [];
        for (const part of parts) {
          if (part.inlineData?.data) {
            const mimeType = part.inlineData.mimeType || "image/png";
            return {
              dataUrl: `data:${mimeType};base64,${part.inlineData.data}`,
              mimeType,
              modelUsed: model,
            };
          }
        }
        lastError = new Error(`Model ${model} returned no image bytes.`);
        break;
      } catch (err) {
        lastError = err;
        if (!isRetryableModelError(err)) {
          throw err;
        }
      }
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new Error("Failed to generate image with configured Gemini models.");
}
