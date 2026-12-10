import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const getSession = vi.fn();
vi.mock("@/lib/auth", () => ({ auth: { api: { getSession } } }));

import { chatRateLimiter, POST } from "@/app/api/chat/route";
import { requiresAuth } from "@/lib/auth-mode";
import { compactMessagesForRequest, MAX_CHAT_BODY_BYTES, MAX_CHAT_MESSAGES, STRIPPED_IMAGE_URL } from "@/lib/chat/payload";
import { clientIp, createRateLimiter } from "@/lib/http/rate-limit";
import { DEFAULT_COMPOSER_STATE } from "@/lib/composer/schema";
import type { JockaiUIMessage } from "@/types/chat";

const ORIGINAL_ENV = { ...process.env };
const getEnv = () => process.env as Record<string, string | undefined>;

beforeEach(() => {
  const env = getEnv();
  delete env.NEXT_PUBLIC_REQUIRE_AUTH;
  delete env.GEMINI_API_KEY;
  delete env.GOOGLE_GENERATIVE_AI_API_KEY;
  delete env.GOOGLE_API_KEY;
  chatRateLimiter.reset();
  getSession.mockReset();
});

afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

function chatRequest(body: unknown, headers: Record<string, string> = {}) {
  return new Request("http://localhost:3000/api/chat", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

const hello = {
  messages: [{ id: "m1", role: "user", parts: [{ type: "text", text: "Hello" }] }],
  composer: DEFAULT_COMPOSER_STATE,
};

describe("requiresAuth (open by default)", () => {
  it("defaults to false unless NEXT_PUBLIC_REQUIRE_AUTH is set to true", () => {
    const env = getEnv();
    env.NODE_ENV = "production";
    expect(requiresAuth()).toBe(false);
    env.NEXT_PUBLIC_REQUIRE_AUTH = "true";
    expect(requiresAuth()).toBe(true);
    env.NEXT_PUBLIC_REQUIRE_AUTH = "false";
    expect(requiresAuth()).toBe(false);
  });

  it("returns 401 from /api/chat without a session when auth is required", async () => {
    getEnv().NEXT_PUBLIC_REQUIRE_AUTH = "true";
    getSession.mockResolvedValue(null);
    const res = await POST(chatRequest(hello));
    expect(res.status).toBe(401);
  });
});

describe("/api/chat request guards", () => {
  it("rate-limits per client IP with 429 and Retry-After", async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 13; i++) {
      statuses.push((await POST(chatRequest(hello, { "x-forwarded-for": "203.0.113.7" }))).status);
    }
    expect(statuses.slice(0, 12).every((s) => s === 503)).toBe(true); // no Gemini key configured
    expect(statuses[12]).toBe(429);
    const other = await POST(chatRequest(hello, { "x-forwarded-for": "198.51.100.1" }));
    expect(other.status).toBe(503);
  });

  it("keys the limit by user id when signed in", async () => {
    getEnv().NEXT_PUBLIC_REQUIRE_AUTH = "true";
    getSession.mockResolvedValue({ user: { id: "u1" } });
    for (let i = 0; i < 12; i++) await POST(chatRequest(hello, { "x-forwarded-for": `10.0.0.${i}` }));
    const res = await POST(chatRequest(hello, { "x-forwarded-for": "10.0.0.99" }));
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBeTruthy();
  });

  it("rejects bodies over the byte cap with 413", async () => {
    const big = { ...hello, messages: [{ id: "m1", role: "user", parts: [{ type: "text", text: "x".repeat(MAX_CHAT_BODY_BYTES) }] }] };
    const res = await POST(chatRequest(big));
    expect(res.status).toBe(413);
  });

  it("rejects too many messages and malformed messages with 400", async () => {
    const many = { ...hello, messages: Array.from({ length: MAX_CHAT_MESSAGES + 1 }, (_, i) => ({ id: `m${i}`, role: "user", parts: [] })) };
    expect((await POST(chatRequest(many))).status).toBe(400);
    expect((await POST(chatRequest({ ...hello, messages: [{ role: "hacker", parts: [] }] }))).status).toBe(400);
    expect((await POST(chatRequest("{not json"))).status).toBe(400);
  });
});

describe("compactMessagesForRequest", () => {
  it("strips base64 slide images, keeps other data, and caps history length", () => {
    const asset: JockaiUIMessage = {
      id: "a1",
      role: "assistant",
      parts: [
        { type: "text", text: "Here you go" },
        {
          type: "data-generated-asset",
          data: {
            assetId: "ast_1",
            kind: "image",
            title: "Hero",
            platform: "IG",
            aspectRatio: "4:5",
            modelUsed: "nb3",
            slides: [
              { index: 1, imageUrl: "data:image/png;base64,AAAA", mimeType: "image/png" },
              { index: 2, imageUrl: "https://cdn.example/x.png", mimeType: "image/png" },
            ],
            createdAtIso: "2026-12-08T00:00:00Z",
          },
        },
      ],
    };
    const [out] = compactMessagesForRequest([asset]);
    const part = out.parts[1];
    expect(part.type).toBe("data-generated-asset");
    if (part.type !== "data-generated-asset") throw new Error("unreachable");
    expect(part.data.slides[0].imageUrl).toBe(STRIPPED_IMAGE_URL);
    expect(part.data.slides[1].imageUrl).toBe("https://cdn.example/x.png");
    expect(part.data.title).toBe("Hero");
    expect(asset.parts[1]).not.toBe(part); // input not mutated

    const long = Array.from({ length: MAX_CHAT_MESSAGES + 5 }, (_, i) => ({ ...asset, id: `a${i}` }));
    const compacted = compactMessagesForRequest(long);
    expect(compacted).toHaveLength(MAX_CHAT_MESSAGES);
    expect(compacted.at(-1)?.id).toBe(`a${MAX_CHAT_MESSAGES + 4}`);
  });
});

describe("createRateLimiter", () => {
  it("opens a new window after windowMs", () => {
    const rl = createRateLimiter({ limit: 2, windowMs: 1000 });
    expect(rl.check("k", 0).ok).toBe(true);
    expect(rl.check("k", 10).ok).toBe(true);
    expect(rl.check("k", 20).ok).toBe(false);
    expect(rl.check("k", 1000).ok).toBe(true);
  });

  it("bounds memory by evicting keys", () => {
    const rl = createRateLimiter({ limit: 1, windowMs: 60_000, maxKeys: 3 });
    for (const k of ["a", "b", "c", "d"]) rl.check(k, 0);
    expect(rl.check("a", 1).ok).toBe(true); // "a" was evicted, so it starts a fresh window
  });
});

describe("clientIp", () => {
  const ip = (headers: Record<string, string>) => clientIp(new Request("http://localhost/", { headers }));

  it("uses Cloudflare's address and ignores a spoofed x-forwarded-for", () => {
    expect(ip({ "cf-connecting-ip": "198.51.100.9", "x-forwarded-for": "203.0.113.1, 198.51.100.9" })).toBe("198.51.100.9");
  });

  it("without Cloudflare, uses the entry the nearest proxy appended, not the client's", () => {
    expect(ip({ "x-forwarded-for": "203.0.113.1, 198.51.100.9" })).toBe("198.51.100.9");
    expect(ip({})).toBe("unknown");
  });

  it("keeps limiting a client that rotates x-forwarded-for", async () => {
    const send = (i: number) =>
      POST(chatRequest("{bad", { "cf-connecting-ip": "198.51.100.9", "x-forwarded-for": `203.0.113.${i}` }));
    for (let i = 0; i < 12; i++) expect((await send(i)).status).toBe(400);
    expect((await send(12)).status).toBe(429);
  });
});
