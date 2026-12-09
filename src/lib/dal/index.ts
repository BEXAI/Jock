import "server-only";

// Data access layer: the only place Route Handlers, Server Actions and Server Components get
// session and tenant data from (spec §9.1). proxy.ts is never the auth boundary.
export * from "./errors";
export { authConfigured, getViewer, requireViewer, type Viewer } from "./session";
export {
  ORG_ROLES,
  getMembershipRole,
  parseRole,
  requireWorkspace,
  toViewerDto,
  type OrgRole,
  type RequireWorkspaceOptions,
  type WorkspaceContext,
} from "./workspace";
