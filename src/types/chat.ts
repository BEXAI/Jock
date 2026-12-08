// Shared UIMessage and data-part types (AI SDK v7), exactly as spec §4 defines them.
// /api/chat writes these parts; the client renders them.
import type { UIMessage } from "ai";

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
};

export type JockaiUIMessage = UIMessage<{ threadId: string; totalCreditsSettled?: number }, JockaiDataParts>;
