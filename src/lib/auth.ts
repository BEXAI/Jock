// Better Auth: Drizzle adapter + Organization plugin. Sessions live in httpOnly,
// secure, sameSite=lax cookies. Rate limiting is backed by the database, not
// per-instance memory, so it holds across serverless instances.
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { organization } from "better-auth/plugins";
import { nextCookies } from "better-auth/next-js";
import { getDb } from "./db/client";
import * as schema from "./db/schema";

const googleConfigured = Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);

// The app's public URL: OAuth redirect URIs and the error page are built from it, and its origin is
// trusted. Set BETTER_AUTH_URL when a custom domain serves the app (https://jockai.ai); otherwise use
// Render's RENDER_EXTERNAL_URL (https://<name>.onrender.com, set at build and run time).
const baseURL = process.env.BETTER_AUTH_URL || process.env.RENDER_EXTERNAL_URL || undefined;

// Render keeps serving the onrender.com URL after a custom domain is added, so trust all
// configured public origins (BETTER_AUTH_URL, NEXT_PUBLIC_APP_URL, RENDER_EXTERNAL_URL).
const trustedOrigins = [
  ...new Set(
    [process.env.BETTER_AUTH_URL, process.env.NEXT_PUBLIC_APP_URL, process.env.RENDER_EXTERNAL_URL].filter(
      (url): url is string => Boolean(url),
    ),
  ),
];

export const auth = betterAuth({
  baseURL,
  trustedOrigins,
  secret: process.env.BETTER_AUTH_SECRET,
  database: drizzleAdapter(getDb(), { provider: "pg", schema }),
  emailAndPassword: { enabled: true },
  socialProviders: googleConfigured
    ? {
        google: {
          clientId: process.env.GOOGLE_CLIENT_ID!,
          clientSecret: process.env.GOOGLE_CLIENT_SECRET!,
        },
      }
    : {},
  advanced: {
    useSecureCookies: process.env.NODE_ENV === "production",
    defaultCookieAttributes: { httpOnly: true, sameSite: "lax" },
    // Cloudflare (in front of Render) sets cf-connecting-ip; clients can forge x-forwarded-for, which
    // would let them dodge the sign-in rate limit. The fallback only matters without Cloudflare.
    ipAddress: { ipAddressHeaders: ["cf-connecting-ip", "x-forwarded-for"] },
  },
  rateLimit: { enabled: true, storage: "database" },
  plugins: [organization(), nextCookies()],
});

export type Session = typeof auth.$Infer.Session;
