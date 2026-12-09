// GET  /api/threads        list the signed-in user's threads in the active workspace
// POST /api/threads        create or replace one thread ({ id, title, composer?, messages })
import { readJson, withWorkspace } from "@/lib/dal/route";
import { MAX_THREAD_JSON_BYTES, listThreads, saveThread, type SaveThreadInput } from "@/lib/dal/threads";

export async function GET(req: Request) {
  return withWorkspace(req, async (ctx, db) => {
    const limit = Number(new URL(req.url).searchParams.get("limit") ?? 50) || 50;
    return Response.json({ threads: await listThreads(db, ctx, limit) });
  });
}

export async function POST(req: Request) {
  return withWorkspace(req, async (ctx, db) => {
    const body = (await readJson(req, MAX_THREAD_JSON_BYTES * 2)) as SaveThreadInput;
    return Response.json({ thread: await saveThread(db, ctx, body) });
  });
}
