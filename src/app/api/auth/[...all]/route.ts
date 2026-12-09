// Better Auth endpoints (sign-up, sign-in, session, Google OAuth callback) at /api/auth/*.
// The browser client in src/lib/auth-client.ts talks to these routes.
//
// `@/lib/auth` opens the database when it loads, so it is imported per request instead of at
// module scope: `next build` loads route modules to collect page data, and a deploy without
// DATABASE_URL (the live Render service today) must still build. Without a database or
// BETTER_AUTH_SECRET these routes answer 503 instead of crashing or erroring.
import { toNextJsHandler } from "better-auth/next-js";

type Handlers = ReturnType<typeof toNextJsHandler>;
let handlers: Handlers | undefined;

async function getHandlers(): Promise<Handlers | null> {
  if (!process.env.DATABASE_URL || !process.env.BETTER_AUTH_SECRET) return null;
  if (!handlers) {
    const { auth } = await import("@/lib/auth");
    handlers = toNextJsHandler(auth);
  }
  return handlers;
}

const notConfigured = () =>
  Response.json({ error: "Sign-in is not configured on this server yet." }, { status: 503 });

export async function GET(req: Request) {
  const h = await getHandlers();
  return h ? h.GET(req) : notConfigured();
}

export async function POST(req: Request) {
  const h = await getHandlers();
  return h ? h.POST(req) : notConfigured();
}
