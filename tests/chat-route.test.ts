import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { POST } from "@/app/api/chat/route";
import { GET as healthGet } from "@/app/api/health/route";
import { DEFAULT_COMPOSER_STATE } from "@/lib/composer/schema";

const ORIGINAL_ENV = { ...process.env };

beforeEach(() => {
  delete process.env.NEXT_PUBLIC_REQUIRE_AUTH;
  delete process.env.GEMINI_API_KEY;
  delete process.env.GOOGLE_GENERATIVE_AI_API_KEY;
  delete process.env.GOOGLE_API_KEY;
});

afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

describe("/api/chat (direct server-key mode)", () => {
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
  it("reports authRequired=false by default and detects configured GEMINI_API_KEY without exposing it", async () => {
    process.env.GEMINI_API_KEY = "super-secret-value";
    const res = await healthGet();
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain("super-secret-value");
    const body = JSON.parse(text) as { ok: boolean; authRequired: boolean; providers: { gemini: boolean } };
    expect(body.ok).toBe(true);
    expect(body.authRequired).toBe(false);
    expect(body.providers.gemini).toBe(true);
  });
});
