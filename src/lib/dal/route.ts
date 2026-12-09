import "server-only";
import { ZodError } from "zod";
import type { Db } from "@/lib/db/client";
import { dalErrorResponse } from "./errors";
import { requireWorkspace, type RequireWorkspaceOptions, type WorkspaceContext } from "./workspace";

/** Thrown when the request body is too big (413). */
export class PayloadTooLargeError extends Error {}

/** Thrown when the request body isn't usable (400). */
export class BadRequestError extends Error {}

/**
 * Wraps a tenant-scoped Route Handler: authorizes through the DAL, hands over the workspace
 * context and a DB handle, and maps errors to JSON (400 validation, 401/403/404/503 DAL, 413).
 * Unexpected errors become a generic 500 with the detail kept in the server log.
 */
export async function withWorkspace(
  req: Request,
  handler: (ctx: WorkspaceContext, db: Db) => Promise<Response>,
  opts: RequireWorkspaceOptions = {},
): Promise<Response> {
  try {
    const ctx = await requireWorkspace(req.headers, opts);
    const db = opts.db ?? (await import("@/lib/db/client")).getDb();
    return await handler(ctx, db);
  } catch (err) {
    const mapped = dalErrorResponse(err);
    if (mapped) return mapped;
    if (err instanceof BadRequestError) return Response.json({ error: err.message }, { status: 400 });
    if (err instanceof ZodError) {
      return Response.json({ error: "Invalid request.", issues: err.issues.map((i) => i.message) }, { status: 400 });
    }
    if (err instanceof PayloadTooLargeError || (err as Error)?.name === "ThreadTooLargeError") {
      return Response.json({ error: (err as Error).message || "Too large." }, { status: 413 });
    }
    console.error("[workspace route]", err);
    return Response.json({ error: "Something went wrong." }, { status: 500 });
  }
}

/** Reads a JSON body with a byte cap. */
export async function readJson(req: Request, maxBytes: number): Promise<unknown> {
  const declared = Number(req.headers.get("content-length") ?? 0);
  if (declared > maxBytes) throw new PayloadTooLargeError("Request body too large.");
  const text = await req.text();
  if (Buffer.byteLength(text) > maxBytes) throw new PayloadTooLargeError("Request body too large.");
  try {
    return JSON.parse(text);
  } catch {
    throw new BadRequestError("Body must be JSON.");
  }
}
