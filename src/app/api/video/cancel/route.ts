import { z } from "zod";
import { assertHappyWanHandle, cancelHappyWan, HappyWanError } from "@/lib/ai/providers/happywan";
import { isAuthRequired } from "@/lib/ai/server-keys";
import { clientIp, createRateLimiter } from "@/lib/http/rate-limit";

const MAX_BODY_BYTES = 16_384;
const videoCancelRateLimiter = createRateLimiter({ limit: 20, windowMs: 60_000 });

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

  const limit = videoCancelRateLimiter.check(userId ? `user:${userId}` : `ip:${clientIp(req)}`);
  if (!limit.ok) {
    return Response.json(
      { error: `Too many requests. Try again in ${limit.retryAfterSec}s.` },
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

  try {
    assertHappyWanHandle(parsed.data);
    await cancelHappyWan(parsed.data);
    return Response.json({ ok: true });
  } catch (err) {
    if (err instanceof HappyWanError) {
      return Response.json({ ok: false, error: err.message }, { status: err.statusCode ?? 400 });
    }
    return Response.json({ ok: false, error: "Could not cancel video job." }, { status: 502 });
  }
}
