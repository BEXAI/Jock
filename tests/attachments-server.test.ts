import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { POST as chatPost, chatRateLimiter } from "@/app/api/chat/route";
import { POST as presignPost } from "@/app/api/uploads/presign/route";
import {
  buildTurnAssetRegistry,
  prepareMessagesForGemini,
  stripOrphanToolCalls,
} from "@/lib/ai/attachments-server";
import { ensureHttpsAssetUrl, ensureInlineImageBase64, isAllowedMediaHttpsUrl } from "@/lib/ai/media-host";
import { DEFAULT_COMPOSER_STATE } from "@/lib/composer/schema";
import type { JockaiUIMessage } from "@/types/chat";

const ORIGINAL_ENV = { ...process.env };
const ORIGINAL_FETCH = globalThis.fetch;

beforeEach(() => {
  delete process.env.NEXT_PUBLIC_REQUIRE_AUTH;
  delete process.env.R2_ACCOUNT_ID;
  delete process.env.R2_ACCESS_KEY_ID;
  delete process.env.R2_SECRET_ACCESS_KEY;
  delete process.env.R2_BUCKET_NAME;
  process.env.NEXT_PUBLIC_MEDIA_CDN_URL = "https://media.jockai.ai";
  process.env.FAL_KEY = "test-fal-key";
  chatRateLimiter.reset();
});

afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
  globalThis.fetch = ORIGINAL_FETCH;
});

describe("SSRF allowlist and HTTPS media hoster", () => {
  it("allows fal.media and configured R2 CDN hosts while rejecting arbitrary or private URLs", () => {
    expect(isAllowedMediaHttpsUrl("https://v3.fal.media/files/abc.mp4")).toBe(true);
    expect(isAllowedMediaHttpsUrl("https://media.jockai.ai/org/uploads/photo.png")).toBe(true);
    expect(isAllowedMediaHttpsUrl("https://evil.example.com/a.png")).toBe(false);
    expect(isAllowedMediaHttpsUrl("http://169.254.169.254/latest/meta-data")).toBe(false);
    expect(isAllowedMediaHttpsUrl("http://v3.fal.media/insecure.png")).toBe(false);
  });

  it("passes trusted HTTPS URLs straight through without re-uploading", async () => {
    const fetchSpy = vi.fn();
    const url = await ensureHttpsAssetUrl(
      { url: "https://v3.fal.media/files/hero.png", mimeType: "image/png" },
      { fetchImpl: fetchSpy as unknown as typeof fetch },
    );
    expect(url).toBe("https://v3.fal.media/files/hero.png");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("uploads data: URLs to fal.ai storage when R2 is not configured", async () => {
    const calls: string[] = [];
    const mockFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      calls.push(`${init?.method ?? "GET"} ${url}`);
      if (url.includes("/storage/upload/initiate")) {
        return new Response(
          JSON.stringify({
            upload_url: "https://upload.fal.media/signed-put",
            file_url: "https://v3.fal.media/files/uploaded-123.png",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("", { status: 200 });
    });

    const url = await ensureHttpsAssetUrl(
      { url: "data:image/png;base64,iVBORw0KGgo=", mimeType: "image/png", filename: "photo.png" },
      { fetchImpl: mockFetch as unknown as typeof fetch, skipExifNormalize: true },
    );
    expect(url).toBe("https://v3.fal.media/files/uploaded-123.png");
    expect(calls[0]).toContain("POST https://rest.alpha.fal.ai/storage/upload/initiate");
    expect(calls[1]).toBe("PUT https://upload.fal.media/signed-put");
  });

  it("converts allowed HTTPS images into base64 for Google inlineData", async () => {
    const mockFetch = vi.fn(async () =>
      new Response(Buffer.from("png-bytes"), { status: 200, headers: { "content-type": "image/png" } }),
    );
    const out = await ensureInlineImageBase64(
      { url: "https://v3.fal.media/files/a.png", mimeType: "image/png" },
      { fetchImpl: mockFetch as unknown as typeof fetch, skipExifNormalize: true },
    );
    expect(out.mimeType).toBe("image/png");
    expect(Buffer.from(out.base64, "base64").toString("utf8")).toBe("png-bytes");
  });
});

describe("TurnAssetRegistry", () => {
  it("indexes active-turn uploads first as Image1/Video1, filters untrusted URLs, and inherits prior generated assets", () => {
    const messages: JockaiUIMessage[] = [
      {
        id: "m1",
        role: "assistant",
        parts: [
          {
            type: "data-generated-asset",
            data: {
              assetId: "ast_1",
              kind: "image",
              title: "Previous Hero",
              platform: "IG Post",
              aspectRatio: "4:5",
              modelUsed: "fal:google/nano-banana-3",
              slides: [{ index: 1, imageUrl: "https://v3.fal.media/files/prev.png", mimeType: "image/png" }],
              createdAtIso: "2026-12-09T09:00:00Z",
            },
          },
        ],
      },
      {
        id: "m2",
        role: "user",
        parts: [
          { type: "file", mediaType: "image/jpeg", filename: "selfie.jpg", url: "data:image/jpeg;base64,/9j/4AAQ" },
          { type: "file", mediaType: "image/png", filename: "evil.png", url: "https://evil.example.com/ssrf.png" },
          { type: "file", mediaType: "video/mp4", filename: "clip.mp4", url: "https://v3.fal.media/files/clip.mp4" },
          { type: "text", text: "Modify my selfie and extend the video" },
        ],
      },
    ];

    const reg = buildTurnAssetRegistry(messages);
    expect(reg.activeTurnImages.map((i) => i.refId)).toEqual(["Image1"]);
    expect(reg.images.map((i) => [i.refId, i.filename])).toEqual([
      ["Image1", "selfie.jpg"],
      ["Image2", "Previous Hero.png"],
    ]);
    expect(reg.activeTurnVideos.map((v) => v.refId)).toEqual(["Video1"]);
    expect(reg.get("image1")?.filename).toBe("selfie.jpg");
    expect(reg.formatPromptManifest()).toContain("- Image1: selfie.jpg");
    expect(reg.formatPromptManifest()).toContain("- Video1: clip.mp4");
  });
});

describe("POST /api/uploads/presign", () => {
  it("returns 503 configured=false cleanly when R2 is not configured", async () => {
    const req = new Request("http://localhost:3000/api/uploads/presign", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ fileName: "demo.mp4", contentType: "video/mp4", sizeBytes: 1024 }),
    });
    const res = await presignPost(req);
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ configured: false });
  });
});

describe("Regression: MissingToolResultsError & HTTPS image hydration for Gemini", () => {
  it("hydrates active-turn HTTPS images into data: URLs and converts HTTPS videos into text annotations", async () => {
    const messages: JockaiUIMessage[] = [
      {
        id: "m1",
        role: "user",
        parts: [
          { type: "file", mediaType: "image/jpeg", filename: "jar.jpg", url: "https://v3.fal.media/files/jar.jpg" },
          { type: "file", mediaType: "video/mp4", filename: "reel.mp4", url: "https://v3.fal.media/files/reel.mp4" },
          { type: "text", text: "Iterate on both" },
        ],
      },
    ];

    const reg = buildTurnAssetRegistry(messages);
    const mockFetch = vi.fn(async () =>
      new Response(Buffer.from("jpeg-bytes"), { status: 200, headers: { "content-type": "image/jpeg" } }),
    );
    const hydrated = await prepareMessagesForGemini(messages, reg, {
      fetchImpl: mockFetch as unknown as typeof fetch,
      skipExifNormalize: true,
    });

    const p0 = hydrated[0].parts[0];
    expect(p0.type).toBe("file");
    if (p0.type === "file") {
      expect(p0.url).toBe(`data:image/jpeg;base64,${Buffer.from("jpeg-bytes").toString("base64")}`);
    }
    expect(hydrated[0].parts[1]).toEqual({
      type: "text",
      text: '[Attached Video1: reel.mp4 (video/mp4) — pass refId "Video1" to generate_social_video]',
    });
  });

  it("strips orphaned tool-call blocks in ModelMessages so MissingToolResultsError never fires", () => {
    const cleaned = stripOrphanToolCalls([
      { role: "user", content: [{ type: "text", text: "first" }] },
      {
        role: "assistant",
        content: [{ type: "tool-call", toolCallId: "call_orphan", toolName: "generate_social_image", input: {} }],
      },
      { role: "user", content: [{ type: "text", text: "second" }] },
    ]);
    expect(cleaned).toHaveLength(2);
    expect(cleaned.map((m) => m.role)).toEqual(["user", "user"]);
  });

  it("recovers from a dangling tool call in thread history AND forwards the attached reference image to Gemini", async () => {
    process.env.GEMINI_API_KEY = "test-gemini-key";
    const captured: { body: { contents?: unknown[]; systemInstruction?: { parts?: Array<{ text?: string }> } } | null } = {
      body: null,
    };

    globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("generativelanguage.googleapis.com")) {
        captured.body = JSON.parse(String(init?.body ?? "{}")) as typeof captured.body;
        const sse = `data: ${JSON.stringify({
          candidates: [
            {
              content: { role: "model", parts: [{ text: "I see the product jar and will create your UGC post!" }] },
              finishReason: "STOP",
            },
          ],
        })}\n\n`;
        return new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } });
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    const req = new Request("http://localhost:3000/api/chat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        messages: [
          { id: "m1", role: "user", parts: [{ type: "text", text: "old prompt" }] },
          {
            id: "m2",
            role: "assistant",
            parts: [
              {
                type: "tool-generate_social_image",
                toolCallId: "call_14502497284558194370",
                state: "input-available",
                input: { title: "aborted", prompt: "aborted" },
              },
            ],
          },
          {
            id: "m3",
            role: "user",
            parts: [
              {
                type: "file",
                mediaType: "image/jpeg",
                filename: "product-jar.jpg",
                url: "data:image/jpeg;base64,/9j/4AAQ",
              },
              { type: "text", text: "Create a UGC post with a female influencer" },
            ],
          },
        ],
        composer: DEFAULT_COMPOSER_STATE,
      }),
    });

    const res = await chatPost(req);
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain("Tool result is missing");
    expect(text).toContain("I see the product jar");

    // Verify Gemini received the reference image as inlineData AND the Image1 manifest.
    const serializedContents = JSON.stringify(captured.body?.contents ?? []);
    expect(serializedContents).toContain('"inlineData"');
    expect(serializedContents).toContain('/9j/4AAQ');
    const sysText = captured.body?.systemInstruction?.parts?.[0]?.text ?? "";
    expect(sysText).toContain("- Image1: product-jar.jpg");
  });
});
