import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { chatRateLimiter, POST } from "@/app/api/chat/route";
import { GET as healthGet } from "@/app/api/health/route";
import {
  extractGeminiError,
  getCircuitSnapshot,
  recordModelFailure,
  resetGeminiRouterCircuits,
  selectChatModels,
  selectImageModels,
} from "@/lib/ai/gemini-router";
import { DEFAULT_COMPOSER_STATE } from "@/lib/composer/schema";

const ORIGINAL_ENV = { ...process.env };
const ORIGINAL_FETCH = globalThis.fetch;

beforeEach(() => {
  delete process.env.NEXT_PUBLIC_REQUIRE_AUTH;
  delete process.env.GEMINI_API_KEY;
  delete process.env.GOOGLE_GENERATIVE_AI_API_KEY;
  delete process.env.GOOGLE_API_KEY;
  delete process.env.JOCKAI_CHAT_MODEL;
  resetGeminiRouterCircuits();
  chatRateLimiter.reset();
});

afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
  globalThis.fetch = ORIGINAL_FETCH;
  resetGeminiRouterCircuits();
});

describe("Gemini fast inference router", () => {
  it("routes to Gemini 4 first with a free-tier fallback and demotes circuit-broken models", () => {
    expect(selectChatModels("fast")).toEqual(["gemini-4-hydrogen", "gemini-3.5-flash-lite"]);
    expect(selectChatModels("studio")).toEqual(["gemini-4-neon", "gemini-4-hydrogen", "gemini-3.5-flash-lite"]);

    recordModelFailure("gemini-4-hydrogen", new Error("503 Service Unavailable: high demand"));
    expect(selectChatModels("fast")[0]).toBe("gemini-3.5-flash-lite");
    expect(getCircuitSnapshot()["gemini-4-hydrogen"]).toBeDefined();
  });

  it("uses Nano Banana 3 as the only image model", () => {
    expect(selectImageModels()).toEqual(["gemini-nano-banana-3"]);
  });

  it("redacts API keys and avoids failing over on invalid API key errors", () => {
    const info = extractGeminiError(new Error("API_KEY_INVALID for key AIzaTestSecret123"), "AIzaTestSecret123");
    expect(info.failover).toBe(false);
    expect(info.message).not.toContain("AIzaTestSecret123");
    expect(info.message).toContain("[redacted]");
  });
});

describe("/api/chat (direct server-key mode & live failover)", () => {
  it("does not require sign-in by default and returns 503 when GEMINI_API_KEY is unset", async () => {
    const req = new Request("http://localhost:3000/api/chat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        messages: [{ id: "m1", role: "user", parts: [{ type: "text", text: "Hello" }] }],
        composer: DEFAULT_COMPOSER_STATE,
      }),
    });

    const res = await POST(req);
    expect(res.status).toBe(503);
    const body = (await res.json()) as { error: string };
    expect(body.error).toContain("GEMINI_API_KEY");
  });

  it("automatically fails over when the primary model returns 404/503 and streams the healthy model's reply", async () => {
    process.env.GEMINI_API_KEY = "test-gemini-key";
    const calledUrls: string[] = [];

    globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      calledUrls.push(url);
      if (url.includes("gemini-4-hydrogen:")) {
        return new Response(
          JSON.stringify({ error: { code: 503, message: "The model is overloaded. Please try again later.", status: "UNAVAILABLE" } }),
          { status: 503, headers: { "content-type": "application/json" } },
        );
      }
      const sse = `data: ${JSON.stringify({
        candidates: [{ content: { role: "model", parts: [{ text: "Hey! What are we creating today?" }] }, finishReason: "STOP" }],
      })}\n\n`;
      return new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } });
    }) as typeof fetch;

    const req = new Request("http://localhost:3000/api/chat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        messages: [{ id: "m1", role: "user", parts: [{ type: "text", text: "hello" }] }],
        composer: DEFAULT_COMPOSER_STATE,
      }),
    });

    const res = await POST(req);
    expect(res.status).toBe(200);
    const bodyText = await res.text();
    expect(bodyText).toContain("Hey! What are we creating today?");
    expect(bodyText).not.toContain("An error occurred.");
    expect(calledUrls.some((u) => u.includes("gemini-4-hydrogen:"))).toBe(true);
    expect(calledUrls.some((u) => u.includes("gemini-3.5-flash-lite:"))).toBe(true);
  });

  it("rejects blocking composer constraints (Meta Error 36003) with 422", async () => {
    process.env.GEMINI_API_KEY = "test-key";
    const req = new Request("http://localhost:3000/api/chat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        messages: [{ id: "m1", role: "user", parts: [{ type: "text", text: "Carousel" }] }],
        composer: { ...DEFAULT_COMPOSER_STATE, platform: "ig_carousel_api", aspect: "3:4", publish: "publish_now" },
      }),
    });

    const res = await POST(req);
    expect(res.status).toBe(422);
  });

  it("rejects empty messages payload with 400", async () => {
    const req = new Request("http://localhost:3000/api/chat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ messages: [] }),
    });

    const res = await POST(req);
    expect(res.status).toBe(400);
  });
});

describe("/api/health", () => {
  it("reports authRequired=false, configured Gemini key, and routing order without exposing secrets", async () => {
    process.env.GEMINI_API_KEY = "super-secret-value";
    const res = await healthGet();
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain("super-secret-value");
    const body = JSON.parse(text) as {
      ok: boolean;
      authRequired: boolean;
      providers: { gemini: boolean };
      routing: { chatModels: string[] };
    };
    expect(body.ok).toBe(true);
    expect(body.authRequired).toBe(false);
    expect(body.providers.gemini).toBe(true);
    expect(body.routing.chatModels[0]).toBe("gemini-4-hydrogen");
  });
});
