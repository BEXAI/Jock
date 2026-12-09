import "server-only";
import { isAllowedMediaHttpsUrl, parseDataUrl } from "@/lib/ai/media-host";
import { STRIPPED_IMAGE_URL } from "@/lib/chat/payload";
import type { JockaiUIMessage } from "@/types/chat";

export interface IndexedTurnAsset {
  /** 1-based stable handle, e.g. "Image1", "Image2", "Video1". */
  refId: string;
  kind: "image" | "video";
  mimeType: string;
  url: string;
  filename: string;
  /** True if explicitly attached on the latest user turn; false if inherited from an earlier turn. */
  fromLatestTurn: boolean;
  source: "upload" | "generated";
  providerInteractionId?: string;
}

export interface TurnAssetRegistry {
  images: IndexedTurnAsset[];
  videos: IndexedTurnAsset[];
  activeTurnImages: IndexedTurnAsset[];
  activeTurnVideos: IndexedTurnAsset[];
  get(refId: string): IndexedTurnAsset | undefined;
  resolveImages(refIds?: string[]): IndexedTurnAsset[];
  resolveVideo(refId?: string): IndexedTurnAsset | undefined;
  formatPromptManifest(): string | null;
}

function isUsableUrl(url: string): boolean {
  if (!url || url === STRIPPED_IMAGE_URL) return false;
  if (url.startsWith("data:")) return parseDataUrl(url) !== null;
  if (url.startsWith("https://")) return isAllowedMediaHttpsUrl(url);
  return false;
}

/**
 * Indexes all valid image and video assets from the conversation so Gemini and our media tools
 * can reference them by short deterministic handles (`Image1`, `Video1`) without passing raw URLs
 * or base64 blobs through LLM tool arguments.
 *
 * Latest-turn explicit attachments are indexed FIRST (`Image1`, `Video1`), followed by recent
 * generated assets from earlier turns so follow-up prompts like "make it brighter" work seamlessly.
 */
export function buildTurnAssetRegistry(messages: JockaiUIMessage[]): TurnAssetRegistry {
  const images: IndexedTurnAsset[] = [];
  const videos: IndexedTurnAsset[] = [];
  const seenUrls = new Set<string>();

  const pushAsset = (item: Omit<IndexedTurnAsset, "refId">) => {
    if (!isUsableUrl(item.url) || seenUrls.has(item.url)) return;
    seenUrls.add(item.url);
    if (item.kind === "image") {
      images.push({ ...item, refId: `Image${images.length + 1}` });
    } else {
      videos.push({ ...item, refId: `Video${videos.length + 1}` });
    }
  };

  // 1. Index explicit `file` parts on the latest user turn first.
  const latestUserIdx = (() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role === "user") return i;
    }
    return -1;
  })();

  if (latestUserIdx >= 0) {
    for (const part of messages[latestUserIdx].parts) {
      if (part.type !== "file") continue;
      if (part.mediaType.startsWith("image/")) {
        pushAsset({
          kind: "image",
          mimeType: part.mediaType,
          url: part.url,
          filename: part.filename || `image-${images.length + 1}.png`,
          fromLatestTurn: true,
          source: part.url.startsWith("https://") ? "generated" : "upload",
        });
      } else if (part.mediaType.startsWith("video/")) {
        pushAsset({
          kind: "video",
          mimeType: part.mediaType,
          url: part.url,
          filename: part.filename || `video-${videos.length + 1}.mp4`,
          fromLatestTurn: true,
          source: part.url.startsWith("https://") ? "generated" : "upload",
        });
      }
    }
  }

  // 2. Also index recent generated HTTPS assets from earlier turns (newest first) so
  //    conversational follow-ups ("make that image darker") can still reference them.
  for (let i = messages.length - 1; i >= 0 && images.length + videos.length < 12; i--) {
    const msg = messages[i];
    for (let j = msg.parts.length - 1; j >= 0; j--) {
      const part = msg.parts[j];
      if (part.type === "data-generated-asset") {
        const asset = part.data;
        if (asset.kind === "video" && asset.videoUrl) {
          pushAsset({
            kind: "video",
            mimeType: "video/mp4",
            url: asset.videoUrl,
            filename: `${asset.title}.mp4`,
            fromLatestTurn: false,
            source: "generated",
          });
        } else if (asset.slides[0]?.imageUrl) {
          pushAsset({
            kind: "image",
            mimeType: asset.slides[0].mimeType || "image/png",
            url: asset.slides[0].imageUrl,
            filename: `${asset.title}.png`,
            fromLatestTurn: false,
            source: "generated",
            providerInteractionId: asset.providerInteractionId,
          });
        }
      } else if (i !== latestUserIdx && part.type === "file" && part.url.startsWith("https://")) {
        if (part.mediaType.startsWith("image/")) {
          pushAsset({
            kind: "image",
            mimeType: part.mediaType,
            url: part.url,
            filename: part.filename || `image-${images.length + 1}.png`,
            fromLatestTurn: false,
            source: "upload",
          });
        } else if (part.mediaType.startsWith("video/")) {
          pushAsset({
            kind: "video",
            mimeType: part.mediaType,
            url: part.url,
            filename: part.filename || `video-${videos.length + 1}.mp4`,
            fromLatestTurn: false,
            source: "upload",
          });
        }
      }
    }
  }

  const byId = new Map<string, IndexedTurnAsset>();
  for (const a of [...images, ...videos]) {
    byId.set(a.refId.toLowerCase(), a);
  }

  const activeTurnImages = images.filter((i) => i.fromLatestTurn);
  const activeTurnVideos = videos.filter((v) => v.fromLatestTurn);

  return {
    images,
    videos,
    activeTurnImages,
    activeTurnVideos,
    get(refId: string) {
      return byId.get(refId.trim().toLowerCase());
    },
    resolveImages(refIds?: string[]) {
      if (refIds && refIds.length > 0) {
        const found: IndexedTurnAsset[] = [];
        const seen = new Set<string>();
        for (const id of refIds) {
          const item = byId.get(id.trim().toLowerCase());
          if (item && item.kind === "image" && !seen.has(item.refId)) {
            seen.add(item.refId);
            found.push(item);
          }
        }
        return found;
      }
      return [];
    },
    resolveVideo(refId?: string) {
      if (refId) {
        const item = byId.get(refId.trim().toLowerCase());
        return item && item.kind === "video" ? item : undefined;
      }
      return activeTurnVideos[0];
    },
    formatPromptManifest() {
      if (images.length === 0 && videos.length === 0) return null;
      const lines = [
        "Available media assets for editing/iteration on this turn (reference them by refId in tool arguments — never paste raw URLs):",
      ];
      for (const a of [...images, ...videos]) {
        const origin = a.fromLatestTurn ? "attached on this message" : "from earlier in thread";
        lines.push(`- ${a.refId}: ${a.filename} (${a.mimeType}, ${origin})`);
      }
      return lines.join("\n");
    },
  };
}
