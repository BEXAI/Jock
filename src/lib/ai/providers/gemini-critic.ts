import "server-only";
import { getServerApiKeys } from "../server-keys";
import { MEDIA_CRITIQUE_JSON_SCHEMA, parseCritique, type MediaCritique } from "../rubrics/critique-schema";

// Gemini 4 multimodal critic (spec §6 stage 3): Hydrogen grades drafts, Neon is the final gate.
// Never pass temperature / top_p / top_k or thinking_level "minimal" to Gemini 4.

export type CriticModel = "gemini-4-hydrogen" | "gemini-4-neon";

export type CriticMedia =
  | { type: "image"; mimeType: string; base64: string }
  | { type: "video"; mimeType: string; uri: string };

type InteractionsClient = { interactions: { create: (body: unknown) => Promise<unknown> } };

export function buildCritiqueRequest(model: CriticModel, media: CriticMedia, rubricPrompt: string) {
  const mediaPart =
    media.type === "image"
      ? { type: "image", mime_type: media.mimeType, data: media.base64 }
      : { type: "video", mime_type: media.mimeType, uri: media.uri };
  return {
    model,
    input: [mediaPart, { type: "text", text: rubricPrompt }],
    generation_config: { thinking_level: model === "gemini-4-neon" ? "high" : "medium" },
    response_format: { type: "text", mime_type: "application/json", schema: MEDIA_CRITIQUE_JSON_SCHEMA },
  };
}

/** Pulls the JSON text out of an Interaction (output_text, or the last step's text block). */
export function critiqueText(interaction: unknown): string {
  const i = interaction as { output_text?: string; steps?: Array<{ content?: Array<{ type?: string; text?: string }> }> };
  if (typeof i?.output_text === "string" && i.output_text.trim()) return i.output_text;
  const steps = i?.steps ?? [];
  for (let s = steps.length - 1; s >= 0; s--) {
    const t = steps[s]?.content?.find((c) => c.type === "text" && c.text)?.text;
    if (t) return t;
  }
  throw new Error("Critic returned no text.");
}

/** Strips ```json fences some models add despite the schema. */
function unfence(text: string): string {
  const m = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  return (m ? m[1] : text).trim();
}

export async function runMultimodalCritique(params: {
  model: CriticModel;
  media: CriticMedia;
  rubricPrompt: string;
  client?: InteractionsClient;
  apiKey?: string;
}): Promise<MediaCritique> {
  let client = params.client;
  if (!client) {
    const apiKey = params.apiKey ?? getServerApiKeys().geminiApiKey;
    if (!apiKey) throw new Error("Missing GEMINI_API_KEY on the server.");
    const { GoogleGenAI } = await import("@google/genai");
    client = new GoogleGenAI({ apiKey, httpOptions: { apiVersion: "v1beta", timeout: 300_000 } }) as unknown as InteractionsClient;
  }
  const interaction = await client.interactions.create(buildCritiqueRequest(params.model, params.media, params.rubricPrompt));
  return parseCritique(unfence(critiqueText(interaction)));
}
