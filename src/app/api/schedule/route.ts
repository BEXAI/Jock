// GET  /api/schedule?from=ISO&to=ISO  posts in a range (max 62 days) for the calendar
// POST /api/schedule                  create a draft or scheduled post
import { readJson, withWorkspace } from "@/lib/dal/route";
import { createPost, listPosts, type CreatePostInput } from "@/lib/schedule/posts";

async function pool() {
  return (await import("@/lib/db/client")).getPool();
}

export async function GET(req: Request) {
  return withWorkspace(req, async (ctx) => {
    const q = new URL(req.url).searchParams;
    const now = new Date();
    const from = q.get("from") ?? new Date(now.getFullYear(), now.getMonth(), 1).toISOString();
    const to = q.get("to") ?? new Date(now.getFullYear(), now.getMonth() + 1, 1).toISOString();
    return Response.json({ posts: await listPosts(await pool(), ctx, from, to) });
  });
}

export async function POST(req: Request) {
  return withWorkspace(req, async (ctx) => {
    const body = (await readJson(req, 200_000)) as CreatePostInput;
    return Response.json({ post: await createPost(await pool(), ctx, body) }, { status: 201 });
  });
}
