import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  HappyWanError,
  HappyWanRequestSchema,
  assertHappyWanHandle,
  cancelHappyWan,
  getHappyWanResult,
  getHappyWanStatus,
  happyWanBillableSeconds,
  happyWanEndpoint,
  pollHappyWan,
  submitHappyWan,
  toFalInput,
} from "@/lib/ai/providers/happywan";

const KEY = "test-fal-key-123";
const IMG = "https://media.jockai.ai/org/ref.png";
const VID = "https://media.jockai.ai/org/clip.mp4";
const AUD = "https://media.jockai.ai/org/voice.mp3";
const REQ_ID = "764cabcf-b745-4b3e-ae38-1200304cf45b";

const ORIGINAL_ENV = { ...process.env };
afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function mockFetch(...responses: Array<Response | Error>) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const queue = [...responses];
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    const next = queue.shift();
    if (!next) throw new Error("unexpected fetch");
    if (next instanceof Error) throw next;
    return next;
  }) as typeof fetch;
  return { fetchImpl, calls };
}

const issues = (input: unknown) => {
  const r = HappyWanRequestSchema.safeParse(input);
  return r.success ? [] : r.error.issues.map((i) => i.message);
};

describe("HappyWanRequestSchema invariants", () => {
  it("accepts a plain text-to-video request with defaults", () => {
    const r = HappyWanRequestSchema.parse({ taskType: "text_to_video", prompt: "a cat surfing" });
    expect(r).toMatchObject({ tier: "standard", resolution: "1080p", aspectRatio: "9:16", duration: 15, audio: true });
  });

  it("blocks mixing keyframes with references", () => {
    expect(
      issues({ taskType: "reference_to_video", prompt: "x", firstFrameUrl: IMG, referenceImageUrls: [IMG] }).join(),
    ).toMatch(/forbids mixing/);
  });

  it("blocks more than 50 reference images", () => {
    const urls = Array.from({ length: 51 }, (_, i) => `https://media.jockai.ai/r/${i}.png`);
    expect(issues({ taskType: "reference_to_video", prompt: "x", referenceImageUrls: urls })).not.toEqual([]);
  });

  it("requires an image or video alongside reference audio", () => {
    expect(issues({ taskType: "reference_to_video", prompt: "x", referenceAudioUrls: [AUD] }).join()).toMatch(
      /Reference audio/,
    );
    expect(
      issues({ taskType: "reference_to_video", prompt: "x", referenceAudioUrls: [AUD], referenceImageUrls: [IMG] }),
    ).toEqual([]);
  });

  it("requires adaptive aspect, a source clip, and duration -1 for edit", () => {
    const msgs = issues({ taskType: "edit", prompt: "x", aspectRatio: "9:16", duration: 10 }).join("|");
    expect(msgs).toMatch(/source clip/);
    expect(msgs).toMatch(/adaptive/);
    expect(msgs).toMatch(/duration -1/);
    expect(
      issues({ taskType: "edit", prompt: "x", aspectRatio: "adaptive", duration: -1, referenceVideoUrls: [VID] }),
    ).toEqual([]);
  });

  it("requires adaptive aspect and a source clip for extend", () => {
    expect(issues({ taskType: "extend", prompt: "x", aspectRatio: "16:9" }).join("|")).toMatch(/adaptive/);
    expect(issues({ taskType: "extend", prompt: "x", aspectRatio: "adaptive", referenceVideoUrls: [VID] })).toEqual(
      [],
    );
  });

  it("matches task type to its inputs", () => {
    expect(issues({ taskType: "text_to_video", prompt: "x", firstFrameUrl: IMG })).not.toEqual([]);
    expect(issues({ taskType: "image_to_video", prompt: "x" })).not.toEqual([]);
    expect(issues({ taskType: "reference_to_video", prompt: "x" })).not.toEqual([]);
  });

  it("rejects non-https media URLs, empty prompts, and out-of-range durations", () => {
    expect(issues({ taskType: "image_to_video", prompt: "x", firstFrameUrl: "http://example.com/a.png" })).not.toEqual(
      [],
    );
    expect(issues({ taskType: "image_to_video", prompt: "x", firstFrameUrl: "data:image/png;base64,AAAA" })).not.toEqual(
      [],
    );
    expect(issues({ taskType: "text_to_video", prompt: "   " })).not.toEqual([]);
    expect(issues({ taskType: "text_to_video", prompt: "x", duration: 46 })).not.toEqual([]);
    expect(issues({ taskType: "text_to_video", prompt: "x", duration: 1 })).not.toEqual([]);
    expect(issues({ taskType: "text_to_video", prompt: "x".repeat(20_001) })).not.toEqual([]);
  });
});

describe("fal input mapping", () => {
  it("routes tiers and task types to fal endpoints", () => {
    expect(happyWanEndpoint({ tier: "standard", taskType: "text_to_video" })).toBe("alibaba/happy-wan/text-to-video");
    expect(happyWanEndpoint({ tier: "prime", taskType: "edit" })).toBe("alibaba/happy-wan/prime/edit-video");
  });

  it("maps image-to-video keyframes and auto duration", () => {
    const req = HappyWanRequestSchema.parse({
      taskType: "image_to_video",
      prompt: "x",
      firstFrameUrl: IMG,
      duration: -1,
      resolution: "720p",
    });
    expect(toFalInput(req)).toEqual({
      prompt: "x",
      resolution: "720p",
      audio: true,
      enable_safety_checker: true,
      duration: null,
      aspect_ratio: "9:16",
      start_image_url: IMG,
    });
  });

  it("sends the source clip as video_url and omits fields fal's edit endpoint lacks", () => {
    const req = HappyWanRequestSchema.parse({
      taskType: "edit",
      prompt: "x",
      aspectRatio: "adaptive",
      duration: -1,
      referenceVideoUrls: [VID, "https://media.jockai.ai/org/style.mp4"],
    });
    const input = toFalInput(req);
    expect(input.video_url).toBe(VID);
    expect(input.reference_video_urls).toEqual(["https://media.jockai.ai/org/style.mp4"]);
    expect(input).not.toHaveProperty("duration");
    expect(input).not.toHaveProperty("aspect_ratio");
  });

  it("omits aspect_ratio for extend", () => {
    const req = HappyWanRequestSchema.parse({
      taskType: "extend",
      prompt: "x",
      aspectRatio: "adaptive",
      duration: 8,
      referenceVideoUrls: [VID],
    });
    expect(toFalInput(req)).toMatchObject({ video_url: VID, duration: 8 });
    expect(toFalInput(req)).not.toHaveProperty("aspect_ratio");
    expect(toFalInput(req)).not.toHaveProperty("reference_video_urls");
  });

  it("bills output seconds plus reference video seconds", () => {
    expect(happyWanBillableSeconds(15)).toBe(15);
    expect(happyWanBillableSeconds(15, [15, 15])).toBe(45);
  });
});

describe("fal queue client", () => {
  it("submits to the endpoint with the Key header and returns a handle", async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ request_id: REQ_ID, status: "IN_QUEUE" }));
    const handle = await submitHappyWan(
      { taskType: "text_to_video", prompt: "a cat", resolution: "480p" },
      { apiKey: KEY, fetchImpl },
    );
    expect(handle).toEqual({ endpoint: "alibaba/happy-wan/text-to-video", requestId: REQ_ID });
    expect(calls[0].url).toBe("https://queue.fal.run/alibaba/happy-wan/text-to-video");
    expect(calls[0].init.method).toBe("POST");
    expect((calls[0].init.headers as Record<string, string>).Authorization).toBe(`Key ${KEY}`);
    expect(JSON.parse(String(calls[0].init.body))).toMatchObject({ prompt: "a cat", resolution: "480p" });
  });

  it("adds an https webhook and rejects a non-https one", async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ request_id: REQ_ID }));
    await submitHappyWan(
      { taskType: "text_to_video", prompt: "a cat" },
      { apiKey: KEY, fetchImpl, webhookUrl: "https://jockai.ai/api/webhooks/fal" },
    );
    expect(calls[0].url).toBe(
      "https://queue.fal.run/alibaba/happy-wan/text-to-video?fal_webhook=https%3A%2F%2Fjockai.ai%2Fapi%2Fwebhooks%2Ffal",
    );
    await expect(
      submitHappyWan(
        { taskType: "text_to_video", prompt: "a cat" },
        { apiKey: KEY, fetchImpl, webhookUrl: "http://jockai.ai/hook" },
      ),
    ).rejects.toThrow();
  });

  it("validates before spending: no fetch on invalid input or missing key", async () => {
    const { fetchImpl, calls } = mockFetch();
    await expect(submitHappyWan({ taskType: "edit", prompt: "x" }, { apiKey: KEY, fetchImpl })).rejects.toThrow();
    delete process.env.FAL_KEY;
    await expect(submitHappyWan({ taskType: "text_to_video", prompt: "x" }, { fetchImpl })).rejects.toThrow(
      /FAL_KEY/,
    );
    expect(calls).toHaveLength(0);
  });

  it("reads FAL_KEY from the environment", async () => {
    process.env.FAL_KEY = KEY;
    const { fetchImpl, calls } = mockFetch(jsonResponse({ request_id: REQ_ID }));
    await submitHappyWan({ taskType: "text_to_video", prompt: "x" }, { fetchImpl });
    expect((calls[0].init.headers as Record<string, string>).Authorization).toBe(`Key ${KEY}`);
  });

  it("polls status and fetches results at the app root", async () => {
    const { fetchImpl, calls } = mockFetch(
      jsonResponse({ status: "IN_QUEUE", request_id: REQ_ID, queue_position: 3 }),
      jsonResponse({
        video: { url: "https://v3.fal.media/files/out.mp4", content_type: "video/mp4", width: 720, height: 1280 },
        duration: 15,
      }),
    );
    const handle = { endpoint: "alibaba/happy-wan/prime/text-to-video", requestId: REQ_ID };
    expect(await getHappyWanStatus(handle, { apiKey: KEY, fetchImpl })).toEqual({
      status: "IN_QUEUE",
      queuePosition: 3,
    });
    expect(await getHappyWanResult(handle, { apiKey: KEY, fetchImpl })).toMatchObject({
      videoUrl: "https://v3.fal.media/files/out.mp4",
      durationSec: 15,
      width: 720,
      height: 1280,
    });
    expect(calls[0].url).toBe(`https://queue.fal.run/alibaba/happy-wan/requests/${REQ_ID}/status`);
    expect(calls[1].url).toBe(`https://queue.fal.run/alibaba/happy-wan/requests/${REQ_ID}`);
  });

  it("cancels with PUT", async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ status: "CANCELLATION_REQUESTED" }, 202));
    await cancelHappyWan({ endpoint: "alibaba/happy-wan/text-to-video", requestId: REQ_ID }, { apiKey: KEY, fetchImpl });
    expect(calls[0].init.method).toBe("PUT");
    expect(calls[0].url).toBe(`https://queue.fal.run/alibaba/happy-wan/requests/${REQ_ID}/cancel`);
  });

  it("rejects handles that point anywhere else", () => {
    expect(() => assertHappyWanHandle({ endpoint: "fal-ai/flux/dev", requestId: REQ_ID })).toThrow();
    expect(() =>
      assertHappyWanHandle({ endpoint: "alibaba/happy-wan/text-to-video", requestId: "../../other/requests/x" }),
    ).toThrow();
  });

  it("classifies errors and redacts the key", async () => {
    const { fetchImpl } = mockFetch(
      jsonResponse({ detail: [{ msg: "prompt flagged by safety checker" }] }, 422),
      jsonResponse({ detail: `rate limited for ${KEY}` }, 429),
    );
    const handle = { endpoint: "alibaba/happy-wan/text-to-video", requestId: REQ_ID };
    const e1 = await getHappyWanResult(handle, { apiKey: KEY, fetchImpl }).catch((e) => e);
    expect(e1).toBeInstanceOf(HappyWanError);
    expect(e1).toMatchObject({ statusCode: 422, retryable: false });
    expect(e1.message).toMatch(/safety checker/);
    const e2 = await getHappyWanStatus(handle, { apiKey: KEY, fetchImpl }).catch((e) => e);
    expect(e2).toMatchObject({ statusCode: 429, retryable: true });
    expect(e2.message).not.toContain(KEY);
  });

  it("pollHappyWan retries transient failures and returns the video", async () => {
    const { fetchImpl } = mockFetch(
      jsonResponse({ status: "IN_QUEUE", request_id: REQ_ID }),
      jsonResponse({ detail: "busy" }, 503),
      new TypeError("socket hang up"),
      jsonResponse({ status: "IN_PROGRESS", request_id: REQ_ID }),
      jsonResponse({ status: "COMPLETED", request_id: REQ_ID }),
      jsonResponse({ video: { url: "https://v3.fal.media/files/out.mp4" }, duration: 5 }),
    );
    const seen: string[] = [];
    const video = await pollHappyWan(
      { endpoint: "alibaba/happy-wan/text-to-video", requestId: REQ_ID },
      { apiKey: KEY, fetchImpl, sleep: async () => {}, onStatus: (s) => seen.push(s.status) },
    );
    expect(video.videoUrl).toBe("https://v3.fal.media/files/out.mp4");
    expect(seen).toEqual(["IN_QUEUE", "IN_PROGRESS", "COMPLETED"]);
  });

  it("pollHappyWan stops on a non-retryable failure and on timeout", async () => {
    const handle = { endpoint: "alibaba/happy-wan/text-to-video", requestId: REQ_ID };
    const bad = mockFetch(jsonResponse({ detail: "unauthorized" }, 401));
    await expect(
      pollHappyWan(handle, { apiKey: KEY, fetchImpl: bad.fetchImpl, sleep: async () => {} }),
    ).rejects.toMatchObject({ statusCode: 401 });

    const slow = mockFetch(jsonResponse({ status: "IN_QUEUE", request_id: REQ_ID }));
    await expect(
      pollHappyWan(handle, { apiKey: KEY, fetchImpl: slow.fetchImpl, timeoutMs: 1, intervalMs: 10, sleep: async () => {} }),
    ).rejects.toThrow(/did not finish/);
  });
});
