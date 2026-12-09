// GET    /api/threads/:id   one thread with its messages
// DELETE /api/threads/:id   delete one thread
import { withWorkspace } from "@/lib/dal/route";
import { deleteThread, getThread } from "@/lib/dal/threads";

export async function GET(req: Request, { params }: RouteContext<"/api/threads/[id]">) {
  const { id } = await params;
  return withWorkspace(req, async (ctx, db) => Response.json({ thread: await getThread(db, ctx, id) }));
}

export async function DELETE(req: Request, { params }: RouteContext<"/api/threads/[id]">) {
  const { id } = await params;
  return withWorkspace(req, async (ctx, db) => {
    await deleteThread(db, ctx, id);
    return new Response(null, { status: 204 });
  });
}
