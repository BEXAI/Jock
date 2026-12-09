import crypto from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { S3Client } from "@aws-sdk/client-s3";
import pg from "pg";
import { decryptToken, encryptToken } from "@/lib/crypto/vault";
import { ForbiddenError, NotConfiguredError, UnauthorizedError, dalErrorResponse } from "@/lib/dal/errors";
import { requireViewer, type Viewer } from "@/lib/dal/session";
import { getMembershipRole, parseRole, requireWorkspace, toViewerDto } from "@/lib/dal/workspace";
import { createDb } from "@/lib/db/client";
import { baseSecurityHeaders, buildContentSecurityPolicy, createNonce } from "@/lib/security/headers";
import { R2NotConfiguredError, mediaKey, mirrorToR2, publicMediaUrl, putMedia, readR2Config } from "@/lib/storage/r2";
import { __resetFalJwksCache, verifyFalWebhook } from "@/lib/webhooks/verify-fal";
import { TEST_DB_URL } from "./helpers/ledger-db";

const ORIGINAL_ENV = { ...process.env };
afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
  vi.restoreAllMocks();
});

// ------------------------------------------------------------------------------------------------
describe("security headers (proxy.ts)", () => {
  it("creates 128-bit nonces that differ per call", () => {
    const a = createNonce();
    const b = createNonce();
    expect(Buffer.from(a, "base64")).toHaveLength(16);
    expect(a).not.toBe(b);
  });

  it("builds a strict script policy with the nonce and no unsafe-inline", () => {
    const csp = buildContentSecurityPolicy({ nonce: "abc123", mediaCdnUrl: "https://media.jockai.ai" });
    const script = csp.split("; ").find((d) => d.startsWith("script-src"))!;
    expect(script).toBe("script-src 'self' 'nonce-abc123' 'strict-dynamic'");
    expect(script).not.toContain("unsafe");
    expect(csp).toContain("img-src 'self' blob: data: https://media.jockai.ai");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("upgrade-insecure-requests");
  });

  it("allows eval and websockets only in development, and ignores non-https CDNs", () => {
    const dev = buildContentSecurityPolicy({ nonce: "n", isDev: true, mediaCdnUrl: "http://evil.example" });
    expect(dev).toContain("'unsafe-eval'");
    expect(dev).toContain("ws:");
    expect(dev).not.toContain("evil.example");
    expect(dev).not.toContain("upgrade-insecure-requests");
  });

  it("sets HSTS only in production", () => {
    expect(baseSecurityHeaders(true)).toHaveProperty("Strict-Transport-Security");
    expect(baseSecurityHeaders(false)).not.toHaveProperty("Strict-Transport-Security");
    expect(baseSecurityHeaders(false)["X-Content-Type-Options"]).toBe("nosniff");
  });
});

// ------------------------------------------------------------------------------------------------
describe("token vault (AES-256-GCM)", () => {
  const KEY = "a".repeat(64);

  it("round-trips and uses a fresh IV each time", () => {
    const a = encryptToken("ig-access-token", KEY);
    const b = encryptToken("ig-access-token", KEY);
    expect(a).not.toBe(b);
    expect(a.startsWith("v1:")).toBe(true);
    expect(decryptToken(a, KEY)).toBe("ig-access-token");
  });

  it("rejects tampering, wrong keys, bad envelopes and bad key formats", () => {
    const blob = encryptToken("secret", KEY);
    const [v, iv, tag, ct] = blob.split(":");
    const flipped = Buffer.from(ct, "base64url");
    flipped[0] ^= 1;
    expect(() => decryptToken([v, iv, tag, flipped.toString("base64url")].join(":"), KEY)).toThrow();
    expect(() => decryptToken(blob, "b".repeat(64))).toThrow();
    expect(() => decryptToken(`v2:${iv}:${tag}:${ct}`, KEY)).toThrow(/Unsupported/);
    expect(() => encryptToken("x", "short")).toThrow(/32 bytes/);
  });

  it("reads OAUTH_TOKEN_ENC_KEY from the environment", () => {
    process.env.OAUTH_TOKEN_ENC_KEY = KEY;
    expect(decryptToken(encryptToken("t"))).toBe("t");
  });
});

// ------------------------------------------------------------------------------------------------
describe("fal.ai webhook verifier (Ed25519 JWKS)", () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const jwk = publicKey.export({ format: "jwk" });
  const other = crypto.generateKeyPairSync("ed25519");
  const NOW = 1_800_000_000;

  function signed(body: string, ts = NOW, key = privateKey) {
    const hash = crypto.createHash("sha256").update(body).digest("hex");
    const sig = crypto.sign(null, Buffer.from(`req-1\nuser-1\n${ts}\n${hash}`), key).toString("hex");
    return new Headers({
      "x-fal-webhook-request-id": "req-1",
      "x-fal-webhook-user-id": "user-1",
      "x-fal-webhook-timestamp": String(ts),
      "x-fal-webhook-signature": sig,
    });
  }
  const jwks = (keys: unknown[]) =>
    vi.fn(async () => new Response(JSON.stringify({ keys }), { status: 200 })) as unknown as typeof fetch;

  beforeAll(() => __resetFalJwksCache());
  afterEach(() => __resetFalJwksCache());

  it("accepts a valid signature", async () => {
    const body = '{"status":"OK"}';
    expect(await verifyFalWebhook(signed(body), Buffer.from(body), { fetchImpl: jwks([jwk]), nowSeconds: NOW })).toBe(true);
  });

  it("rejects a tampered body, a foreign key, missing headers and stale timestamps", async () => {
    const body = '{"status":"OK"}';
    const f = jwks([jwk]);
    expect(await verifyFalWebhook(signed(body), Buffer.from('{"status":"ERR"}'), { fetchImpl: f, nowSeconds: NOW })).toBe(false);
    expect(
      await verifyFalWebhook(signed(body, NOW, other.privateKey), Buffer.from(body), { fetchImpl: f, nowSeconds: NOW }),
    ).toBe(false);
    const h = signed(body);
    h.delete("x-fal-webhook-signature");
    expect(await verifyFalWebhook(h, Buffer.from(body), { fetchImpl: f, nowSeconds: NOW })).toBe(false);
    expect(await verifyFalWebhook(signed(body, NOW - 301), Buffer.from(body), { fetchImpl: f, nowSeconds: NOW })).toBe(false);
    expect(await verifyFalWebhook(signed(body, NOW + 301), Buffer.from(body), { fetchImpl: f, nowSeconds: NOW })).toBe(false);
  });

  it("accepts any key in a rotated JWKS and caches it for 24h", async () => {
    const body = "{}";
    const f = jwks([other.publicKey.export({ format: "jwk" }), jwk, { kty: "RSA", n: "x", e: "AQAB" }]);
    expect(await verifyFalWebhook(signed(body), Buffer.from(body), { fetchImpl: f, nowSeconds: NOW })).toBe(true);
    expect(await verifyFalWebhook(signed(body), Buffer.from(body), { fetchImpl: f, nowSeconds: NOW })).toBe(true);
    expect(f).toHaveBeenCalledTimes(1);
  });
});

// ------------------------------------------------------------------------------------------------
describe("data access layer", () => {
  const viewer: Viewer = { userId: "u-dal-1", email: "a@example.com", name: "A", activeOrganizationId: "org-dal-1" };
  let pool: pg.Pool;

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: TEST_DB_URL, max: 2 });
    await pool.query(`DELETE FROM "user" WHERE id IN ('u-dal-1','u-dal-2')`);
    await pool.query(`DELETE FROM organization WHERE id IN ('org-dal-1','org-dal-2')`);
    await pool.query(
      `INSERT INTO "user"(id,name,email,email_verified,created_at,updated_at) VALUES
       ('u-dal-1','A','dal1@example.test',false,now(),now()),('u-dal-2','B','dal2@example.test',false,now(),now())`,
    );
    await pool.query(
      `INSERT INTO organization(id,name,slug,created_at) VALUES
       ('org-dal-1','One','dal-one',now()),('org-dal-2','Two','dal-two',now())`,
    );
    await pool.query(
      `INSERT INTO member(id,organization_id,user_id,role,created_at) VALUES
       ('m-dal-1','org-dal-1','u-dal-1','owner',now()),('m-dal-2','org-dal-2','u-dal-1','member',now())`,
    );
  });
  afterAll(async () => {
    await pool.query(`DELETE FROM organization WHERE id IN ('org-dal-1','org-dal-2')`);
    await pool.query(`DELETE FROM "user" WHERE id IN ('u-dal-1','u-dal-2')`);
    await pool.end();
  });

  const resolveAs = (v: Viewer | null) => async () => v;

  it("parses Better Auth role strings to the highest role", () => {
    expect(parseRole("member,admin")).toBe("admin");
    expect(parseRole("owner")).toBe("owner");
    expect(parseRole("guest")).toBeNull();
    expect(parseRole(null)).toBeNull();
  });

  it("returns 401 when signed out and 503 when auth isn't configured", async () => {
    await expect(requireViewer(new Headers(), resolveAs(null))).rejects.toBeInstanceOf(UnauthorizedError);
    delete process.env.DATABASE_URL;
    await expect(requireViewer(new Headers())).rejects.toBeInstanceOf(NotConfiguredError);
  });

  it("looks up membership roles per organization", async () => {
    const db = createDb(pool);
    expect(await getMembershipRole(db, "org-dal-1", "u-dal-1")).toBe("owner");
    expect(await getMembershipRole(db, "org-dal-2", "u-dal-1")).toBe("member");
    expect(await getMembershipRole(db, "org-dal-1", "u-dal-2")).toBeNull();
  });

  it("requireWorkspace enforces membership, active org and role", async () => {
    const db = createDb(pool);
    const ok = await requireWorkspace(new Headers(), { resolveViewer: resolveAs(viewer), db });
    expect(ok).toMatchObject({ organizationId: "org-dal-1", role: "owner" });

    await expect(
      requireWorkspace(new Headers(), { resolveViewer: resolveAs({ ...viewer, userId: "u-dal-2" }), db }),
    ).rejects.toBeInstanceOf(ForbiddenError);
    // No active org: falls back to the user's oldest membership.
    expect(await requireWorkspace(new Headers(), { resolveViewer: resolveAs({ ...viewer, activeOrganizationId: null }), db })).toMatchObject({
      organizationId: "org-dal-1",
      role: "owner",
    });
    await expect(
      requireWorkspace(new Headers(), { resolveViewer: resolveAs(viewer), db, organizationId: "org-dal-2", allow: ["owner", "admin"] }),
    ).rejects.toThrow(/role/);
    await expect(requireWorkspace(new Headers(), { resolveViewer: resolveAs(null), db })).rejects.toBeInstanceOf(
      UnauthorizedError,
    );
  });

  it("creates one personal workspace for a user with no memberships, even under races", async () => {
    const db = createDb(pool);
    const loner: Viewer = { userId: "u-dal-2", email: "b@example.com", name: "B", activeOrganizationId: null };
    const [a, b] = await Promise.all([
      requireWorkspace(new Headers(), { resolveViewer: resolveAs(loner), db }),
      requireWorkspace(new Headers(), { resolveViewer: resolveAs(loner), db }),
    ]);
    expect(a.organizationId).toBe(b.organizationId);
    expect(a.role).toBe("owner");
    const { rows } = await pool.query(`SELECT count(*)::int n FROM member WHERE user_id = 'u-dal-2'`);
    expect(rows[0].n).toBe(1);
    await pool.query(`DELETE FROM organization WHERE id = $1`, [a.organizationId]);
  });

  it("maps DAL errors to JSON responses and leaves others alone", async () => {
    const res = dalErrorResponse(new ForbiddenError())!;
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: "forbidden" });
    expect(dalErrorResponse(new Error("boom"))).toBeNull();
  });

  it("DTOs carry no session internals", () => {
    expect(Object.keys(toViewerDto(viewer)).sort()).toEqual(["activeOrganizationId", "email", "id", "name"]);
  });
});

// ------------------------------------------------------------------------------------------------
describe("R2 storage", () => {
  const R2_ENV = {
    R2_ACCOUNT_ID: "acct",
    R2_ACCESS_KEY_ID: "akid",
    R2_SECRET_ACCESS_KEY: "secret",
    R2_BUCKET_NAME: "jockai-media",
  };

  it("is off until all four variables are set", async () => {
    for (const k of Object.keys(R2_ENV)) delete process.env[k];
    expect(readR2Config()).toBeNull();
    await expect(putMedia("o/j/a.png", new Uint8Array([1]), "image/png")).rejects.toBeInstanceOf(R2NotConfiguredError);
    Object.assign(process.env, R2_ENV);
    expect(readR2Config()).toMatchObject({ bucket: "jockai-media", publicBaseUrl: "https://media.jockai.ai" });
  });

  it("builds tenant-scoped keys and refuses path escapes", () => {
    expect(mediaKey("org_1", "job-2", "final.mp4")).toBe("org_1/job-2/final.mp4");
    expect(() => mediaKey("..", "j", "f.png")).toThrow();
    expect(() => mediaKey("org", "a/b", "f.png")).toThrow();
    expect(() => mediaKey("org", "j", "../x.png")).toThrow();
    expect(() => mediaKey("", "j", "f.png")).toThrow();
  });

  it("encodes public URLs under the CDN", () => {
    expect(publicMediaUrl("org/job/a b.png", "https://media.jockai.ai/")).toBe("https://media.jockai.ai/org/job/a%20b.png");
  });

  it("mirrors an https result into R2 and returns the CDN URL", async () => {
    Object.assign(process.env, R2_ENV);
    const send = vi.spyOn(S3Client.prototype, "send").mockResolvedValue({} as never);
    const fetchImpl = vi.fn(
      async () => new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { "content-type": "video/mp4" } }),
    ) as unknown as typeof fetch;
    const out = await mirrorToR2("https://v3.fal.media/files/out.mp4", "org/job/final.mp4", { fetchImpl });
    expect(out).toEqual({ url: "https://media.jockai.ai/org/job/final.mp4", bytes: 3, contentType: "video/mp4" });
    const cmd = send.mock.calls[0][0] as unknown as { input: Record<string, unknown> };
    expect(cmd.input).toMatchObject({ Bucket: "jockai-media", Key: "org/job/final.mp4", ContentType: "video/mp4" });
    await expect(mirrorToR2("http://insecure.example/x.mp4", "org/job/x.mp4", { fetchImpl })).rejects.toThrow(/https/);
  });
});
