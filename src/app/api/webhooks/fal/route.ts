// POST /api/webhooks/fal: fal.ai job-completion webhooks (spec §9.3).
// Verifies the Ed25519 signature over the raw body before trusting anything, then completes the
// Trigger.dev waitpoint named in ?token=. Never redirects: fal treats a 3xx as a permanent failure.
import { FalWebhookPayloadSchema, handleFalResult, parseWaitToken } from "@/lib/webhooks/fal-handler";
import { verifyFalWebhook } from "@/lib/webhooks/verify-fal";

const MAX_BODY_BYTES = 5_000_000;

export async function POST(req: Request) {
  if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) {
    return Response.json({ error: "Too large." }, { status: 413 });
  }
  const raw = Buffer.from(await req.arrayBuffer());
  if (raw.byteLength > MAX_BODY_BYTES) return Response.json({ error: "Too large." }, { status: 413 });

  let valid = false;
  try {
    valid = await verifyFalWebhook(req.headers, raw);
  } catch (err) {
    console.error("[fal webhook] verification unavailable:", (err as Error).message);
    // fal retries on 5xx, so a JWKS outage doesn't lose results.
    return Response.json({ error: "Verification unavailable." }, { status: 503 });
  }
  if (!valid) return Response.json({ error: "Invalid signature." }, { status: 401 });

  let json: unknown;
  try {
    json = JSON.parse(raw.toString("utf8"));
  } catch {
    return Response.json({ error: "Body must be JSON." }, { status: 400 });
  }
  const payload = FalWebhookPayloadSchema.safeParse(json);
  if (!payload.success) return Response.json({ error: "Unexpected payload." }, { status: 400 });

  const token = parseWaitToken(new URL(req.url).searchParams.get("token"));
  try {
    const { delivered } = await handleFalResult(payload.data, token);
    return Response.json({ ok: true, delivered });
  } catch (err) {
    console.error("[fal webhook] delivery failed:", (err as Error).message);
    return Response.json({ error: "Delivery failed." }, { status: 500 });
  }
}
