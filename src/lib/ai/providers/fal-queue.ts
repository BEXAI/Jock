import "server-only";
import { z } from "zod";
import { getServerApiKeys } from "../server-keys";

/**
 * Minimal fal.ai queue client (submit / status / result / cancel) shared by provider adapters.
 * fal serves status, result and cancel at the app root (`owner/app/requests/{id}`), not under an
 * endpoint's sub-path, so handles keep the full endpoint id and derive the app root from it.
 */

const FAL_QUEUE_BASE = "https://queue.fal.run";
const REQUEST_ID_RE = /^[A-Za-z0-9-]{8,64}$/;
const ENDPOINT_RE = /^[a-z0-9-]+\/[a-z0-9.-]+(\/[a-z0-9.-]+)*$/;

export class FalError extends Error {
  readonly statusCode?: number;
  readonly retryable: boolean;
  constructor(message: string, opts: { statusCode?: number; retryable?: boolean } = {}) {
    super(message);
    this.name = "FalError";
    this.statusCode = opts.statusCode;
    this.retryable = opts.retryable ?? false;
  }
}

export interface FalHandle {
  endpoint: string;
  requestId: string;
}

export interface FalClientOptions {
  apiKey?: string;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}

export function falConfigured(): boolean {
  return Boolean(getServerApiKeys().falKey);
}

function resolveKey(apiKey?: string): string {
  const key = apiKey ?? getServerApiKeys().falKey;
  if (!key) throw new FalError("Missing FAL_KEY on the server.");
  return key;
}

/** `google/nano-banana-3/edit` -> `google/nano-banana-3`. */
export function falAppRoot(endpoint: string): string {
  return endpoint.split("/").slice(0, 2).join("/");
}

export function assertFalHandle(handle: FalHandle, allowedApps?: readonly string[]): void {
  if (!ENDPOINT_RE.test(handle.endpoint)) throw new FalError("Malformed fal endpoint.");
  if (allowedApps && !allowedApps.includes(falAppRoot(handle.endpoint))) throw new FalError("Endpoint not allowed.");
  if (!REQUEST_ID_RE.test(handle.requestId)) throw new FalError("Malformed fal request id.");
}

function redact(message: string, secret: string) {
  return secret ? message.split(secret).join("[redacted]") : message;
}

function describe(body: unknown): string | null {
  if (typeof body === "string") return body.slice(0, 500) || null;
  if (!body || typeof body !== "object") return null;
  const detail = (body as { detail?: unknown }).detail;
  if (typeof detail === "string") return detail;
  if (Array.isArray(detail)) {
    return detail
      .map((d) => (d && typeof d === "object" && "msg" in d ? String((d as { msg: unknown }).msg) : JSON.stringify(d)))
      .join("; ")
      .slice(0, 500);
  }
  const m = (body as { message?: unknown; error?: unknown }).message ?? (body as { error?: unknown }).error;
  return typeof m === "string" ? m : null;
}

async function call(url: string, init: RequestInit, opts: FalClientOptions): Promise<unknown> {
  const apiKey = resolveKey(opts.apiKey);
  let res: Response;
  try {
    res = await (opts.fetchImpl ?? fetch)(url, {
      ...init,
      signal: opts.signal,
      headers: { Authorization: `Key ${apiKey}`, "Content-Type": "application/json" },
    });
  } catch (err) {
    if ((err as Error)?.name === "AbortError") throw err;
    throw new FalError(`fal.ai request failed: ${redact((err as Error)?.message ?? String(err), apiKey)}`, { retryable: true });
  }
  const text = await res.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  if (!res.ok) {
    throw new FalError(`fal.ai ${res.status}: ${redact(describe(body) ?? res.statusText, apiKey)}`, {
      statusCode: res.status,
      retryable: res.status === 429 || res.status >= 500,
    });
  }
  return body;
}

export async function falSubmit(
  endpoint: string,
  input: Record<string, unknown>,
  opts: FalClientOptions & { webhookUrl?: string } = {},
): Promise<FalHandle> {
  if (!ENDPOINT_RE.test(endpoint)) throw new FalError("Malformed fal endpoint.");
  let url = `${FAL_QUEUE_BASE}/${endpoint}`;
  if (opts.webhookUrl) {
    if (!/^https:\/\//.test(opts.webhookUrl)) throw new FalError("Webhook URL must be https.");
    url += `?fal_webhook=${encodeURIComponent(opts.webhookUrl)}`;
  }
  const body = z.object({ request_id: z.string() }).safeParse(await call(url, { method: "POST", body: JSON.stringify(input) }, opts));
  if (!body.success) throw new FalError("fal.ai accepted the job but returned no request_id.");
  const handle = { endpoint, requestId: body.data.request_id };
  assertFalHandle(handle);
  return handle;
}

export type FalQueueStatus = "IN_QUEUE" | "IN_PROGRESS" | "COMPLETED";

export async function falStatus(handle: FalHandle, opts: FalClientOptions = {}) {
  assertFalHandle(handle);
  const body = z
    .object({ status: z.enum(["IN_QUEUE", "IN_PROGRESS", "COMPLETED"]), queue_position: z.number().nullish() })
    .safeParse(await call(`${FAL_QUEUE_BASE}/${falAppRoot(handle.endpoint)}/requests/${handle.requestId}/status`, { method: "GET" }, opts));
  if (!body.success) throw new FalError("Unexpected status payload from fal.ai.");
  return { status: body.data.status as FalQueueStatus, queuePosition: body.data.queue_position ?? null };
}

export async function falResult(handle: FalHandle, opts: FalClientOptions = {}): Promise<unknown> {
  assertFalHandle(handle);
  return call(`${FAL_QUEUE_BASE}/${falAppRoot(handle.endpoint)}/requests/${handle.requestId}`, { method: "GET" }, opts);
}

export async function falCancel(handle: FalHandle, opts: FalClientOptions = {}): Promise<void> {
  assertFalHandle(handle);
  await call(`${FAL_QUEUE_BASE}/${falAppRoot(handle.endpoint)}/requests/${handle.requestId}/cancel`, { method: "PUT" }, opts);
}

/** Polls until COMPLETED, then returns the raw result. Retries 429/5xx/network until the timeout. */
export async function falWait(
  handle: FalHandle,
  opts: FalClientOptions & { intervalMs?: number; timeoutMs?: number; sleep?: (ms: number) => Promise<void> } = {},
): Promise<unknown> {
  const intervalMs = opts.intervalMs ?? 2_000;
  const deadline = Date.now() + (opts.timeoutMs ?? 5 * 60_000);
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  while (true) {
    if (opts.signal?.aborted) throw opts.signal.reason ?? new Error("Aborted");
    try {
      const s = await falStatus(handle, opts);
      if (s.status === "COMPLETED") return await falResult(handle, opts);
    } catch (err) {
      if (!(err instanceof FalError) || !err.retryable) throw err;
    }
    if (Date.now() + intervalMs > deadline) {
      throw new FalError(`fal.ai job ${handle.requestId} did not finish in time.`, { retryable: true });
    }
    await sleep(intervalMs);
  }
}
