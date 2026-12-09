import "server-only";
import { z } from "zod";

// What fal.ai POSTs to our webhook when a queued job ends.
export const FalWebhookPayloadSchema = z
  .object({
    request_id: z.string().min(1),
    gateway_request_id: z.string().optional(),
    status: z.enum(["OK", "ERROR"]),
    payload: z.unknown().optional(),
    error: z.string().nullish(),
  })
  .passthrough();
export type FalWebhookPayload = z.infer<typeof FalWebhookPayloadSchema>;

/** Trigger.dev waitpoint token ids look like `waitpoint_<id>`. */
const TOKEN_RE = /^waitpoint_[A-Za-z0-9]{8,64}$/;

export function parseWaitToken(raw: string | null): string | null {
  return raw && TOKEN_RE.test(raw) ? raw : null;
}

export type TokenCompleter = (tokenId: string, output: unknown) => Promise<void>;

export const defaultTokenCompleter: TokenCompleter = async (tokenId, output) => {
  const { wait } = await import("@trigger.dev/sdk");
  await wait.completeToken(tokenId, output as Record<string, unknown>);
};

/**
 * Hands a verified fal result to whoever is waiting for it. Durable workers (Phase 4) submit
 * jobs with `?token=<waitpoint>` in the webhook URL and pause on that token; here we complete
 * it. Without a token (or without Trigger.dev configured) the result is acknowledged only:
 * pollers pick it up from fal's queue instead.
 */
export async function handleFalResult(
  payload: FalWebhookPayload,
  tokenId: string | null,
  completer: TokenCompleter = defaultTokenCompleter,
): Promise<{ delivered: boolean }> {
  if (!tokenId || !process.env.TRIGGER_SECRET_KEY) return { delivered: false };
  await completer(tokenId, {
    requestId: payload.request_id,
    ok: payload.status === "OK",
    result: payload.payload ?? null,
    error: payload.error ?? null,
  });
  return { delivered: true };
}
