import "server-only";
import { randomUUID } from "node:crypto";
import { getServerApiKeys } from "@/lib/ai/server-keys";
import { mediaKey, putMedia, r2Configured, readR2Config } from "@/lib/storage/r2";

const FAL_UPLOAD_INITIATE = "https://rest.alpha.fal.ai/storage/upload/initiate?storage_type=fal-cdn-v3";
const MAX_FETCH_MEDIA_BYTES = 25 * 1024 * 1024;

export interface ParsedDataUrl {
  mimeType: string;
  base64: string;
  bytes: Uint8Array;
}

const EXT_BY_MIME: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "video/mp4": "mp4",
  "video/quicktime": "mov",
  "video/webm": "webm",
};

/**
 * SSRF guard: only allow our configured R2 CDN origin and fal.ai's media CDN hosts.
 * Never let user-supplied arbitrary HTTPS URLs be fetched server-side or forwarded.
 */
export function isAllowedMediaHttpsUrl(rawUrl: string, env: NodeJS.ProcessEnv = process.env): boolean {
  let u: URL;
  try {
    u = new URL(rawUrl);
  } catch {
    return false;
  }
  if (u.protocol !== "https:") return false;

  const host = u.hostname.toLowerCase();
  if (host === "fal.media" || host.endsWith(".fal.media")) return true;

  const r2Base = readR2Config(env)?.publicBaseUrl ?? env.NEXT_PUBLIC_MEDIA_CDN_URL?.trim();
  if (r2Base) {
    try {
      const cdn = new URL(r2Base);
      if (cdn.protocol === "https:" && cdn.hostname.toLowerCase() === host) return true;
    } catch {
      // ignore invalid CDN env
    }
  }
  return false;
}

export function parseDataUrl(url: string): ParsedDataUrl | null {
  const match = /^data:([a-z0-9.+-]+\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/i.exec(url);
  if (!match) return null;
  const mimeType = match[1].toLowerCase();
  const base64 = match[2].replace(/\s+/g, "");
  const buf = Buffer.from(base64, "base64");
  return { mimeType, base64, bytes: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength) };
}

/**
 * Applies EXIF auto-orientation to uploaded images so portrait phone photos never rotate
 * sideways when passed into Nano Banana 3 or HappyWan. Falls back cleanly on synthetic/stub bytes.
 */
export async function normalizeImageExif(bytes: Uint8Array, mimeType: string): Promise<{ bytes: Uint8Array; mimeType: string }> {
  if (!mimeType.startsWith("image/") || bytes.byteLength < 64) {
    return { bytes, mimeType };
  }
  try {
    const sharp = (await import("sharp")).default;
    const rotated = await sharp(bytes).rotate().toBuffer();
    return { bytes: new Uint8Array(rotated.buffer, rotated.byteOffset, rotated.byteLength), mimeType };
  } catch {
    return { bytes, mimeType };
  }
}

export interface HostAssetOptions {
  falApiKey?: string;
  fetchImpl?: typeof fetch;
  orgPrefix?: string;
  skipExifNormalize?: boolean;
}

/**
 * Uploads binary media to fal.ai's temporary storage CDN so fal endpoints (NB3 edit, HappyWan)
 * can consume user-uploaded files even before Cloudflare R2 is configured.
 */
export async function uploadBytesToFalStorage(
  bytes: Uint8Array,
  mimeType: string,
  fileName: string,
  opts: { falApiKey?: string; fetchImpl?: typeof fetch } = {},
): Promise<string> {
  const apiKey = opts.falApiKey ?? getServerApiKeys().falKey;
  if (!apiKey) {
    throw new Error("Hosting an uploaded file for fal.ai requires R2 or FAL_KEY on the server.");
  }
  const doFetch = opts.fetchImpl ?? fetch;

  const initRes = await doFetch(FAL_UPLOAD_INITIATE, {
    method: "POST",
    headers: {
      Authorization: `Key ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ content_type: mimeType, file_name: fileName }),
  });

  if (!initRes.ok) {
    const text = await initRes.text().catch(() => "");
    throw new Error(`fal.ai storage initiate failed (${initRes.status}): ${text.slice(0, 200)}`);
  }

  const initJson = (await initRes.json()) as { upload_url?: string; file_url?: string };
  if (!initJson.upload_url || !initJson.file_url) {
    throw new Error("fal.ai storage initiate returned no upload_url / file_url.");
  }

  const putRes = await doFetch(initJson.upload_url, {
    method: "PUT",
    headers: { "Content-Type": mimeType },
    body: Buffer.from(bytes),
  });

  if (!putRes.ok) {
    throw new Error(`fal.ai storage upload failed (${putRes.status}).`);
  }

  return initJson.file_url;
}

/**
 * Ensures an attached asset (either allowed HTTPS URL or inline data: URL) is available
 * at a public HTTPS URL that fal.ai / HappyWan / NB3 Edit can fetch.
 */
export async function ensureHttpsAssetUrl(
  asset: { url: string; mimeType: string; filename?: string },
  opts: HostAssetOptions = {},
): Promise<string> {
  if (asset.url.startsWith("https://")) {
    if (!isAllowedMediaHttpsUrl(asset.url)) {
      throw new Error("Refusing to forward media URL from an untrusted host.");
    }
    return asset.url;
  }

  const parsed = parseDataUrl(asset.url);
  if (!parsed) {
    throw new Error("Unsupported media URL scheme; expected https:// or base64 data: URL.");
  }

  const normalized =
    !opts.skipExifNormalize && parsed.mimeType.startsWith("image/")
      ? await normalizeImageExif(parsed.bytes, parsed.mimeType)
      : { bytes: parsed.bytes, mimeType: parsed.mimeType };

  const ext = EXT_BY_MIME[normalized.mimeType] ?? "bin";
  const safeBase = (asset.filename ?? `asset.${ext}`).replace(/[^A-Za-z0-9._-]+/g, "-").slice(0, 64) || `asset.${ext}`;

  if (r2Configured()) {
    const key = mediaKey(opts.orgPrefix ?? "anon", "iter", `${randomUUID().slice(0, 8)}-${safeBase}`);
    return await putMedia(key, normalized.bytes, normalized.mimeType);
  }

  return await uploadBytesToFalStorage(normalized.bytes, normalized.mimeType, safeBase, {
    falApiKey: opts.falApiKey,
    fetchImpl: opts.fetchImpl,
  });
}

/**
 * Ensures an attached image (data: URL or allowed HTTPS URL) is available as base64 + mimeType
 * for Google Gemini / Nano Banana 3 inlineData requests.
 */
export async function ensureInlineImageBase64(
  asset: { url: string; mimeType: string },
  opts: { fetchImpl?: typeof fetch; skipExifNormalize?: boolean } = {},
): Promise<{ mimeType: "image/png" | "image/jpeg" | "image/webp"; base64: string }> {
  let bytes: Uint8Array;
  let mimeType = asset.mimeType;

  if (asset.url.startsWith("data:")) {
    const parsed = parseDataUrl(asset.url);
    if (!parsed) throw new Error("Invalid base64 image data URL.");
    bytes = parsed.bytes;
    mimeType = parsed.mimeType;
  } else if (asset.url.startsWith("https://")) {
    if (!isAllowedMediaHttpsUrl(asset.url)) {
      throw new Error("Refusing to download image from an untrusted host.");
    }
    const res = await (opts.fetchImpl ?? fetch)(asset.url);
    if (!res.ok) throw new Error(`Could not fetch attached image (HTTP ${res.status}).`);
    const ab = await res.arrayBuffer();
    if (ab.byteLength > MAX_FETCH_MEDIA_BYTES) throw new Error("Attached image exceeds 25 MB fetch limit.");
    bytes = new Uint8Array(ab);
    const hdrMime = res.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
    if (hdrMime && hdrMime.startsWith("image/")) mimeType = hdrMime;
  } else {
    throw new Error("Unsupported image URL.");
  }

  const normalized = opts.skipExifNormalize ? { bytes, mimeType } : await normalizeImageExif(bytes, mimeType);
  const safeMime = (
    normalized.mimeType === "image/jpeg" || normalized.mimeType === "image/webp" ? normalized.mimeType : "image/png"
  ) as "image/png" | "image/jpeg" | "image/webp";

  return { mimeType: safeMime, base64: Buffer.from(normalized.bytes).toString("base64") };
}
