// Composer option catalogs (spec §4, "Composer dropdowns").
// Shared by the client composer and /api/chat (which re-validates the state with schema.ts).

export const PLATFORM_FORMATS = [
  "auto",
  "ig_feed_post",
  "ig_carousel_api",
  "ig_carousel_export",
  "ig_reel",
  "tiktok_video",
  "tiktok_photo_carousel",
  "youtube_short",
  "linkedin_post",
  "linkedin_pdf_carousel",
  "x_post",
  "multi_platform_pack",
] as const;
export type PlatformFormat = (typeof PLATFORM_FORMATS)[number];

export const MODEL_PIPELINES = [
  "auto",
  "nb3_image",
  "nb3_cutout",
  "nb3_layered_svg",
  "happywan_standard",
  "happywan_prime",
  "keyframe_to_video",
] as const;
export type ModelPipeline = (typeof MODEL_PIPELINES)[number];

export const ASPECT_RATIOS = ["auto", "4:5", "9:16", "1:1", "16:9", "21:9", "3:4"] as const;
export type AspectRatio = (typeof ASPECT_RATIOS)[number];

export const IMAGE_RESOLUTIONS = ["1K", "2K", "4K", "8K"] as const;
export type ImageResolution = (typeof IMAGE_RESOLUTIONS)[number];

export const VIDEO_RESOLUTIONS = ["480p", "720p", "1080p"] as const;
export type VideoResolution = (typeof VIDEO_RESOLUTIONS)[number];

/** Seconds; -1 = Auto (pipeline picks, bounded by the platform maximum). */
export const VIDEO_DURATIONS = [-1, 5, 10, 15, 30, 45] as const;
export type VideoDuration = (typeof VIDEO_DURATIONS)[number];

export const HOOK_PRESETS = [
  "none",
  "curiosity_gap",
  "contrarian",
  "step_by_step",
  "before_after",
  "product_hero",
  "beat_sync_cinematic",
] as const;
export type HookPreset = (typeof HOOK_PRESETS)[number];

export const POLISH_MODES = ["fast_draft", "perfection_loop", "max_studio"] as const;
export type PolishMode = (typeof POLISH_MODES)[number];

export const PUBLISH_ACTIONS = ["save_draft", "auto_slot", "exact_time", "fill_monthly", "publish_now"] as const;
export type PublishAction = (typeof PUBLISH_ACTIONS)[number];

export type MediaKind = "image" | "carousel" | "video" | "document" | "mixed" | "any";

export interface PlatformSpec {
  label: string;
  short: string;
  kind: MediaKind;
  /** Instagram content that goes through the Meta Graph API when scheduled or published. */
  instagramApi: boolean;
  defaultAspect: Exclude<AspectRatio, "auto">;
  allowedAspects: readonly Exclude<AspectRatio, "auto">[];
  maxDurationSec?: number;
  minSlides?: number;
  maxSlides?: number;
  captionMaxChars?: number;
  maxHashtags?: number;
  maxMentions?: number;
}

const ALL_ASPECTS = ["4:5", "9:16", "1:1", "16:9", "21:9", "3:4"] as const;

export const PLATFORM_SPECS: Record<PlatformFormat, PlatformSpec> = {
  auto: { label: "Auto-Detect", short: "Auto", kind: "any", instagramApi: false, defaultAspect: "4:5", allowedAspects: ALL_ASPECTS },
  ig_feed_post: {
    label: "IG Feed Post", short: "IG Post", kind: "image", instagramApi: true, defaultAspect: "4:5",
    allowedAspects: ["4:5", "1:1", "3:4"], captionMaxChars: 2200, maxHashtags: 30, maxMentions: 20,
  },
  ig_carousel_api: {
    label: "IG Carousel (2–10, API Auto)", short: "IG Carousel", kind: "carousel", instagramApi: true, defaultAspect: "4:5",
    allowedAspects: ["4:5", "1:1", "3:4"], minSlides: 2, maxSlides: 10, captionMaxChars: 2200, maxHashtags: 30, maxMentions: 20,
  },
  ig_carousel_export: {
    label: "IG Carousel (11–20, Export Kit)", short: "IG Export Kit", kind: "carousel", instagramApi: false, defaultAspect: "4:5",
    allowedAspects: ["4:5", "1:1", "3:4"], minSlides: 11, maxSlides: 20, captionMaxChars: 2200, maxHashtags: 30, maxMentions: 20,
  },
  ig_reel: {
    label: "IG Reel", short: "IG Reel", kind: "video", instagramApi: true, defaultAspect: "9:16",
    allowedAspects: ["9:16"], maxDurationSec: 90, captionMaxChars: 2200, maxHashtags: 30, maxMentions: 20,
  },
  tiktok_video: {
    label: "TikTok Video", short: "TikTok", kind: "video", instagramApi: false, defaultAspect: "9:16",
    allowedAspects: ["9:16"], maxDurationSec: 600, captionMaxChars: 2200,
  },
  tiktok_photo_carousel: {
    label: "TikTok Photo Carousel (up to 35)", short: "TikTok Photos", kind: "carousel", instagramApi: false, defaultAspect: "9:16",
    allowedAspects: ["9:16", "4:5", "1:1"], minSlides: 1, maxSlides: 35, captionMaxChars: 4000,
  },
  youtube_short: {
    label: "YouTube Short (≤3 m)", short: "YT Short", kind: "video", instagramApi: false, defaultAspect: "9:16",
    allowedAspects: ["9:16"], maxDurationSec: 180, captionMaxChars: 5000,
  },
  linkedin_post: {
    label: "LinkedIn Post", short: "LinkedIn", kind: "image", instagramApi: false, defaultAspect: "1:1",
    allowedAspects: ["1:1", "4:5", "16:9"], captionMaxChars: 3000,
  },
  linkedin_pdf_carousel: {
    label: "LinkedIn PDF Carousel", short: "LinkedIn PDF", kind: "carousel", instagramApi: false, defaultAspect: "4:5",
    allowedAspects: ["4:5", "1:1"], minSlides: 2, maxSlides: 20, captionMaxChars: 3000,
  },
  x_post: {
    label: "X Post / Thread", short: "X", kind: "mixed", instagramApi: false, defaultAspect: "16:9",
    allowedAspects: ["16:9", "1:1", "4:5", "9:16"], maxDurationSec: 140, captionMaxChars: 280,
  },
  multi_platform_pack: {
    label: "Multi-Platform Pack", short: "Multi-Pack", kind: "any", instagramApi: true, defaultAspect: "4:5",
    allowedAspects: ["4:5", "9:16", "1:1"],
  },
};

export type PipelineKind = "image" | "video" | "any";

export const MODEL_SPECS: Record<ModelPipeline, { label: string; short: string; kind: PipelineKind; hint: string }> = {
  auto: { label: "Auto-Smart Router", short: "Auto", kind: "any", hint: "Stills and carousels → Nano Banana 3; video → keyframe-first NB3 → HappyWan" },
  nb3_image: { label: "Nano Banana 3 (Image)", short: "NB3", kind: "image", hint: "Up to 8K stills" },
  nb3_cutout: { label: "NB3 Transparent Cutout (RGBA)", short: "NB3 Cutout", kind: "image", hint: "Native alpha cutouts" },
  nb3_layered_svg: { label: "NB3 Layered SVG / Multi-Layer", short: "NB3 Layers", kind: "image", hint: "Editable SVG text and 3–6 layers" },
  happywan_standard: { label: "HappyWan Standard (2–45 s + audio)", short: "HappyWan", kind: "video", hint: "Single-pass video with synced audio" },
  happywan_prime: { label: "HappyWan Prime (fast queue)", short: "HappyWan Prime", kind: "video", hint: "Priority queue" },
  keyframe_to_video: { label: "Keyframe-to-Video (NB3 → HappyWan)", short: "Keyframe→Video", kind: "video", hint: "NB3 2K keyframe, then HappyWan" },
};

export const ASPECT_LABELS: Record<AspectRatio, string> = {
  auto: "Auto (Platform)",
  "4:5": "4:5 · 1080×1350",
  "9:16": "9:16 · 1080×1920",
  "1:1": "1:1 · 1080×1080",
  "16:9": "16:9 · 1920×1080",
  "21:9": "21:9 · Cinematic",
  "3:4": "3:4 · IG App-Only",
};

export const HOOK_LABELS: Record<HookPreset, string> = {
  none: "No hook preset",
  curiosity_gap: "Curiosity Gap",
  contrarian: "Contrarian",
  step_by_step: "Step-by-Step Framework",
  before_after: "Before / After",
  product_hero: "Product Hero",
  beat_sync_cinematic: "Beat-Sync Cinematic",
};

export const POLISH_LABELS: Record<PolishMode, { label: string; hint: string }> = {
  fast_draft: { label: "Fast Draft", hint: "1 pass, no critic" },
  perfection_loop: { label: "Perfection Loop", hint: "Draft → Gemini critic → refine → final (promote ≥ 88)" },
  max_studio: { label: "Max Studio Polish", hint: "Up to 3 passes, high thinking, 4K / 1080p Prime (promote ≥ 92)" },
};

export const PUBLISH_LABELS: Record<PublishAction, { label: string; hint: string }> = {
  save_draft: { label: "Save to Drafts", hint: "Nothing is published" },
  auto_slot: { label: "Auto-Slot Next Optimal Window", hint: "Schedules via the platform API" },
  exact_time: { label: "Pick Exact Date & Time", hint: "Schedules via the platform API" },
  fill_monthly: { label: "Fill Monthly Campaign (Batch −50%)", hint: "Image decks go through the Gemini Batch API" },
  publish_now: { label: "Publish Now", hint: "Publishes immediately via the platform API" },
};

/** Publish actions that push to a platform API (as opposed to keeping a draft). */
export const API_PUBLISH_ACTIONS: ReadonlySet<PublishAction> = new Set(["auto_slot", "exact_time", "fill_monthly", "publish_now"]);
