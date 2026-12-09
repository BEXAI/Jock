import { z } from "zod";
import { assertHappyWanHandle, cancelHappyWan, HappyWanError } from "@/lib/ai/providers/happywan";
import { isAuthRequired } from "@/lib/ai/server-keys";

const HandleSchema = z.object({
  endpoint: z.string().min(1).max(200),
  requestId: z.string().min(8).max(64),
});

export async function POST(req: Request) {
  if (isAuthRequired()) {
    const { auth } = await import("@/lib/auth");
    const session = await auth.api.getSession({ headers: req.headers });
    if (!session?.user) {
      return Response.json({ error: "Unauthorized." }, { status: 401 });
    }
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const parsed = HandleSchema.safeParse(body);
  if (!parsed.success) {
    return Response.json({ error: "Invalid HappyWan job handle." }, { status: 400 });
  }

  try {
    assertHappyWanHandle(parsed.data);
    await cancelHappyWan(parsed.data);
    return Response.json({ ok: true });
  } catch (err) {
    if (err instanceof HappyWanError) {
      return Response.json({ ok: false, error: err.message }, { status: err.statusCode ?? 400 });
    }
    return Response.json({ ok: false, error: "Could not cancel video job." }, { status: 502 });
  }
}
