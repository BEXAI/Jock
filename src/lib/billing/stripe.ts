import "server-only";
import crypto from "node:crypto";
import { z } from "zod";
import { NotConfiguredError } from "@/lib/dal/errors";

// Stripe Billing without the SDK (spec §8): webhook signature verification, plan -> credit
// mapping, and Checkout Session creation over Stripe's form-encoded REST API.
// Credits are granted from webhooks into the Postgres ledger, idempotent on the event id.

export const PLANS = {
  CREATOR: { credits: 600, priceEnv: "STRIPE_PRICE_CREATOR", mode: "subscription" },
  PRO: { credits: 1_800, priceEnv: "STRIPE_PRICE_PRO", mode: "subscription" },
  AGENCY: { credits: 5_200, priceEnv: "STRIPE_PRICE_AGENCY", mode: "subscription" },
  TOPUP_500: { credits: 500, priceEnv: "STRIPE_PRICE_TOPUP_500", mode: "payment" },
} as const;
export type PlanKey = keyof typeof PLANS;

export function stripeConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.STRIPE_SECRET_KEY && env.STRIPE_WEBHOOK_SECRET);
}

/**
 * Verifies a `Stripe-Signature` header (t=…,v1=…) over the raw body: HMAC-SHA256 of
 * `${t}.${body}` with the endpoint secret, constant-time compared, timestamp within tolerance.
 */
export function verifyStripeSignature(
  rawBody: string,
  header: string | null,
  secret: string,
  opts: { toleranceSec?: number; nowSec?: number } = {},
): boolean {
  if (!header || !secret) return false;
  const parts = header.split(",").map((p) => p.trim().split("="));
  const t = parts.find(([k]) => k === "t")?.[1];
  const sigs = parts.filter(([k]) => k === "v1").map(([, v]) => v);
  if (!t || !/^\d+$/.test(t) || sigs.length === 0) return false;
  const now = opts.nowSec ?? Math.floor(Date.now() / 1000);
  if (Math.abs(now - Number(t)) > (opts.toleranceSec ?? 300)) return false;
  const expected = crypto.createHmac("sha256", secret).update(`${t}.${rawBody}`, "utf8").digest();
  return sigs.some((s) => {
    if (!/^[0-9a-f]{64}$/i.test(s)) return false;
    return crypto.timingSafeEqual(expected, Buffer.from(s, "hex"));
  });
}

const EventSchema = z.object({
  id: z.string(),
  type: z.string(),
  data: z.object({ object: z.record(z.string(), z.unknown()) }),
});

export interface CreditGrant {
  orgId: string;
  credits: number;
  idempotencyKey: string;
  reason: string;
}

/**
 * Turns a verified event into a credit grant, or null when the event grants nothing.
 * Checkout sessions and subscription invoices carry `metadata.orgId` and `metadata.plan`
 * (set when the session is created), so grants never trust client input.
 */
export function creditGrantForEvent(raw: unknown): CreditGrant | null {
  const event = EventSchema.parse(raw);
  const obj = event.data.object;
  const meta = (obj.metadata ?? (obj.subscription_details as { metadata?: unknown } | undefined)?.metadata ?? {}) as Record<string, string>;
  const plan = meta.plan as PlanKey | undefined;
  const orgId = meta.orgId;
  if (!plan || !(plan in PLANS) || !orgId) return null;

  if (event.type === "checkout.session.completed") {
    if (obj.payment_status !== "paid" && obj.payment_status !== "no_payment_required") return null;
    // Subscriptions are granted per paid invoice below; the checkout grants one-off top-ups only.
    if (PLANS[plan].mode !== "payment") return null;
    return { orgId, credits: PLANS[plan].credits, idempotencyKey: `stripe:${event.id}`, reason: `top-up ${plan}` };
  }
  if (event.type === "invoice.paid") {
    if (PLANS[plan].mode !== "subscription") return null;
    return { orgId, credits: PLANS[plan].credits, idempotencyKey: `stripe:${event.id}`, reason: `subscription ${plan}` };
  }
  return null;
}

/** Creates a Checkout Session; returns its URL. */
export async function createCheckoutSession(
  args: { plan: PlanKey; orgId: string; customerEmail?: string; successUrl: string; cancelUrl: string },
  opts: { fetchImpl?: typeof fetch; env?: NodeJS.ProcessEnv } = {},
): Promise<string> {
  const env = opts.env ?? process.env;
  const plan = PLANS[args.plan];
  const price = env[plan.priceEnv];
  if (!env.STRIPE_SECRET_KEY || !price) throw new NotConfiguredError("Stripe is not configured for this plan.");
  const form = new URLSearchParams({
    mode: plan.mode,
    "line_items[0][price]": price,
    "line_items[0][quantity]": "1",
    success_url: args.successUrl,
    cancel_url: args.cancelUrl,
    client_reference_id: args.orgId,
    "metadata[orgId]": args.orgId,
    "metadata[plan]": args.plan,
    ...(plan.mode === "subscription"
      ? { "subscription_data[metadata][orgId]": args.orgId, "subscription_data[metadata][plan]": args.plan }
      : {}),
    ...(args.customerEmail ? { customer_email: args.customerEmail } : {}),
  });
  const res = await (opts.fetchImpl ?? fetch)("https://api.stripe.com/v1/checkout/sessions", {
    method: "POST",
    headers: { Authorization: `Bearer ${env.STRIPE_SECRET_KEY}`, "Content-Type": "application/x-www-form-urlencoded" },
    body: form,
  });
  const body = (await res.json().catch(() => ({}))) as { url?: string; error?: { message?: string } };
  if (!res.ok || !body.url) throw new Error(`Stripe checkout failed: ${body.error?.message ?? res.status}`);
  return body.url;
}
