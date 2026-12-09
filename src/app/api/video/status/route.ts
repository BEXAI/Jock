import { z } from "zod";
import {
  assertHappyWanHandle,
  getHappyWanResult,
  getHappyWanStatus,
  HappyWanError,
} from "@/lib/ai/providers/happywan";
import { isAuthRequired } from "@/lib/ai/server-keys";
import { clientIp, createRateLimiter } from "@/lib/http/rate-limit";

const MAX_BODY_BYTES = 16_384;
const videoStatusRateLimiter = createRateLimiter({ limit: 60, windowMs: 60_000 });

const HandleSchema = z.object({
  endpoint: z.string().min(1).max(200),
  requestId: z.string().min(8).max(64),
});

export async function POST(req: Request) {
  let userId: string | null = null;
  if (isAuthRequired()) {
    let session: { user?: { id: string } } | null = null;
    try {
      const { auth } = await import("@/lib/auth");
      session = await auth.api.getSession({ headers: req.headers });
    } catch {
      return Response.json({ error: "Sign-in is not configured on this server yet." }, { status: 503 });
    }
    if (!session?.user) {
      return Response.json({ error: "Unauthorized." }, { status: 401 });
    }
    userId = session.user.id;
  }

  const limit = videoStatusRateLimiter.check(userId ? `user:${userId}` : `ip:${clientIp(req)}`);
  if (!limit.ok) {
    return Response.json(
      { error: `Too many status checks. Try again in ${limit.retryAfterSec}s.` },
      { status: 429, headers: { "retry-after": String(limit.retryAfterSec) } },
    );
  }

  if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) {
    return Response.json({ error: "Request body too large." }, { status: 413 });
  }

  let body: unknown;
  try {
    const raw = await req.text();
    if (Buffer.byteLength(raw) > MAX_BODY_BYTES) {
      return Response.json({ error: "Request body too large." }, { status: 413 });
    }
    body = JSON.parse(raw);
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const parsed = HandleSchema.safeParse(body);
  if (!parsed.success) {
    return Response.json({ error: "Invalid HappyWan job handle." }, { status: 400 });
  }

  const handle = parsed.data;
  try {
    assertHappyWanHandle(handle);
  } catch (err) {
    return Response.json({ error: err instanceof Error ? err.message : "Invalid job handle." }, { status: 400 });
  }

  try {
    const status = await getHappyWanStatus(handle, { logs: true });
    const checkedAtIso = new Date().toISOString();
    if (status.status !== "COMPLETED") {
      return Response.json(
        {
          status: status.status,
          queuePosition: status.queuePosition,
          logs: status.logs ?? [],
          checkedAtIso,
        },
        { headers: { "cache-control": "no-store" } },
      );
    }

    const video = await getHappyWanResult(handle);
    return Response.json(
      { status: "COMPLETED", queuePosition: 0, logs: status.logs ?? [], checkedAtIso, video },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (err) {
    if (err instanceof HappyWanError) {
      const status = err.statusCode && err.statusCode >= 400 && err.statusCode < 600 ? err.statusCode : 502;
      return Response.json(
        { status: "FAILED", error: err.message, retryable: err.retryable },
        { status, headers: { "cache-control": "no-store" } },
      );
    }
    return Response.json(
      { status: "FAILED", error: err instanceof Error ? err.message : "Video status check failed.", retryable: true },
      { status: 502, headers: { "cache-control": "no-store" } },
    );
  }
}
