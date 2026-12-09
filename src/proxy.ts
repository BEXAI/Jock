import { NextResponse, type NextRequest } from "next/server";
import { baseSecurityHeaders, buildContentSecurityPolicy, createNonce } from "@/lib/security/headers";

// Header layer only (spec §9.1): per-request CSP nonce for pages plus baseline security headers.
// Never an auth boundary: every Route Handler / Server Action authorizes through src/lib/dal.
export function proxy(request: NextRequest) {
  const isProd = process.env.NODE_ENV === "production";
  const isPage = !request.nextUrl.pathname.startsWith("/api/");

  let response: NextResponse;
  if (isPage) {
    const nonce = createNonce();
    const csp = buildContentSecurityPolicy({
      nonce,
      isDev: process.env.NODE_ENV === "development",
      mediaCdnUrl: process.env.NEXT_PUBLIC_MEDIA_CDN_URL,
    });
    // Next.js reads the nonce from the request's CSP header and stamps it on its own scripts.
    const requestHeaders = new Headers(request.headers);
    requestHeaders.set("x-nonce", nonce);
    requestHeaders.set("Content-Security-Policy", csp);
    response = NextResponse.next({ request: { headers: requestHeaders } });
    response.headers.set("Content-Security-Policy", csp);
  } else {
    response = NextResponse.next();
  }

  for (const [k, v] of Object.entries(baseSecurityHeaders(isProd))) response.headers.set(k, v);
  return response;
}

export const config = {
  matcher: [
    {
      source: "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:png|jpg|jpeg|svg|webp|ico|txt|xml)$).*)",
      missing: [
        { type: "header", key: "next-router-prefetch" },
        { type: "header", key: "purpose", value: "prefetch" },
      ],
    },
  ],
};
