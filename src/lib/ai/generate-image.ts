import "server-only";
import { GoogleGenAI } from "@google/genai";
import { extractGeminiError, recordModelFailure, recordModelSuccess, selectImageModels } from "./gemini-router";
import { getServerApiKeys } from "./server-keys";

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

/**
 * Generates an image via Google GenAI using the server's GEMINI_API_KEY, routing across
 * healthy Gemini image models with automatic circuit-breaker failover.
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
          contents: sanitizedPrompt,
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
