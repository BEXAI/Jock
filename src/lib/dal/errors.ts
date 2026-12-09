// Typed errors the data access layer throws, and their HTTP mapping.
// Route Handlers call `dalErrorResponse` in their catch so every denial looks the same.

export class DalError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "DalError";
    this.status = status;
    this.code = code;
  }
}

export class UnauthorizedError extends DalError {
  constructor(message = "Sign in to continue.") {
    super(401, "unauthorized", message);
  }
}

export class ForbiddenError extends DalError {
  constructor(message = "You don't have access to this workspace.") {
    super(403, "forbidden", message);
  }
}

export class NotFoundError extends DalError {
  constructor(message = "Not found.") {
    super(404, "not_found", message);
  }
}

export class NotConfiguredError extends DalError {
  constructor(message = "This feature is not configured on the server yet.") {
    super(503, "not_configured", message);
  }
}

/** Maps a DalError to a JSON response; returns null for anything else (let it surface as a 500). */
export function dalErrorResponse(err: unknown): Response | null {
  if (!(err instanceof DalError)) return null;
  return Response.json({ error: err.message, code: err.code }, { status: err.status });
}
