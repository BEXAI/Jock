// Better Auth endpoints (sign-up, sign-in, session, Google OAuth callback) at /api/auth/*.
// The browser client in src/lib/auth-client.ts talks to these routes.
import { toNextJsHandler } from "better-auth/next-js";
import { auth } from "@/lib/auth";

export const { GET, POST } = toNextJsHandler(auth);
