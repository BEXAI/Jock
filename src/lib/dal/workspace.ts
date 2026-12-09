import "server-only";
import { and, eq } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import { member } from "@/lib/db/schema";
import { ForbiddenError } from "./errors";
import { getViewer, requireViewer, type Viewer } from "./session";

export const ORG_ROLES = ["owner", "admin", "member"] as const;
export type OrgRole = (typeof ORG_ROLES)[number];

/** Highest-privilege role in Better Auth's role string (it can hold several, comma-separated). */
export function parseRole(raw: string | null | undefined): OrgRole | null {
  if (!raw) return null;
  const roles = raw.split(",").map((r) => r.trim());
  for (const r of ORG_ROLES) if (roles.includes(r)) return r;
  return null;
}

/** The user's role in an organization, or null if they are not a member. */
export async function getMembershipRole(db: Db, organizationId: string, userId: string): Promise<OrgRole | null> {
  const rows = await db
    .select({ role: member.role })
    .from(member)
    .where(and(eq(member.organizationId, organizationId), eq(member.userId, userId)))
    .limit(1);
  return parseRole(rows[0]?.role);
}

export interface WorkspaceContext {
  viewer: Viewer;
  organizationId: string;
  role: OrgRole;
}

export interface RequireWorkspaceOptions {
  /** Defaults to the session's active organization. */
  organizationId?: string;
  /** Roles allowed through. Defaults to every member. */
  allow?: readonly OrgRole[];
  /** Test seams. */
  resolveViewer?: (h: Headers) => Promise<Viewer | null>;
  db?: Db;
}

/**
 * The authorization gate for every tenant-owned read or write (spec §9.1).
 * 401 if signed out, 403 if not a member of the workspace or the role isn't allowed.
 * Every query that follows must filter by the returned organizationId.
 */
export async function requireWorkspace(headers: Headers, opts: RequireWorkspaceOptions = {}): Promise<WorkspaceContext> {
  const viewer = await requireViewer(headers, opts.resolveViewer ?? getViewer);
  const organizationId = opts.organizationId ?? viewer.activeOrganizationId;
  if (!organizationId) throw new ForbiddenError("Pick a workspace first.");

  const db = opts.db ?? (await import("@/lib/db/client")).getDb();
  const role = await getMembershipRole(db, organizationId, viewer.userId);
  if (!role) throw new ForbiddenError();
  const allow = opts.allow ?? ORG_ROLES;
  if (!allow.includes(role)) throw new ForbiddenError("Your role can't do that in this workspace.");
  return { viewer, organizationId, role };
}

/** Minimal client-safe view of the signed-in user. */
export function toViewerDto(v: Viewer) {
  return { id: v.userId, email: v.email, name: v.name, activeOrganizationId: v.activeOrganizationId };
}
