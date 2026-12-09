import "server-only";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { APICallError } from "ai";

export type ChatRoutingTier = "fast" | "studio";

interface CircuitEntry {
  openUntilMs: number;
  lastError: string;
}

const circuits = new Map<string, CircuitEntry>();

// Gemini 4 first (spec §1, §4). gemini-3.5-flash-lite is the free-tier safety net: on a free key
// Hydrogen often answers "high demand" and Neon is paid-only (limit 0), which left chat with no
// working model (2026-12-09). Neon leads Max Studio and returns to the fast list once billing is on.
const FAST_CHAT_MODELS = ["gemini-4-hydrogen", "gemini-3.5-flash-lite"] as const;

const STUDIO_CHAT_MODELS = ["gemini-4-neon", "gemini-4-hydrogen", "gemini-3.5-flash-lite"] as const;

const IMAGE_MODELS = ["gemini-nano-banana-3"] as const;

export function resetGeminiRouterCircuits() {
  circuits.clear();
}

export function getCircuitSnapshot(): Record<string, { openForMs: number; lastError: string }> {
  const now = Date.now();
  const out: Record<string, { openForMs: number; lastError: string }> = {};
  for (const [model, entry] of circuits.entries()) {
    if (entry.openUntilMs > now) {
      out[model] = { openForMs: entry.openUntilMs - now, lastError: entry.lastError };
    }
  }
  return out;
}

function dedupe(models: readonly (string | undefined)[]): string[] {
  const seen = new Set<string>();
  const list: string[] = [];
  for (const m of models) {
    const trimmed = m?.trim();
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed);
      list.push(trimmed);
    }
  }
  return list;
}

/**
 * Returns ordered Gemini chat model candidates, placing healthy models before
 * circuit-broken models while keeping all candidates available as last-resort fallbacks.
 */
export function selectChatModels(tier: ChatRoutingTier = "fast"): string[] {
  const configured = process.env.JOCKAI_CHAT_MODEL?.trim();
  const base = tier === "studio" ? STUDIO_CHAT_MODELS : FAST_CHAT_MODELS;
  const all = dedupe([configured, ...base]);

  const now = Date.now();
  const healthy: string[] = [];
  const cooled: string[] = [];
  for (const model of all) {
    const entry = circuits.get(model);
    if (entry && entry.openUntilMs > now) {
      cooled.push(model);
    } else {
      healthy.push(model);
    }
  }
  // If every model tripped, try them all again so recovery is immediate.
  return healthy.length > 0 ? [...healthy, ...cooled] : all;
}

export function selectImageModels(): string[] {
  const configured = process.env.JOCKAI_IMAGE_MODEL?.trim();
  const all = dedupe([configured, ...IMAGE_MODELS]);
  const now = Date.now();
  const healthy = all.filter((m) => (circuits.get(m)?.openUntilMs ?? 0) <= now);
  const cooled = all.filter((m) => (circuits.get(m)?.openUntilMs ?? 0) > now);
  return healthy.length > 0 ? [...healthy, ...cooled] : all;
}

export function extractGeminiError(err: unknown, secretToRedact?: string): {
  message: string;
  statusCode?: number;
  failover: boolean;
  cooldownMs: number;
} {
  const root =
    err && typeof err === "object" && "lastError" in err && (err as { lastError?: unknown }).lastError
      ? (err as { lastError: unknown }).lastError
      : err;

  let statusCode: number | undefined;
  let message = "";

  if (APICallError.isInstance(root)) {
    statusCode = root.statusCode;
    const data = root.data as { error?: { message?: string; status?: string } } | undefined;
    message = data?.error?.message || root.message || `Gemini HTTP ${statusCode ?? "error"}`;
  } else if (root instanceof Error) {
    message = root.message;
  } else {
    message = String(root);
  }

  if (secretToRedact) {
    message = message.split(secretToRedact).join("[redacted]");
  }

  // Invalid API key / auth failure affects every model identically — don't waste retries.
  const isInvalidKey =
    /api[ _-]?key.*(invalid|not valid|expired|missing)|API_KEY_INVALID|invalid_api_key/i.test(message);

  const isNotFound =
    statusCode === 404 ||
    /404|not found|is not supported for|does not exist|model.*not available/i.test(message);

  const isTransient =
    statusCode === 429 ||
    statusCode === 500 ||
    statusCode === 502 ||
    statusCode === 503 ||
    statusCode === 504 ||
    /429|500|502|503|504|overloaded|unavailable|resource_exhausted|rate limit|quota|timeout|fetch failed|high demand/i.test(
      message,
    );

  const isPermissionOrParam =
    !isInvalidKey &&
    (statusCode === 403 || statusCode === 400 || /permission denied|unsupported|invalid argument/i.test(message));

  const failover = !isInvalidKey && (isNotFound || isTransient || isPermissionOrParam);
  const cooldownMs = isNotFound ? 15 * 60_000 : isTransient ? 60_000 : 2 * 60_000;

  return { message: message || "Gemini request failed.", statusCode, failover, cooldownMs };
}

export function recordModelFailure(modelId: string, err: unknown, secretToRedact?: string) {
  const info = extractGeminiError(err, secretToRedact);
  if (info.failover) {
    circuits.set(modelId, {
      openUntilMs: Date.now() + info.cooldownMs,
      lastError: info.message,
    });
  }
  return info;
}

export function recordModelSuccess(modelId: string) {
  circuits.delete(modelId);
}

/**
 * Per-model Google provider options tuned for fast interactive chat inference.
 * Disables thinking overhead on 2.5 Flash models for low TTFT while keeping full tool accuracy.
 */
export function getGoogleChatProviderOptions(modelId: string) {
  if (modelId === "gemini-2.5-flash" || modelId === "gemini-2.5-flash-lite") {
    return {
      google: {
        thinkingConfig: { thinkingBudget: 0 },
      },
    };
  }
  return undefined;
}

export function createGeminiProvider(apiKey: string) {
  return createGoogleGenerativeAI({ apiKey });
}
