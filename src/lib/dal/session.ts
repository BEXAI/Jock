import "server-only";
import { NotConfiguredError, UnauthorizedError } from "./errors";

/** The signed-in user, as the rest of the server sees it. Never carries tokens or secrets. */
export interface Viewer {
  userId: string;
  email: string;
  name: string | null;
  activeOrganizationId: string | null;
}

/** True when the server has a database and an auth secret, so Better Auth sessions can exist. */
export function authConfigured(): boolean {
  return Boolean(process.env.DATABASE_URL && process.env.BETTER_AUTH_SECRET);
}

/**
 * Resolves the Better Auth session from request headers (cookies).
 * Returns null when nobody is signed in or auth isn't configured on this server.
 * `@/lib/auth` is imported lazily because it opens the database at load time.
 */
export async function getViewer(headers: Headers): Promise<Viewer | null> {
  if (!authConfigured()) return null;
  const { auth } = await import("@/lib/auth");
  const session = await auth.api.getSession({ headers });
  if (!session?.user) return null;
  const s = session.session as { activeOrganizationId?: string | null };
  return {
    userId: session.user.id,
    email: session.user.email,
    name: session.user.name ?? null,
    activeOrganizationId: s.activeOrganizationId ?? null,
  };
}

/** Like getViewer, but throws 401 (or 503 when the server has no auth backend). */
export async function requireViewer(
  headers: Headers,
  resolve: (h: Headers) => Promise<Viewer | null> = getViewer,
): Promise<Viewer> {
  if (resolve === getViewer && !authConfigured()) throw new NotConfiguredError("Sign-in is not configured on this server yet.");
  const viewer = await resolve(headers);
  if (!viewer) throw new UnauthorizedError();
  return viewer;
}
