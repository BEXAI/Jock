import { randomUUID } from "node:crypto";
import { z } from "zod";
import { isAuthRequired } from "@/lib/ai/server-keys";
import { mediaKey, presignUpload, publicMediaUrl, r2Configured } from "@/lib/storage/r2";

const ALLOWED_IMAGE_MIMES = new Set(["image/png", "image/jpeg", "image/webp"]);
const ALLOWED_VIDEO_MIMES = new Set(["video/mp4", "video/quicktime", "video/webm"]);

const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
const MAX_VIDEO_BYTES = 100 * 1024 * 1024;

const PresignSchema = z.object({
  fileName: z.string().min(1).max(200),
  contentType: z.string().min(1).max(100),
  sizeBytes: z.number().int().positive(),
});

function sanitizeFileName(name: string): string {
  const base = name.split(/[/\\]/).pop() ?? "upload";
  const cleaned = base.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  return (cleaned || "upload").slice(0, 80);
}

export async function POST(req: Request) {
  let orgPrefix = "anon";
  if (isAuthRequired()) {
    const { auth } = await import("@/lib/auth");
    const session = await auth.api.getSession({ headers: req.headers });
    if (!session?.user) {
      return Response.json({ error: "Unauthorized." }, { status: 401 });
    }
    orgPrefix = `usr-${session.user.id.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 48) || "user"}`;
  }

  if (!r2Configured()) {
    return Response.json({ configured: false, error: "R2 storage is not configured." }, { status: 503 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const parsed = PresignSchema.safeParse(body);
  if (!parsed.success) {
    return Response.json({ error: "Invalid upload metadata." }, { status: 400 });
  }

  const { fileName, contentType, sizeBytes } = parsed.data;
  const isImage = ALLOWED_IMAGE_MIMES.has(contentType);
  const isVideo = ALLOWED_VIDEO_MIMES.has(contentType);
  if (!isImage && !isVideo) {
    return Response.json({ error: `Unsupported media type: ${contentType}` }, { status: 415 });
  }

  const maxBytes = isImage ? MAX_IMAGE_BYTES : MAX_VIDEO_BYTES;
  if (sizeBytes > maxBytes) {
    return Response.json(
      { error: `File exceeds ${isImage ? "15 MB" : "100 MB"} limit.` },
      { status: 413 },
    );
  }

  const safeFile = `${randomUUID().slice(0, 8)}-${sanitizeFileName(fileName)}`;
  const key = mediaKey(orgPrefix, "uploads", safeFile);
  const uploadUrl = await presignUpload(key, contentType, 600);
  const publicUrl = publicMediaUrl(key);

  return Response.json(
    { configured: true, uploadUrl, publicUrl, key },
    { headers: { "cache-control": "no-store" } },
  );
}
