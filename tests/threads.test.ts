import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import pg from "pg";
import { GET as listRoute, POST as saveRoute } from "@/app/api/threads/route";
import { NotFoundError } from "@/lib/dal/errors";
import { readJson, withWorkspace } from "@/lib/dal/route";
import type { Viewer } from "@/lib/dal/session";
import {
  ThreadTooLargeError,
  deleteThread,
  getThread,
  listThreads,
  saveThread,
  stripInlineMedia,
} from "@/lib/dal/threads";
import type { WorkspaceContext } from "@/lib/dal/workspace";
import { createDb, type Db } from "@/lib/db/client";
import { TEST_DB_URL } from "./helpers/ledger-db";

const ORIGINAL_ENV = { ...process.env };
afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

const viewerA: Viewer = { userId: "u-thr-a", email: "a@t.test", name: "A", activeOrganizationId: "org-thr-1" };
const ctxA: WorkspaceContext = { viewer: viewerA, organizationId: "org-thr-1", role: "owner" };
const ctxB: WorkspaceContext = {
  viewer: { ...viewerA, userId: "u-thr-b", activeOrganizationId: "org-thr-2" },
  organizationId: "org-thr-2",
  role: "owner",
};
const msg = (id: string, text: string, role: "user" | "assistant" = "user") => ({
  id,
  role,
  parts: [{ type: "text", text }],
});

let pool: pg.Pool;
let db: Db;

beforeAll(async () => {
  pool = new pg.Pool({ connectionString: TEST_DB_URL, max: 2 });
  db = createDb(pool);
  await pool.query(`DELETE FROM chat_threads WHERE organization_id IN ('org-thr-1','org-thr-2')`);
  await pool.query(`DELETE FROM organization WHERE id IN ('org-thr-1','org-thr-2')`);
  await pool.query(`DELETE FROM "user" WHERE id IN ('u-thr-a','u-thr-b')`);
  await pool.query(
    `INSERT INTO "user"(id,name,email,email_verified,created_at,updated_at) VALUES
     ('u-thr-a','A','thr-a@example.test',false,now(),now()),('u-thr-b','B','thr-b@example.test',false,now(),now())`,
  );
  await pool.query(
    `INSERT INTO organization(id,name,slug,created_at) VALUES ('org-thr-1','One','thr-one',now()),('org-thr-2','Two','thr-two',now())`,
  );
  await pool.query(
    `INSERT INTO member(id,organization_id,user_id,role,created_at) VALUES
     ('m-thr-a','org-thr-1','u-thr-a','owner',now()),('m-thr-b','org-thr-2','u-thr-b','owner',now())`,
  );
});

afterAll(async () => {
  await pool.query(`DELETE FROM chat_threads WHERE organization_id IN ('org-thr-1','org-thr-2')`);
  await pool.query(`DELETE FROM organization WHERE id IN ('org-thr-1','org-thr-2')`);
  await pool.query(`DELETE FROM "user" WHERE id IN ('u-thr-a','u-thr-b')`);
  await pool.end();
});

describe("thread persistence (DAL)", () => {
  it("saves, lists newest first, reloads and replaces a thread", async () => {
    await saveThread(db, ctxA, { id: "thread-one", title: "First", messages: [msg("m1", "hi")] });
    await saveThread(db, ctxA, { id: "thread-two", title: "Second", messages: [msg("m1", "yo")] });
    await saveThread(db, ctxA, {
      id: "thread-one",
      title: "First (renamed)",
      messages: [msg("m1", "hi"), msg("m2", "hello!", "assistant")],
    });

    const list = await listThreads(db, ctxA);
    expect(list.map((t) => t.id)).toEqual(["thread-one", "thread-two"]);
    const one = await getThread(db, ctxA, "thread-one");
    expect(one.title).toBe("First (renamed)");
    expect(one.messages).toHaveLength(2);
    expect(one.composer).toMatchObject({ platform: "auto" });
  });

  it("isolates workspaces: no listing, reading, overwriting or deleting across tenants", async () => {
    expect(await listThreads(db, ctxB)).toEqual([]);
    await expect(getThread(db, ctxB, "thread-one")).rejects.toBeInstanceOf(NotFoundError);
    await expect(
      saveThread(db, ctxB, { id: "thread-one", title: "hijack", messages: [msg("x", "pwned")] }),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(deleteThread(db, ctxB, "thread-one")).rejects.toBeInstanceOf(NotFoundError);
    expect((await getThread(db, ctxA, "thread-one")).title).toBe("First (renamed)");
  });

  it("strips inline base64 media before storing and enforces the size cap", async () => {
    const dataUrl = `data:image/png;base64,${"A".repeat(2000)}`;
    expect(stripInlineMedia({ a: [dataUrl, "data:x", "keep"] })).toEqual({ a: ["about:blank#stripped", "data:x", "keep"] });
    await saveThread(db, ctxA, {
      id: "thread-media",
      title: "Media",
      messages: [{ id: "m1", role: "assistant", parts: [{ type: "data-generated-asset", data: { slides: [{ imageUrl: dataUrl }] } }] }],
    });
    expect(JSON.stringify((await getThread(db, ctxA, "thread-media")).messages)).not.toContain("base64");

    const huge = Array.from({ length: 300 }, (_, i) => msg(`m${i}`, "x".repeat(8000)));
    await expect(saveThread(db, ctxA, { id: "thread-huge", title: "Huge", messages: huge })).rejects.toBeInstanceOf(
      ThreadTooLargeError,
    );
  });

  it("validates ids and payloads", async () => {
    await expect(getThread(db, ctxA, "../etc")).rejects.toThrow();
    await expect(saveThread(db, ctxA, { id: "ok-id-1", title: "", messages: [] })).rejects.toThrow();
  });

  it("deletes a thread", async () => {
    await deleteThread(db, ctxA, "thread-two");
    expect((await listThreads(db, ctxA)).map((t) => t.id)).not.toContain("thread-two");
  });
});

describe("thread routes", () => {
  it("answer 503 when auth isn't configured on the server", async () => {
    delete process.env.DATABASE_URL;
    const res = await listRoute(new Request("http://localhost/api/threads"));
    expect(res.status).toBe(503);
    const res2 = await saveRoute(new Request("http://localhost/api/threads", { method: "POST", body: "{}" }));
    expect(res2.status).toBe(503);
  });

  it("withWorkspace maps 401, 400, 413, 404 and hides unexpected errors", async () => {
    const signedOut = await withWorkspace(new Request("http://x"), async () => new Response("no"), {
      resolveViewer: async () => null,
      db,
    });
    expect(signedOut.status).toBe(401);

    const asA = { resolveViewer: async () => viewerA, db };
    const bad = await withWorkspace(
      new Request("http://x", { method: "POST", body: "not json" }),
      async () => {
        await readJson(new Request("http://x", { method: "POST", body: "not json" }), 100);
        return new Response("unreachable");
      },
      asA,
    );
    expect(bad.status).toBe(400);
    const big = await withWorkspace(
      new Request("http://x"),
      async () => {
        await readJson(new Request("http://x", { method: "POST", body: "x".repeat(200) }), 100);
        return new Response("unreachable");
      },
      asA,
    );
    expect(big.status).toBe(413);
    const missing = await withWorkspace(new Request("http://x"), (ctx, d) => getThread(d, ctx, "nope-nope").then(() => new Response()), asA);
    expect(missing.status).toBe(404);

    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const boom = await withWorkspace(new Request("http://x"), async () => {
      throw new Error("db password is hunter2");
    }, asA);
    expect(boom.status).toBe(500);
    expect(await boom.text()).not.toContain("hunter2");
    spy.mockRestore();
  });
});

describe("browser thread sync", () => {
  it("merges local and server threads, newest copy wins, newest first, capped", async () => {
    const { mergeThreads } = await import("@/components/workspace/thread-sync");
    const t = (id: string, updatedAt: number) => ({ id, title: id, updatedAt, messages: [] });
    const merged = mergeThreads([t("a", 5), t("b", 1)], [t("a", 3), t("c", 9)], 2);
    expect(merged.map((x) => [x.id, x.updatedAt])).toEqual([["c", 9], ["a", 5]]);
  });
});
