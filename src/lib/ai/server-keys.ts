import "server-only";

export interface ServerApiKeys {
  geminiApiKey: string | null;
  openaiApiKey: string | null;
  falKey: string | null;
  kieApiKey: string | null;
  dashscopeApiKey: string | null;
}

function readEnv(...names: string[]): string | null {
  for (const name of names) {
    const val = process.env[name]?.trim();
    if (val) return val;
  }
  return null;
}

/**
 * Resolves server-side provider API keys from environment variables.
 * Never expose these values to client components or logs.
 */
export function getServerApiKeys(): ServerApiKeys {
  return {
    geminiApiKey: readEnv("GEMINI_API_KEY", "GOOGLE_GENERATIVE_AI_API_KEY", "GOOGLE_API_KEY"),
    openaiApiKey: readEnv("OPENAI_API_KEY"),
    falKey: readEnv("FAL_KEY"),
    kieApiKey: readEnv("KIE_API_KEY"),
    dashscopeApiKey: readEnv("ALIBABA_DASHSCOPE_API_KEY"),
  };
}

export function isAuthRequired(): boolean {
  return process.env.NEXT_PUBLIC_REQUIRE_AUTH === "true";
}

export function getChatModelCandidates(): string[] {
  const configured = process.env.JOCKAI_CHAT_MODEL?.trim();
  const defaults = ["gemini-4-hydrogen", "gemini-3.1-flash-preview", "gemini-2.5-flash"];
  return configured ? [configured, ...defaults.filter((m) => m !== configured)] : defaults;
}

export function getImageModelCandidates(): string[] {
  const configured = process.env.JOCKAI_IMAGE_MODEL?.trim();
  const defaults = [
    "gemini-nano-banana-3",
    "gemini-nano-banana-2.1",
    "gemini-3.1-flash-image-preview",
    "gemini-2.5-flash-image",
  ];
  return configured ? [configured, ...defaults.filter((m) => m !== configured)] : defaults;
}
