import "server-only";
import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

/**
 * Cloudflare R2 storage served at https://media.jockai.ai (spec §1, §2).
 * Every finished deliverable is mirrored here because provider URLs (fal, DashScope) expire.
 * Keys are always `{orgId}/{jobId}/{file}` so tenants never share a prefix.
 *
 * Off until R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY and R2_BUCKET_NAME are set:
 * `r2Configured()` is false and every write throws R2NotConfiguredError.
 */

export class R2NotConfiguredError extends Error {
  constructor() {
    super("Cloudflare R2 is not configured (R2_ACCOUNT_ID / R2_ACCESS_KEY_ID / R2_SECRET_ACCESS_KEY / R2_BUCKET_NAME).");
    this.name = "R2NotConfiguredError";
  }
}

interface R2Config {
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucket: string;
  publicBaseUrl: string;
}

export function readR2Config(env: NodeJS.ProcessEnv = process.env): R2Config | null {
  const accountId = env.R2_ACCOUNT_ID?.trim();
  const accessKeyId = env.R2_ACCESS_KEY_ID?.trim();
  const secretAccessKey = env.R2_SECRET_ACCESS_KEY?.trim();
  const bucket = env.R2_BUCKET_NAME?.trim();
  if (!accountId || !accessKeyId || !secretAccessKey || !bucket) return null;
  const publicBaseUrl = (env.NEXT_PUBLIC_MEDIA_CDN_URL?.trim() || "https://media.jockai.ai").replace(/\/+$/, "");
  return { accountId, accessKeyId, secretAccessKey, bucket, publicBaseUrl };
}

export function r2Configured(): boolean {
  return readR2Config() !== null;
}

let cached: { client: S3Client; config: R2Config } | null = null;

function getR2(): { client: S3Client; config: R2Config } {
  const config = readR2Config();
  if (!config) throw new R2NotConfiguredError();
  if (!cached || cached.config.accessKeyId !== config.accessKeyId || cached.config.bucket !== config.bucket) {
    cached = {
      config,
      client: new S3Client({
        region: "auto",
        endpoint: `https://${config.accountId}.r2.cloudflarestorage.com`,
        credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
      }),
    };
  }
  return cached;
}

const SEGMENT_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

/** Builds `{orgId}/{jobId}/{fileName}`, rejecting anything that could escape the tenant prefix. */
export function mediaKey(orgId: string, jobId: string, fileName: string): string {
  for (const [label, part] of [
    ["orgId", orgId],
    ["jobId", jobId],
    ["fileName", fileName],
  ] as const) {
    if (!SEGMENT_RE.test(part) || part.includes("..")) throw new Error(`Invalid ${label} for a media key: ${JSON.stringify(part)}`);
  }
  return `${orgId}/${jobId}/${fileName}`;
}

export function publicMediaUrl(key: string, baseUrl = readR2Config()?.publicBaseUrl ?? "https://media.jockai.ai"): string {
  return `${baseUrl.replace(/\/+$/, "")}/${key.split("/").map(encodeURIComponent).join("/")}`;
}

/** Uploads bytes and returns the public CDN URL. */
export async function putMedia(key: string, body: Uint8Array, contentType: string): Promise<string> {
  const { client, config } = getR2();
  await client.send(
    new PutObjectCommand({
      Bucket: config.bucket,
      Key: key,
      Body: body,
      ContentType: contentType,
      CacheControl: "public, max-age=31536000, immutable",
    }),
  );
  return publicMediaUrl(key, config.publicBaseUrl);
}

/** Short-lived URL the browser can PUT one file to (brand kit uploads). */
export async function presignUpload(key: string, contentType: string, expiresInSec = 600): Promise<string> {
  const { client, config } = getR2();
  return getSignedUrl(client, new PutObjectCommand({ Bucket: config.bucket, Key: key, ContentType: contentType }), {
    expiresIn: Math.min(Math.max(expiresInSec, 60), 3600),
  });
}

/** Short-lived private read URL (for objects that shouldn't be public). */
export async function presignDownload(key: string, expiresInSec = 600): Promise<string> {
  const { client, config } = getR2();
  return getSignedUrl(client, new GetObjectCommand({ Bucket: config.bucket, Key: key }), {
    expiresIn: Math.min(Math.max(expiresInSec, 60), 3600),
  });
}

const MAX_MIRROR_BYTES = 512 * 1024 * 1024;

/**
 * Downloads a provider result (e.g. a fal.ai video URL) and stores it in R2 before it expires
 * (spec invariant 5). Only https sources; refuses anything over 512 MB.
 */
export async function mirrorToR2(
  sourceUrl: string,
  key: string,
  opts: { fetchImpl?: typeof fetch; contentType?: string } = {},
): Promise<{ url: string; bytes: number; contentType: string }> {
  if (!/^https:\/\//.test(sourceUrl)) throw new Error("mirrorToR2 only fetches https URLs.");
  getR2(); // fail fast before downloading anything
  const res = await (opts.fetchImpl ?? fetch)(sourceUrl);
  if (!res.ok) throw new Error(`Couldn't download ${new URL(sourceUrl).host} result: HTTP ${res.status}`);
  const declared = Number(res.headers.get("content-length") ?? 0);
  if (declared > MAX_MIRROR_BYTES) throw new Error("Result is too large to mirror.");
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.byteLength > MAX_MIRROR_BYTES) throw new Error("Result is too large to mirror.");
  const contentType = opts.contentType ?? res.headers.get("content-type") ?? "application/octet-stream";
  const url = await putMedia(key, bytes, contentType);
  return { url, bytes: bytes.byteLength, contentType };
}
