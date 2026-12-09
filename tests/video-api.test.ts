import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { POST as statusPost } from "@/app/api/video/status/route";
import { POST as cancelPost } from "@/app/api/video/cancel/route";
import { GET as healthGet } from "@/app/api/health/route";

const ORIGINAL_ENV = { ...process.env };
const ORIGINAL_FETCH = globalThis.fetch;

beforeEach(() => {
  process.env.NEXT_PUBLIC_REQUIRE_AUTH = "false";
  process.env.FAL_KEY = "test-fal-key";
});

afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
  globalThis.fetch = ORIGINAL_FETCH;
});

describe("/api/video/status and /api/video/cancel (HappyWan)", () => {
  it("rejects non-HappyWan endpoints to prevent SSRF", async () => {
    const req = new Request("http://localhost:3000/api/video/status", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ endpoint: "evil/other-model", requestId: "req-12345678" }),
    });
    const res = await statusPost(req);
    expect(res.status).toBe(400);
  });

  it("returns queue status, position, logs, and heartbeat while IN_QUEUE", async () => {
    globalThis.fetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          status: "IN_QUEUE",
          queue_position: 2,
          logs: [{ message: "Allocating GPU worker..." }],
        }),
        {
          status: 200,
          headers: { "content-type": "application/json" },
        },
      ),
    ) as typeof fetch;

    const req = new Request("http://localhost:3000/api/video/status", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ endpoint: "alibaba/happy-wan/text-to-video", requestId: "req-12345678" }),
    });
    const res = await statusPost(req);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      status: string;
      queuePosition: number;
      logs: string[];
      checkedAtIso: string;
    };
    expect(body.status).toBe("IN_QUEUE");
    expect(body.queuePosition).toBe(2);
    expect(body.logs).toEqual(["Allocating GPU worker..."]);
    expect(typeof body.checkedAtIso).toBe("string");
  });

  it("fetches and returns the finished HappyWan video even when top-level duration is omitted", async () => {
    globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("/status")) {
        return new Response(JSON.stringify({ status: "COMPLETED" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(
        JSON.stringify({
          video: { url: "https://v3.fal.media/files/happywan-demo.mp4", content_type: "video/mp4", duration: 8 },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as typeof fetch;

    const req = new Request("http://localhost:3000/api/video/status", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ endpoint: "alibaba/happy-wan/text-to-video", requestId: "req-12345678" }),
    });
    const res = await statusPost(req);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { status: string; video: { videoUrl: string; durationSec: number } };
    expect(body.status).toBe("COMPLETED");
    expect(body.video.videoUrl).toBe("https://v3.fal.media/files/happywan-demo.mp4");
    expect(body.video.durationSec).toBe(8);
  });

  it("cancels a queued HappyWan job cleanly", async () => {
    globalThis.fetch = vi.fn(async () => new Response("", { status: 202 })) as typeof fetch;

    const req = new Request("http://localhost:3000/api/video/cancel", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ endpoint: "alibaba/happy-wan/text-to-video", requestId: "req-12345678" }),
    });
    const res = await cancelPost(req);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it("reports HappyWan video models in /api/health when FAL_KEY is set", async () => {
    const res = await healthGet();
    const body = (await res.json()) as { routing: { videoModels: string[] } };
    expect(body.routing.videoModels).toContain("fal:alibaba/happy-wan/text-to-video");
  });
});
