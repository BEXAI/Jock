import type { FileUIPart } from "ai";

export const ACCEPTED_IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;
export const ACCEPTED_VIDEO_TYPES = ["video/mp4", "video/quicktime", "video/webm"] as const;
export const ACCEPTED_MEDIA_ACCEPT = [...ACCEPTED_IMAGE_TYPES, ...ACCEPTED_VIDEO_TYPES].join(",");

export const MAX_ATTACHMENTS = 6;
export const MAX_RAW_IMAGE_BYTES = 15 * 1024 * 1024; // 15 MB raw input (compressed or uploaded to R2)
export const MAX_VIDEO_UPLOAD_BYTES = 100 * 1024 * 1024; // 100 MB when R2 presigned upload is active
export const MAX_INLINE_VIDEO_BYTES = 5 * 1024 * 1024; // 5 MB inline fallback when R2 is not configured
const IMAGE_COMPRESS_TARGET_BYTES = 700 * 1024;
const IMAGE_MAX_EDGE_PX = 1600;

export interface PromptAttachment {
  id: string;
  kind: "image" | "video";
  name: string;
  mediaType: string;
  /** Data URL (from local upload) or HTTPS URL (from an existing generated asset). */
  url: string;
  sizeBytes?: number;
  source: "upload" | "generated";
}

export function isAcceptedMediaType(mime: string): "image" | "video" | null {
  if ((ACCEPTED_IMAGE_TYPES as readonly string[]).includes(mime)) return "image";
  if ((ACCEPTED_VIDEO_TYPES as readonly string[]).includes(mime)) return "video";
  return null;
}

export function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function toFileUIParts(attachments: PromptAttachment[]): FileUIPart[] {
  return attachments.map((a) => ({
    type: "file",
    mediaType: a.mediaType,
    filename: a.name,
    url: a.url,
  }));
}

function readAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(new Error("Could not read file."));
    reader.readAsDataURL(file);
  });
}

async function compressImageIfNeeded(file: File): Promise<{ url: string; mediaType: string; sizeBytes: number }> {
  if (file.size <= IMAGE_COMPRESS_TARGET_BYTES || typeof document === "undefined") {
    return { url: await readAsDataUrl(file), mediaType: file.type, sizeBytes: file.size };
  }

  try {
    const objectUrl = URL.createObjectURL(file);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error("Image decode failed."));
        el.src = objectUrl;
      });

      const scale = Math.min(1, IMAGE_MAX_EDGE_PX / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
      const width = Math.max(1, Math.round(img.naturalWidth * scale));
      const height = Math.max(1, Math.round(img.naturalHeight * scale));
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Canvas unavailable.");
      ctx.drawImage(img, 0, 0, width, height);

      const outType = file.type === "image/png" ? "image/webp" : "image/jpeg";
      const dataUrl = canvas.toDataURL(outType, 0.85);
      const approxBytes = Math.round((dataUrl.length * 3) / 4);
      return { url: dataUrl, mediaType: outType, sizeBytes: approxBytes };
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  } catch {
    return { url: await readAsDataUrl(file), mediaType: file.type, sizeBytes: file.size };
  }
}

async function tryPresignedR2Upload(file: File): Promise<string | null> {
  if (typeof fetch === "undefined") return null;
  try {
    const res = await fetch("/api/uploads/presign", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ fileName: file.name, contentType: file.type, sizeBytes: file.size }),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { configured?: boolean; uploadUrl?: string; publicUrl?: string };
    if (!data.configured || !data.uploadUrl || !data.publicUrl) return null;

    const put = await fetch(data.uploadUrl, {
      method: "PUT",
      headers: { "content-type": file.type },
      body: file,
    });
    return put.ok ? data.publicUrl : null;
  } catch {
    return null;
  }
}

export async function prepareFileAttachment(file: File): Promise<{ attachment?: PromptAttachment; error?: string }> {
  const kind = isAcceptedMediaType(file.type);
  if (!kind) {
    return {
      error: `"${file.name}" isn't a supported format. Upload PNG, JPEG, WebP images or MP4, MOV, WebM videos.`,
    };
  }

  if (kind === "image" && file.size > MAX_RAW_IMAGE_BYTES) {
    return { error: `"${file.name}" is too large (${formatBytes(file.size)}). Images must be under 15 MB.` };
  }

  if (kind === "video" && file.size > MAX_VIDEO_UPLOAD_BYTES) {
    return { error: `"${file.name}" is too large (${formatBytes(file.size)}). Videos must be under 100 MB.` };
  }

  const id = `att_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;

  // Prefer direct presigned R2 upload for videos and large images so /api/chat payloads stay tiny.
  if (kind === "video" || file.size > IMAGE_COMPRESS_TARGET_BYTES) {
    const r2Url = await tryPresignedR2Upload(file);
    if (r2Url) {
      return {
        attachment: { id, kind, name: file.name, mediaType: file.type, url: r2Url, sizeBytes: file.size, source: "upload" },
      };
    }
  }

  if (kind === "video" && file.size > MAX_INLINE_VIDEO_BYTES) {
    return {
      error: `"${file.name}" is ${formatBytes(file.size)}. Videos over 5 MB require Cloudflare R2 storage to be configured.`,
    };
  }

  if (kind === "image") {
    const { url, mediaType, sizeBytes } = await compressImageIfNeeded(file);
    return {
      attachment: { id, kind: "image", name: file.name, mediaType, url, sizeBytes, source: "upload" },
    };
  }

  const url = await readAsDataUrl(file);
  return {
    attachment: { id, kind: "video", name: file.name, mediaType: file.type, url, sizeBytes: file.size, source: "upload" },
  };
}
