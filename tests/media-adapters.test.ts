import crypto from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import sharp from "sharp";
import { POST as falWebhook } from "@/app/api/webhooks/fal/route";
import { IMAGE_UNAVAILABLE_MESSAGE, generateImageWithGemini } from "@/lib/ai/generate-image";
import { resetGeminiRouterCircuits } from "@/lib/ai/gemini-router";
import { FalError, assertFalHandle, falAppRoot, falSubmit, falWait } from "@/lib/ai/providers/fal-queue";
import {
  Nb3RequestSchema,
  cleanAlphaFringe,
  extractInteractionOutputs,
  invokeNanoBanana3Fal,
  invokeNanoBanana3Google,
  sanitizeTransparentPrompt,
  toFalNb3Input,
  toGoogleInteraction,
} from "@/lib/ai/providers/nano-banana-3";
import { handleFalResult, parseWaitToken } from "@/lib/webhooks/fal-handler";
import { __resetFalJwksCache } from "@/lib/webhooks/verify-fal";

const ORIGINAL_ENV = { ...process.env };
const ORIGINAL_FETCH = globalThis.fetch;
afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
  globalThis.fetch = ORIGINAL_FETCH;
  vi.restoreAllMocks();
  resetGeminiRouterCircuits();
  __resetFalJwksCache();
});

const REQ_ID = "764cabcf-b745-4b3e-ae38-1200304cf45b";
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
function queue(...responses: Response[]) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    const next = responses.shift();
    if (!next) throw new Error("unexpected fetch " + String(url));
    return next;
  }) as typeof fetch;
  return { fetchImpl, calls };
}

describe("Nano Banana 3 request building", () => {
  it("defaults and validates", () => {
    expect(Nb3RequestSchema.parse({ prompt: "x" })).toMatchObject({ aspectRatio: "auto", imageSize: "2K", mode: "standard" });
    expect(Nb3RequestSchema.safeParse({ prompt: "x", imageSize: "2k" }).success).toBe(false);
    expect(Nb3RequestSchema.safeParse({ prompt: "x", mode: "svg_layering", previousInteractionId: "abc" }).success).toBe(false);
    const refs = Array.from({ length: 15 }, () => ({ mimeType: "image/png", data: "AAAA" }));
    expect(Nb3RequestSchema.safeParse({ prompt: "x", referenceImages: refs }).success).toBe(false);
  });

  it("builds a transparent request as PNG with a cleaned prompt", () => {
    const body = toGoogleInteraction(Nb3RequestSchema.parse({ prompt: "a red sneaker on a white background", mode: "transparent", aspectRatio: "1:1" }));
    expect(body).toMatchObject({
      model: "gemini-nano-banana-3",
      input: "a red sneaker",
      response_format: { type: "image", background: "transparent", mime_type: "image/png", image_size: "2K", aspect_ratio: "1:1" },
      generation_config: { thinking_level: "medium" },
    });
    expect(sanitizeTransparentPrompt("logo, checkerboard background")).toBe("logo,");
  });

  it("keeps Layer 0 opaque for decomposition, sets svg task and multi-turn ids", () => {
    const layers = toGoogleInteraction(Nb3RequestSchema.parse({ prompt: "poster", mode: "layer_decomposition" }));
    expect((layers.response_format as Record<string, unknown>).background).toBeUndefined();
    expect(layers.generation_config).toMatchObject({ thinking_level: "high" });
    const svg = toGoogleInteraction(Nb3RequestSchema.parse({ prompt: "poster", mode: "svg_layering" }));
    expect(svg).toMatchObject({ response_modalities: ["text", "image"], generation_config: { image_config: { task: "svg_layering" } } });
    const edit = toGoogleInteraction(Nb3RequestSchema.parse({ prompt: "fix the label", previousInteractionId: "int-1", referenceImages: [{ mimeType: "image/png", data: "AAAA" }] }));
    expect(edit.previous_interaction_id).toBe("int-1");
    expect(Array.isArray(edit.input)).toBe(true);
  });

  it("maps to fal and refuses modes fal doesn't host", () => {
    expect(toFalNb3Input(Nb3RequestSchema.parse({ prompt: "x", mode: "transparent", imageSize: "4K" }))).toMatchObject({
      background: "transparent",
      output_format: "png",
      resolution: "4K",
    });
    expect(() => toFalNb3Input(Nb3RequestSchema.parse({ prompt: "x", mode: "svg_layering" }))).toThrow(FalError);
  });

  it("extracts images and SVG from interaction steps", () => {
    const svgDoc = "<svg xmlns='http://www.w3.org/2000/svg'><text>Hi</text></svg>";
    const { outputs, svg } = extractInteractionOutputs({
      steps: [
        { type: "user_input", content: [{ type: "image", data: "ignored" }] },
        { type: "model_output", content: [{ type: "image", data: "AAA", mime_type: "image/png" }, { type: "text", text: `Here you go: ${svgDoc}` }] },
      ],
    });
    expect(outputs).toEqual([{ mimeType: "image/png", base64: "AAA" }]);
    expect(svg).toBe(svgDoc);
  });

  it("invokes Google through an Interactions client", async () => {
    const create = vi.fn(async () => ({ id: "int-9", steps: [{ type: "model_output", content: [{ type: "image", data: "QQ==", mime_type: "image/jpeg" }] }] }));
    const res = await invokeNanoBanana3Google({ prompt: "x" }, { client: { interactions: { create } } });
    expect(res).toMatchObject({ provider: "google", interactionId: "int-9", outputs: [{ base64: "QQ==" }] });
    await expect(invokeNanoBanana3Google({ prompt: "x" }, { client: { interactions: { create: async () => ({ steps: [] }) } } })).rejects.toThrow(/no image/);
  });

  it("invokes fal's hosted Nano Banana 3 via the queue", async () => {
    const { fetchImpl, calls } = queue(
      json({ request_id: REQ_ID }),
      json({ status: "COMPLETED", request_id: REQ_ID }),
      json({ images: [{ url: "https://v3.fal.media/files/a.png", content_type: "image/png" }], description: "" }),
    );
    const res = await invokeNanoBanana3Fal({ prompt: "x" }, { apiKey: "k", fetchImpl, sleep: async () => {} });
    expect(res.outputs[0]).toEqual({ mimeType: "image/png", url: "https://v3.fal.media/files/a.png" });
    expect(calls[0].url).toBe("https://queue.fal.run/google/nano-banana-3");
    expect(calls[1].url).toBe(`https://queue.fal.run/google/nano-banana-3/requests/${REQ_ID}/status`);
  });

  it("zeroes faint alpha fringes on cutouts", async () => {
    const raw = Buffer.from([255, 0, 0, 10, 0, 255, 0, 200]);
    const png = await sharp(raw, { raw: { width: 2, height: 1, channels: 4 } }).png().toBuffer();
    const out = await sharp(await cleanAlphaFringe(png)).raw().toBuffer();
    expect([...out]).toEqual([0, 0, 0, 0, 0, 255, 0, 200]);
  });
});

describe("fal queue client", () => {
  it("derives app roots and validates handles", () => {
    expect(falAppRoot("alibaba/happy-wan/prime/text-to-video")).toBe("alibaba/happy-wan");
    expect(() => assertFalHandle({ endpoint: "google/nano-banana-3", requestId: "../x" })).toThrow();
    expect(() => assertFalHandle({ endpoint: "evil/app", requestId: REQ_ID }, ["google/nano-banana-3"])).toThrow();
  });

  it("rejects non-https webhooks and surfaces non-retryable errors", async () => {
    await expect(falSubmit("google/nano-banana-3", {}, { apiKey: "k", webhookUrl: "http://x" })).rejects.toThrow(/https/);
    const { fetchImpl } = queue(json({ detail: "bad key" }, 401));
    await expect(falWait({ endpoint: "google/nano-banana-3", requestId: REQ_ID }, { apiKey: "k", fetchImpl, sleep: async () => {} })).rejects.toMatchObject({ statusCode: 401 });
  });
});

describe("image generation routing (Google -> fal)", () => {
  it("falls back to fal when Google fails, and never leaks provider JSON", async () => {
    process.env.GEMINI_API_KEY = "g-key";
    process.env.FAL_KEY = "f-key";
    const seen: string[] = [];
    globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input instanceof Request ? input.url : input);
      seen.push(url);
      if (url.includes("generativelanguage")) {
        return json({ error: { code: 429, message: "quota limit: 0 secret-detail", status: "RESOURCE_EXHAUSTED" } }, 429);
      }
      if (url.endsWith("/google/nano-banana-3")) return json({ request_id: REQ_ID });
      if (url.endsWith("/status")) return json({ status: "COMPLETED", request_id: REQ_ID });
      return json({ images: [{ url: "https://v3.fal.media/files/b.jpg", content_type: "image/jpeg" }], description: "" });
    }) as typeof fetch;

    // /api/chat passes the server's own key: the fal fallback must still run.
    const img = await generateImageWithGemini({ prompt: "coffee flat-lay", aspectRatio: "4:5", imageSize: "1K", apiKey: "g-key" });
    expect(img).toEqual({ dataUrl: "https://v3.fal.media/files/b.jpg", mimeType: "image/jpeg", modelUsed: "fal:google/nano-banana-3" });
    expect(seen.some((u) => u.includes("generativelanguage"))).toBe(true);

    delete process.env.FAL_KEY;
    resetGeminiRouterCircuits();
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const err = (await generateImageWithGemini({ prompt: "x" }).catch((e: unknown) => e)) as Error;
    expect(err.message).toBe(IMAGE_UNAVAILABLE_MESSAGE);
    expect(err.message).not.toContain("secret-detail");
    spy.mockRestore();
  });

  it("never bills fal for a caller's own (BYO) Gemini key", async () => {
    process.env.GEMINI_API_KEY = "server-key";
    process.env.FAL_KEY = "f-key";
    const seen: string[] = [];
    globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input instanceof Request ? input.url : input);
      seen.push(url);
      return json({ error: { code: 429, message: "quota", status: "RESOURCE_EXHAUSTED" } }, 429);
    }) as typeof fetch;
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(generateImageWithGemini({ prompt: "x", apiKey: "users-own-key" })).rejects.toThrow(IMAGE_UNAVAILABLE_MESSAGE);
    expect(seen.some((u) => u.includes("fal.run"))).toBe(false);
    spy.mockRestore();
  });

  it("says when no image provider is configured", async () => {
    delete process.env.GEMINI_API_KEY;
    delete process.env.GOOGLE_GENERATIVE_AI_API_KEY;
    delete process.env.GOOGLE_API_KEY;
    delete process.env.FAL_KEY;
    await expect(generateImageWithGemini({ prompt: "x" })).rejects.toThrow(/not configured/);
  });
});

describe("fal webhook route", () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");

  function signedRequest(body: string, query = "") {
    const ts = String(Math.floor(Date.now() / 1000));
    const hash = crypto.createHash("sha256").update(body).digest("hex");
    const sig = crypto.sign(null, Buffer.from(`req-1\nuser-1\n${ts}\n${hash}`), privateKey).toString("hex");
    return new Request(`https://jockai.ai/api/webhooks/fal${query}`, {
      method: "POST",
      body,
      headers: {
        "x-fal-webhook-request-id": "req-1",
        "x-fal-webhook-user-id": "user-1",
        "x-fal-webhook-timestamp": ts,
        "x-fal-webhook-signature": sig,
      },
    });
  }
  const serveJwks = () => {
    globalThis.fetch = vi.fn(async () => json({ keys: [publicKey.export({ format: "jwk" })] })) as typeof fetch;
  };

  it("accepts a signed result and acknowledges it", async () => {
    serveJwks();
    const res = await falWebhook(signedRequest(JSON.stringify({ request_id: REQ_ID, status: "OK", payload: { video: { url: "https://v3.fal.media/x.mp4" } } })));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, delivered: false });
  });

  it("rejects bad signatures, junk payloads and answers 503 when JWKS is down", async () => {
    serveJwks();
    const good = signedRequest(JSON.stringify({ request_id: REQ_ID, status: "OK" }));
    const tampered = new Request(good.url, { method: "POST", headers: good.headers, body: JSON.stringify({ request_id: REQ_ID, status: "ERROR" }) });
    expect((await falWebhook(tampered)).status).toBe(401);
    expect((await falWebhook(signedRequest(JSON.stringify({ nope: true })))).status).toBe(400);
    __resetFalJwksCache();
    globalThis.fetch = vi.fn(async () => new Response("down", { status: 502 })) as typeof fetch;
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await falWebhook(signedRequest(JSON.stringify({ request_id: REQ_ID, status: "OK" })))).status).toBe(503);
    spy.mockRestore();
  });

  it("completes the Trigger.dev waitpoint named in ?token= only when Trigger is configured", async () => {
    expect(parseWaitToken("waitpoint_abc12345")).toBe("waitpoint_abc12345");
    expect(parseWaitToken("../../etc")).toBeNull();
    const completer = vi.fn(async () => {});
    const payload = { request_id: REQ_ID, status: "OK" as const, payload: { a: 1 } };
    expect(await handleFalResult(payload, "waitpoint_abc12345", completer)).toEqual({ delivered: false });
    process.env.TRIGGER_SECRET_KEY = "tr_dev_x";
    expect(await handleFalResult(payload, "waitpoint_abc12345", completer)).toEqual({ delivered: true });
    expect(completer).toHaveBeenCalledWith("waitpoint_abc12345", { requestId: REQ_ID, ok: true, result: { a: 1 }, error: null });
  });
});
