import { getCircuitSnapshot, selectChatModels, selectImageModels } from "@/lib/ai/gemini-router";
import { getServerApiKeys, isAuthRequired } from "@/lib/ai/server-keys";

export async function GET(req?: Request) {
  // Touch request headers so Next.js 16 evaluates server env vars dynamically per request.
  void req?.headers.get("host");
  const keys = getServerApiKeys();
  return Response.json(
    {
      ok: true,
      authRequired: isAuthRequired(),
      providers: {
        gemini: Boolean(keys.geminiApiKey),
        openai: Boolean(keys.openaiApiKey),
        fal: Boolean(keys.falKey),
        kie: Boolean(keys.kieApiKey),
        dashscope: Boolean(keys.dashscopeApiKey),
      },
      routing: {
        chatModels: selectChatModels("fast"),
        imageModels: selectImageModels(),
        openCircuits: getCircuitSnapshot(),
      },
    },
    { headers: { "cache-control": "no-store" } },
  );
}
