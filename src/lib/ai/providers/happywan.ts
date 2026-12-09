import "server-only";
import { z } from "zod";
import { getServerApiKeys } from "../server-keys";

/**
 * Alibaba HappyWan video adapter on fal.ai's queue API (spec §5.2).
 *
 * Stateless by design so it works without Trigger.dev: `submitHappyWan` returns a small
 * handle ({ endpoint, requestId }), and any later request can call `getHappyWanStatus` /
 * `getHappyWanResult` with that handle. `pollHappyWan` wraps both for scripts and future
 * durable workers.
 *
 * Input fields follow fal's published OpenAPI schemas for `alibaba/happy-wan/*`
 * (checked 2026-12-08). fal's queue serves status/result/cancel at the app root
 * (`alibaba/happy-wan/requests/{id}`), not under the endpoint sub-path.
 *
 * Not handled here yet (needs storage): fal's output URLs are not permanent, so callers
 * must mirror finished videos to R2 before relying on them (spec invariant 5).
 */

const FAL_QUEUE_BASE = "https://queue.fal.run";
const FAL_APP = "alibaba/happy-wan";

export const HAPPYWAN_TASK_TYPES = [
  "text_to_video",
  "image_to_video",
  "reference_to_video",
  "edit",
  "extend",
] as const;
export type HappyWanTaskType = (typeof HAPPYWAN_TASK_TYPES)[number];

const TASK_PATH: Record<HappyWanTaskType, string> = {
  text_to_video: "text-to-video",
  image_to_video: "image-to-video",
  reference_to_video: "reference-to-video",
  edit: "edit-video",
  extend: "extend-video",
};

export const HAPPYWAN_RESOLUTIONS = ["480p", "720p", "1080p"] as const;
export const HAPPYWAN_ASPECT_RATIOS = ["adaptive", "21:9", "16:9", "4:3", "1:1", "3:4", "9:16"] as const;

/** Spec caps: 50 images, 10 videos, 10 audio clips; prompt 20,000 chars (fal allows 25,000). */
export const HAPPYWAN_LIMITS = {
  promptMaxChars: 20_000,
  maxReferenceImages: 50,
  maxReferenceVideos: 10,
  maxReferenceAudio: 10,
  minDurationSec: 2,
  maxDurationSec: 45,
  maxEditExtendCombinedSec: 90,
} as const;

// Only public https URLs go to fal: no data:, file:, or plain-http inputs.
const httpsUrl = z.url({ protocol: /^https$/ });

export const HappyWanRequestSchema = z
  .object({
    tier: z.enum(["standard", "prime"]).default("standard"),
    taskType: z.enum(HAPPYWAN_TASK_TYPES),
    prompt: z.string().trim().min(1).max(HAPPYWAN_LIMITS.promptMaxChars),
    resolution: z.enum(HAPPYWAN_RESOLUTIONS).default("1080p"),
    aspectRatio: z.enum(HAPPYWAN_ASPECT_RATIOS).default("9:16"),
    /** -1 = auto (match source / let the model choose). */
    duration: z
      .union([z.literal(-1), z.int().min(HAPPYWAN_LIMITS.minDurationSec).max(HAPPYWAN_LIMITS.maxDurationSec)])
      .default(15),
    audio: z.boolean().default(true),
    firstFrameUrl: httpsUrl.optional(),
    lastFrameUrl: httpsUrl.optional(),
    referenceImageUrls: z.array(httpsUrl).max(HAPPYWAN_LIMITS.maxReferenceImages).optional(),
    /** For edit/extend, the first entry is the source clip. */
    referenceVideoUrls: z.array(httpsUrl).max(HAPPYWAN_LIMITS.maxReferenceVideos).optional(),
    referenceAudioUrls: z.array(httpsUrl).max(HAPPYWAN_LIMITS.maxReferenceAudio).optional(),
    enableSafetyChecker: z.boolean().default(true),
  })
  .superRefine((d, ctx) => {
    const issue = (message: string, path: string[] = []) => ctx.addIssue({ code: "custom", message, path });
    const images = d.referenceImageUrls?.length ?? 0;
    const videos = d.referenceVideoUrls?.length ?? 0;
    const audio = d.referenceAudioUrls?.length ?? 0;
    const hasKeyframes = Boolean(d.firstFrameUrl || d.lastFrameUrl);
    const hasRefs = images + videos + audio > 0;
    const isEditOrExtend = d.taskType === "edit" || d.taskType === "extend";

    // Invariant 1: keyframes and reference_* inputs never mix.
    if (hasKeyframes && hasRefs) {
      issue("HappyWan forbids mixing first/last frame URLs with reference_*_urls.");
    }
    // Invariant 2: audio references need at least one image or video reference.
    if (audio > 0 && images + videos === 0) {
      issue("Reference audio needs at least one reference image or video.", ["referenceAudioUrls"]);
    }

    switch (d.taskType) {
      case "text_to_video":
        if (hasKeyframes || hasRefs) issue("text_to_video takes no frames or references; pick another task type.");
        break;
      case "image_to_video":
        if (!hasKeyframes) issue("image_to_video needs firstFrameUrl or lastFrameUrl.", ["firstFrameUrl"]);
        break;
      case "reference_to_video":
        if (!hasRefs) issue("reference_to_video needs at least one reference.", ["referenceImageUrls"]);
        break;
      case "edit":
      case "extend":
        break;
    }

    // Invariant 3: edit/extend protocol rules.
    if (isEditOrExtend) {
      if (videos === 0) issue(`${d.taskType} needs the source clip in referenceVideoUrls[0].`, ["referenceVideoUrls"]);
      if (d.aspectRatio !== "adaptive") issue(`${d.taskType} requires aspectRatio "adaptive".`, ["aspectRatio"]);
    }
    if (d.taskType === "edit" && d.duration !== -1) {
      issue("edit requires duration -1 (match the source clip).", ["duration"]);
    }
  });

export type HappyWanRequestInput = z.input<typeof HappyWanRequestSchema>;
export type HappyWanRequest = z.output<typeof HappyWanRequestSchema>;

/** fal endpoint id, e.g. `alibaba/happy-wan/prime/text-to-video`. */
export function happyWanEndpoint(req: Pick<HappyWanRequest, "tier" | "taskType">): string {
  return `${FAL_APP}/${req.tier === "prime" ? "prime/" : ""}${TASK_PATH[req.taskType]}`;
}

/** Maps a validated request onto fal's snake_case input for the chosen endpoint. */
export function toFalInput(req: HappyWanRequest): Record<string, unknown> {
  const duration = req.duration === -1 ? null : req.duration;
  const base = {
    prompt: req.prompt,
    resolution: req.resolution,
    audio: req.audio,
    enable_safety_checker: req.enableSafetyChecker,
  };
  const refs = (key: string, urls?: string[]) => (urls && urls.length > 0 ? { [key]: urls } : {});

  switch (req.taskType) {
    case "text_to_video":
      return { ...base, duration, aspect_ratio: req.aspectRatio };
    case "image_to_video":
      return {
        ...base,
        duration,
        aspect_ratio: req.aspectRatio,
        ...(req.firstFrameUrl ? { start_image_url: req.firstFrameUrl } : {}),
        ...(req.lastFrameUrl ? { end_image_url: req.lastFrameUrl } : {}),
      };
    case "reference_to_video":
      return {
        ...base,
        duration,
        aspect_ratio: req.aspectRatio,
        ...refs("reference_image_urls", req.referenceImageUrls),
        ...refs("reference_video_urls", req.referenceVideoUrls),
        ...refs("reference_audio_urls", req.referenceAudioUrls),
      };
    case "edit": {
      // fal's edit-video has no duration or aspect_ratio: output matches the source clip.
      const [source, ...extraVideos] = req.referenceVideoUrls ?? [];
      return {
        ...base,
        video_url: source,
        ...refs("reference_image_urls", req.referenceImageUrls),
        ...refs("reference_video_urls", extraVideos),
        ...refs("reference_audio_urls", req.referenceAudioUrls),
      };
    }
    case "extend": {
      // fal's extend-video has no aspect_ratio, and returns ONLY the new segment (stitch with FFmpeg).
      const [source, ...extraVideos] = req.referenceVideoUrls ?? [];
      return { ...base, duration, video_url: source, ...refs("reference_video_urls", extraVideos) };
    }
  }
}

/**
 * Invariant 4: seconds HappyWan bills. Output seconds plus every attached reference video
 * second (edit/extend sources included). Probe reference durations (FFprobe) before calling.
 * For edit (duration -1), pass the source clip's length as `outputSec`.
 */
export function happyWanBillableSeconds(outputSec: number, referenceVideoDurationsSec: number[] = []): number {
  const inputSec = referenceVideoDurationsSec.reduce((sum, s) => sum + Math.max(0, s), 0);
  return Math.max(0, outputSec) + inputSec;
}

// ---------------------------------------------------------------------------------------------
// Queue client
// ---------------------------------------------------------------------------------------------

export interface HappyWanHandle {
  endpoint: string;
  requestId: string;
}

export type HappyWanQueueStatus = "IN_QUEUE" | "IN_PROGRESS" | "COMPLETED";

export interface HappyWanStatus {
  status: HappyWanQueueStatus;
  queuePosition: number | null;
  logs?: string[];
}

export interface HappyWanVideo {
  videoUrl: string;
  contentType: string | null;
  durationSec: number;
  width: number | null;
  height: number | null;
  fps: number | null;
  fileSizeBytes: number | null;
}

export class HappyWanError extends Error {
  readonly statusCode?: number;
  /** True when retrying the same call later may succeed (429, 5xx, network). */
  readonly retryable: boolean;
  constructor(message: string, opts: { statusCode?: number; retryable?: boolean } = {}) {
    super(message);
    this.name = "HappyWanError";
    this.statusCode = opts.statusCode;
    this.retryable = opts.retryable ?? false;
  }
}

interface ClientOptions {
  apiKey?: string;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}

const REQUEST_ID_RE = /^[A-Za-z0-9-]{8,64}$/;
const ENDPOINT_RE = new RegExp(
  `^${FAL_APP.replace("/", "\\/")}\\/(prime\\/)?(${Object.values(TASK_PATH).join("|")})$`,
);

function resolveKey(apiKey?: string): string {
  const key = apiKey ?? getServerApiKeys().falKey;
  if (!key) throw new HappyWanError("Missing FAL_KEY on the server.", { retryable: false });
  return key;
}

/** Handles may round-trip through a client; only accept ones that point at HappyWan on fal. */
export function assertHappyWanHandle(handle: HappyWanHandle): void {
  if (!ENDPOINT_RE.test(handle.endpoint)) throw new HappyWanError("Not a HappyWan endpoint.");
  if (!REQUEST_ID_RE.test(handle.requestId)) throw new HappyWanError("Malformed fal request id.");
}

function requestUrl(handle: HappyWanHandle, suffix = ""): string {
  assertHappyWanHandle(handle);
  return `${FAL_QUEUE_BASE}/${FAL_APP}/requests/${handle.requestId}${suffix}`;
}

async function falFetch(url: string, init: RequestInit, opts: ClientOptions, apiKey: string): Promise<unknown> {
  const doFetch = opts.fetchImpl ?? fetch;
  let res: Response;
  try {
    res = await doFetch(url, {
      ...init,
      signal: opts.signal,
      headers: { Authorization: `Key ${apiKey}`, "Content-Type": "application/json", ...init.headers },
    });
  } catch (err) {
    if ((err as Error)?.name === "AbortError") throw err;
    throw new HappyWanError(`fal.ai request failed: ${redact((err as Error)?.message ?? String(err), apiKey)}`, {
      retryable: true,
    });
  }

  const text = await res.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }

  if (!res.ok) {
    const detail = describeFalError(body) ?? res.statusText;
    throw new HappyWanError(`fal.ai ${res.status}: ${redact(detail, apiKey)}`, {
      statusCode: res.status,
      retryable: res.status === 429 || res.status >= 500,
    });
  }
  return body;
}

function describeFalError(body: unknown): string | null {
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
  const message = (body as { message?: unknown; error?: unknown }).message ?? (body as { error?: unknown }).error;
  return typeof message === "string" ? message : null;
}

function redact(message: string, secret: string): string {
  return secret ? message.split(secret).join("[redacted]") : message;
}

const SubmitResponseSchema = z.object({ request_id: z.string() });
const StatusResponseSchema = z.object({
  status: z.enum(["IN_QUEUE", "IN_PROGRESS", "COMPLETED"]),
  queue_position: z.number().nullish(),
  logs: z
    .array(
      z.union([
        z.string(),
        z.object({ message: z.string().nullish(), timestamp: z.string().nullish() }).passthrough(),
      ]),
    )
    .nullish(),
});
const ResultResponseSchema = z.object({
  video: z.object({
    url: z.string(),
    content_type: z.string().nullish(),
    width: z.number().nullish(),
    height: z.number().nullish(),
    fps: z.number().nullish(),
    file_size: z.number().nullish(),
    duration: z.number().nullish(),
  }),
  duration: z.number().nullish(),
});

/**
 * Validates the request and submits it to fal's queue. Returns as soon as fal accepts the job.
 * Validation errors throw a ZodError before any network call (no spend).
 */
export async function submitHappyWan(
  input: HappyWanRequestInput,
  opts: ClientOptions & { webhookUrl?: string } = {},
): Promise<HappyWanHandle> {
  const req = HappyWanRequestSchema.parse(input);
  const apiKey = resolveKey(opts.apiKey);
  const endpoint = happyWanEndpoint(req);

  let url = `${FAL_QUEUE_BASE}/${endpoint}`;
  if (opts.webhookUrl) {
    httpsUrl.parse(opts.webhookUrl);
    url += `?fal_webhook=${encodeURIComponent(opts.webhookUrl)}`;
  }

  const body = await falFetch(url, { method: "POST", body: JSON.stringify(toFalInput(req)) }, opts, apiKey);
  const parsed = SubmitResponseSchema.safeParse(body);
  if (!parsed.success) throw new HappyWanError("fal.ai accepted the job but returned no request_id.");
  const handle = { endpoint, requestId: parsed.data.request_id };
  assertHappyWanHandle(handle);
  return handle;
}

export async function getHappyWanStatus(
  handle: HappyWanHandle,
  opts: ClientOptions & { logs?: boolean } = {},
): Promise<HappyWanStatus> {
  const apiKey = resolveKey(opts.apiKey);
  const suffix = opts.logs ? "/status?logs=1" : "/status";
  const body = await falFetch(requestUrl(handle, suffix), { method: "GET" }, opts, apiKey);
  const parsed = StatusResponseSchema.safeParse(body);
  if (!parsed.success) throw new HappyWanError("Unexpected status payload from fal.ai.");
  const logs = (parsed.data.logs ?? [])
    .map((entry) => (typeof entry === "string" ? entry : entry.message ?? ""))
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(-5);
  return {
    status: parsed.data.status,
    queuePosition: parsed.data.queue_position ?? null,
    ...(logs.length > 0 ? { logs } : {}),
  };
}

/** Fetches the finished video. Call only after status is COMPLETED; a failed job throws here. */
export async function getHappyWanResult(handle: HappyWanHandle, opts: ClientOptions = {}): Promise<HappyWanVideo> {
  const apiKey = resolveKey(opts.apiKey);
  const body = await falFetch(requestUrl(handle), { method: "GET" }, opts, apiKey);
  const parsed = ResultResponseSchema.safeParse(body);
  if (!parsed.success) {
    throw new HappyWanError(`fal.ai job finished without a video: ${describeFalError(body) ?? "no detail"}`);
  }
  const v = parsed.data.video;
  return {
    videoUrl: v.url,
    contentType: v.content_type ?? null,
    durationSec: v.duration ?? parsed.data.duration ?? 0,
    width: v.width ?? null,
    height: v.height ?? null,
    fps: v.fps ?? null,
    fileSizeBytes: v.file_size ?? null,
  };
}

/** Asks fal to cancel a queued job. Jobs already running may still finish (and bill). */
export async function cancelHappyWan(handle: HappyWanHandle, opts: ClientOptions = {}): Promise<void> {
  const apiKey = resolveKey(opts.apiKey);
  await falFetch(requestUrl(handle, "/cancel"), { method: "PUT" }, opts, apiKey);
}

/**
 * Polls until the job completes, then returns the video. Status-check failures that are
 * retryable (429/5xx/network) are retried until the timeout; anything else throws.
 * Inside a web request this ties the request up for minutes. Prefer per-call
 * `getHappyWanStatus` from the client, or run this in a worker.
 */
export async function pollHappyWan(
  handle: HappyWanHandle,
  opts: ClientOptions & {
    intervalMs?: number;
    timeoutMs?: number;
    onStatus?: (status: HappyWanStatus) => void;
    sleep?: (ms: number) => Promise<void>;
  } = {},
): Promise<HappyWanVideo> {
  const intervalMs = opts.intervalMs ?? 5_000;
  const timeoutMs = opts.timeoutMs ?? 15 * 60_000;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const deadline = Date.now() + timeoutMs;

  while (true) {
    if (opts.signal?.aborted) throw opts.signal.reason ?? new Error("Aborted");
    try {
      const status = await getHappyWanStatus(handle, opts);
      opts.onStatus?.(status);
      if (status.status === "COMPLETED") return await getHappyWanResult(handle, opts);
    } catch (err) {
      if (!(err instanceof HappyWanError) || !err.retryable) throw err;
    }
    if (Date.now() + intervalMs > deadline) {
      throw new HappyWanError(`HappyWan job ${handle.requestId} did not finish within ${timeoutMs} ms.`, {
        retryable: true,
      });
    }
    await sleep(intervalMs);
  }
}
