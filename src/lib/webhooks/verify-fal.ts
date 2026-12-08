// Dependency-free Ed25519 JWKS verifier for fal.ai webhooks.
// Message = `${requestId}\n${userId}\n${timestamp}\n${sha256Hex(rawBody)}`; signature is hex.
import crypto from "node:crypto";

export const FAL_JWKS_URL = "https://rest.fal.ai/.well-known/jwks.json";
const MAX_SKEW_SECONDS = 300;
const JWKS_TTL_MS = 24 * 60 * 60 * 1000;

let jwksCache: { keys: crypto.KeyObject[]; expiresAt: number } | null = null;

export function __resetFalJwksCache() {
  jwksCache = null;
}

async function getFalPublicKeys(fetchImpl: typeof fetch): Promise<crypto.KeyObject[]> {
  if (jwksCache && Date.now() < jwksCache.expiresAt) return jwksCache.keys;
  const res = await fetchImpl(FAL_JWKS_URL, { cache: "no-store" });
  if (!res.ok) throw new Error(`Failed to fetch fal.ai JWKS: ${res.status}`);
  const { keys } = (await res.json()) as { keys: crypto.JsonWebKey[] };
  const keyObjects = keys
    .filter((k) => k.kty === "OKP" && k.crv === "Ed25519")
    .map((jwk) => crypto.createPublicKey({ key: jwk, format: "jwk" }));
  jwksCache = { keys: keyObjects, expiresAt: Date.now() + JWKS_TTL_MS };
  return keyObjects;
}

export async function verifyFalWebhook(
  headers: Headers,
  rawBody: Buffer,
  opts: { fetchImpl?: typeof fetch; nowSeconds?: number } = {},
): Promise<boolean> {
  const requestId = headers.get("x-fal-webhook-request-id");
  const userId = headers.get("x-fal-webhook-user-id");
  const timestamp = headers.get("x-fal-webhook-timestamp");
  const signatureHex = headers.get("x-fal-webhook-signature");
  if (!requestId || !userId || !timestamp || !signatureHex) return false;
  if (!/^[0-9a-fA-F]+$/.test(signatureHex)) return false;

  const ts = Number(timestamp);
  const now = opts.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (!Number.isFinite(ts) || Math.abs(now - ts) > MAX_SKEW_SECONDS) return false;

  const bodyHash = crypto.createHash("sha256").update(rawBody).digest("hex");
  const message = Buffer.from(`${requestId}\n${userId}\n${timestamp}\n${bodyHash}`, "utf8");
  const signature = Buffer.from(signatureHex, "hex");

  const keys = await getFalPublicKeys(opts.fetchImpl ?? fetch);
  return keys.some((k) => {
    try {
      return crypto.verify(null, message, k, signature);
    } catch {
      return false;
    }
  });
}
