// Shared UIMessage and data-part types (AI SDK v7), extending spec §4 with inline generated assets.
// /api/chat writes these parts; the client renders them in chat and Studio Canvas.
import type { UIMessage } from "ai";

export interface GeneratedSlide {
  index: number;
  title?: string;
  body?: string;
  imageUrl: string;
  mimeType: string;
}

export interface GeneratedAsset {
  assetId: string;
  kind: "image" | "carousel" | "video" | "video_plan";
  title: string;
  platform: string;
  aspectRatio: string;
  modelUsed: string;
  caption?: string;
  hashtags?: string[];
  slides: GeneratedSlide[];
  videoUrl?: string;
  durationSec?: number;
  providerInteractionId?: string;
  createdAtIso: string;
}

export interface VideoJobData {
  jobId: string;
  endpoint: string;
  requestId: string;
  title: string;
  prompt: string;
  platform: string;
  aspectRatio: string;
  resolution: "480p" | "720p" | "1080p";
  durationSec: number;
  tier: "standard" | "prime";
  estimatedSeconds: number;
  startedAtIso: string;
  caption?: string;
  hashtags?: string[];
}

export type JockaiDataParts = {
  "job-handle": {
    jobId: string;
    runId: string;
    publicAccessToken: string;
    assetType: "image" | "carousel" | "video" | "campaign";
    estimatedCredits: number;
    reservedCredits: number;
  };
  "schedule-draft": {
    postId: string;
    platform: string;
    scheduledForIso: string;
    timezone: string;
  };
  "generated-asset": GeneratedAsset;
  "video-job": VideoJobData;
};

export type JockaiUIMessage = UIMessage<{ threadId: string; totalCreditsSettled?: number }, JockaiDataParts>;
