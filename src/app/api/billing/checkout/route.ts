// POST /api/billing/checkout { plan } -> { url }: Stripe Checkout for a subscription or top-up.
// Workspace owners and admins only; the org id comes from the session, never the body.
import { z } from "zod";
import { PLANS, createCheckoutSession, stripeConfigured } from "@/lib/billing/stripe";
import { readJson, withWorkspace } from "@/lib/dal/route";

const Body = z.object({ plan: z.enum(Object.keys(PLANS) as [keyof typeof PLANS, ...(keyof typeof PLANS)[]]) });

export async function POST(req: Request) {
  return withWorkspace(
    req,
    async (ctx) => {
      if (!stripeConfigured()) return Response.json({ error: "Billing is not configured." }, { status: 503 });
      const { plan } = Body.parse(await readJson(req, 10_000));
      const origin = process.env.NEXT_PUBLIC_APP_URL || new URL(req.url).origin;
      const url = await createCheckoutSession({
        plan,
        orgId: ctx.organizationId,
        customerEmail: ctx.viewer.email,
        successUrl: `${origin}/?billing=success`,
        cancelUrl: `${origin}/?billing=cancelled`,
      });
      return Response.json({ url });
    },
    { allow: ["owner", "admin"] },
  );
}
