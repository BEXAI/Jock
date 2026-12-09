// PATCH /api/schedule/:id { expectedVersion, scheduledForUtc?, caption?, status? }
// Optimistic locking: a stale expectedVersion returns 409 so drags never clobber newer edits.
import { readJson, withWorkspace } from "@/lib/dal/route";
import { VersionConflictError, updatePost, type UpdatePostInput } from "@/lib/schedule/posts";

export async function PATCH(req: Request, { params }: RouteContext<"/api/schedule/[id]">) {
  const { id } = await params;
  return withWorkspace(req, async (ctx) => {
    const body = (await readJson(req, 100_000)) as UpdatePostInput;
    const { getPool } = await import("@/lib/db/client");
    try {
      return Response.json({ post: await updatePost(getPool(), ctx, id, body) });
    } catch (err) {
      if (err instanceof VersionConflictError) return Response.json({ error: err.message }, { status: 409 });
      throw err;
    }
  });
}
