// POST /api/webhooks/stripe: verified, idempotent credit grants (spec §8).
// Duplicate deliveries are no-ops: the ledger dedupes on `stripe:{event.id}`.
import { creditGrantForEvent, stripeConfigured, verifyStripeSignature } from "@/lib/billing/stripe";

export async function POST(req: Request) {
  if (!stripeConfigured() || !process.env.DATABASE_URL) {
    return Response.json({ error: "Billing is not configured." }, { status: 503 });
  }
  if (Number(req.headers.get("content-length") ?? 0) > 1_000_000) {
    return Response.json({ error: "Too large." }, { status: 413 });
  }
  const raw = await req.text();
  if (Buffer.byteLength(raw) > 1_000_000) return Response.json({ error: "Too large." }, { status: 413 });
  if (!verifyStripeSignature(raw, req.headers.get("stripe-signature"), process.env.STRIPE_WEBHOOK_SECRET!)) {
    return Response.json({ error: "Invalid signature." }, { status: 400 });
  }
  let grant;
  try {
    grant = creditGrantForEvent(JSON.parse(raw));
  } catch {
    return Response.json({ error: "Unexpected payload." }, { status: 400 });
  }
  if (!grant) return Response.json({ received: true, granted: false });
  try {
    const { grantCredits } = await import("@/lib/billing/ledger");
    const { applied } = await grantCredits(grant.orgId, grant.credits * 1000, grant.idempotencyKey, { reason: grant.reason });
    return Response.json({ received: true, granted: applied });
  } catch (err) {
    console.error("[stripe webhook] grant failed:", (err as Error).message);
    // 500 makes Stripe retry; the idempotency key keeps the retry safe.
    return Response.json({ error: "Grant failed." }, { status: 500 });
  }
}
