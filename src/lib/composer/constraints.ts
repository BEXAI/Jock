// Cross-field rules for the composer pills (spec §4 and §8).
// "error" issues block Send (and must be rejected again by /api/chat); "warning" and "info"
// are shown but do not block. Every issue can carry one-click fixes as partial patches.
import {
  API_PUBLISH_ACTIONS,
  MODEL_SPECS,
  PLATFORM_SPECS,
  type AspectRatio,
  type MediaKind,
  type ModelPipeline,
} from "./options";
import type { ComposerControlState } from "./schema";

export type IssueSeverity = "error" | "warning" | "info";

export interface ComposerFix {
  label: string;
  patch: Partial<ComposerControlState>;
}

export interface ComposerIssue {
  id: string;
  severity: IssueSeverity;
  field: keyof ComposerControlState;
  message: string;
  fixes: ComposerFix[];
}

export type ResolvedKind = "image" | "carousel" | "video" | "pack";

export interface ResolvedComposer {
  kind: ResolvedKind;
  /** True when the kind was guessed because both platform and model are on Auto. */
  kindInferred: boolean;
  aspect: Exclude<AspectRatio, "auto">;
  pipeline: Exclude<ModelPipeline, "auto"> | "auto_pack";
  slides: number;
}

function kindFor(platformKind: MediaKind, model: ModelPipeline): { kind: ResolvedKind; inferred: boolean } {
  const modelKind = MODEL_SPECS[model].kind;
  switch (platformKind) {
    case "image":
      return { kind: "image", inferred: false };
    case "carousel":
    case "document":
      return { kind: "carousel", inferred: false };
    case "video":
      return { kind: "video", inferred: false };
    case "mixed":
      return { kind: modelKind === "video" ? "video" : "image", inferred: false };
    case "any":
      if (modelKind === "video") return { kind: "video", inferred: false };
      if (modelKind === "image") return { kind: "image", inferred: false };
      return { kind: "image", inferred: true };
  }
}

export function resolveComposer(state: ComposerControlState): ResolvedComposer {
  const spec = PLATFORM_SPECS[state.platform];
  const { kind, inferred }: { kind: ResolvedKind; inferred: boolean } =
    state.platform === "multi_platform_pack" && state.model === "auto"
      ? { kind: "pack", inferred: false }
      : kindFor(spec.kind, state.model);
  const aspect = state.aspect === "auto" ? spec.defaultAspect : state.aspect;
  const pipeline =
    state.model !== "auto"
      ? state.model
      : kind === "video"
        ? "keyframe_to_video"
        : kind === "pack"
          ? "auto_pack"
          : "nb3_image";
  const slides = kind === "carousel" ? state.slideCount : 1;
  return { kind, kindInferred: inferred, aspect, pipeline, slides };
}

export function validateComposer(state: ComposerControlState): ComposerIssue[] {
  const issues: ComposerIssue[] = [];
  const spec = PLATFORM_SPECS[state.platform];
  const resolved = resolveComposer(state);
  const viaApi = API_PUBLISH_ACTIONS.has(state.publish);
  const modelKind = MODEL_SPECS[state.model].kind;

  // Meta Graph API rejects 3:4 (Error 36003). Allowed in the app, so it is a manual-export-only ratio.
  if (spec.instagramApi && resolved.aspect === "3:4") {
    const fixes: ComposerFix[] = [{ label: "Use 4:5 (1080×1350)", patch: { aspect: "4:5" } }];
    if (state.platform === "ig_carousel_api") {
      fixes.push({ label: "Manual Mobile Export Kit", patch: { platform: "ig_carousel_export", aspect: "3:4", slideCount: 11, publish: "save_draft" } });
    } else if (viaApi) {
      fixes.push({ label: "Save as draft for manual posting", patch: { publish: "save_draft" } });
    }
    issues.push({
      id: "ig-3x4-error-36003",
      severity: viaApi ? "error" : "warning",
      field: "aspect",
      message: viaApi
        ? "Meta Error 36003: the Instagram API rejects 3:4 uploads, so this post can't be scheduled or published. Use 4:5, or export it and post manually."
        : "Meta Error 36003: 3:4 can only be posted manually from the Instagram app. Scheduling this later through the API will fail.",
      fixes,
    });
  } else if (state.aspect !== "auto" && !spec.allowedAspects.includes(state.aspect)) {
    issues.push({
      id: "aspect-not-allowed",
      severity: "error",
      field: "aspect",
      message: `${spec.label} doesn't support ${state.aspect}. Supported: ${spec.allowedAspects.join(", ")}.`,
      fixes: [{ label: `Use ${spec.defaultAspect}`, patch: { aspect: spec.defaultAspect } }],
    });
  }

  // Model / format compatibility.
  if (modelKind === "image" && resolved.kind === "video" && spec.kind === "video") {
    issues.push({
      id: "model-image-for-video",
      severity: "error",
      field: "model",
      message: `${MODEL_SPECS[state.model].label} makes still images, but ${spec.label} needs video.`,
      fixes: [
        { label: "Keyframe-to-Video", patch: { model: "keyframe_to_video" } },
        { label: "Auto-Smart Router", patch: { model: "auto" } },
      ],
    });
  }
  if (modelKind === "video" && (spec.kind === "image" || spec.kind === "carousel" || spec.kind === "document")) {
    issues.push({
      id: "model-video-for-still",
      severity: "error",
      field: "model",
      message: `${MODEL_SPECS[state.model].label} makes video, but ${spec.label} needs still images.`,
      fixes: [
        { label: "Nano Banana 3", patch: { model: "nb3_image" } },
        { label: "Auto-Smart Router", patch: { model: "auto" } },
      ],
    });
  }

  // Slide count.
  if (resolved.kind === "carousel" && spec.minSlides !== undefined && spec.maxSlides !== undefined) {
    if (state.slideCount > spec.maxSlides || state.slideCount < spec.minSlides) {
      const fixes: ComposerFix[] = [];
      if (state.platform === "ig_carousel_api" && state.slideCount > 10 && state.slideCount <= 20) {
        fixes.push({ label: "Use the 11–20 Export Kit", patch: { platform: "ig_carousel_export", publish: "save_draft" } });
      }
      if (state.platform === "ig_carousel_export" && state.slideCount <= 10) {
        fixes.push({ label: "Use API Auto (2–10)", patch: { platform: "ig_carousel_api" } });
      }
      const clamped = Math.min(spec.maxSlides, Math.max(spec.minSlides, state.slideCount));
      fixes.push({ label: `Use ${clamped} slides`, patch: { slideCount: clamped } });
      issues.push({
        id: "slide-count-range",
        severity: "error",
        field: "slideCount",
        message:
          state.platform === "ig_carousel_api" && state.slideCount > 10
            ? "The Instagram API publishes 2–10 slides per carousel (error 2207028 above that)."
            : `${spec.label} takes ${spec.minSlides}–${spec.maxSlides} slides.`,
        fixes,
      });
    }
  }

  // The 11–20 export kit is a manual workflow; it cannot be pushed through the API.
  if (state.platform === "ig_carousel_export" && viaApi) {
    issues.push({
      id: "export-kit-manual-only",
      severity: "error",
      field: "publish",
      message: "The 11–20 slide Export Kit is posted manually, so it can't be scheduled or published through the Instagram API.",
      fixes: [
        { label: "Save to Drafts", patch: { publish: "save_draft" } },
        { label: "API carousel with 10 slides", patch: { platform: "ig_carousel_api", slideCount: 10 } },
      ],
    });
  }

  // Duration ceiling.
  if (resolved.kind === "video" && spec.maxDurationSec !== undefined && state.durationSec > spec.maxDurationSec) {
    issues.push({
      id: "duration-over-platform-max",
      severity: "error",
      field: "durationSec",
      message: `${spec.label} allows up to ${spec.maxDurationSec} s.`,
      fixes: [{ label: "Auto length", patch: { durationSec: -1 } }],
    });
  }

  // Non-blocking advice.
  if (spec.instagramApi && (resolved.kind === "image" || resolved.kind === "carousel") && (state.imageResolution === "4K" || state.imageResolution === "8K")) {
    issues.push({
      id: "ig-resolution-waste",
      severity: "info",
      field: "imageResolution",
      message: `Instagram exports at 1080 px wide; ${state.imageResolution} costs more credits for no visible gain on the feed.`,
      fixes: [{ label: "Use 2K", patch: { imageResolution: "2K" } }],
    });
  }
  if (state.model === "nb3_cutout" && spec.instagramApi) {
    issues.push({
      id: "ig-alpha-flattened",
      severity: "warning",
      field: "model",
      message: "Instagram accepts JPEG only, so the transparent background will be flattened on export.",
      fixes: [],
    });
  }
  if (state.publish === "fill_monthly" && resolved.kind === "video") {
    issues.push({
      id: "batch-discount-images-only",
      severity: "info",
      field: "publish",
      message: "The −50% Batch discount applies to image decks only; video is billed at the standard rate.",
      fixes: [],
    });
  }
  if (!state.aiDisclosure) {
    issues.push({
      id: "ai-disclosure-off",
      severity: "warning",
      field: "aiDisclosure",
      message: "AI disclosure is off. Instagram and TikTok require labels on synthetic media, and unlabeled posts may be restricted.",
      fixes: [{ label: "Turn disclosure on", patch: { aiDisclosure: true } }],
    });
  }

  return issues;
}

export const hasBlockingIssue = (issues: ComposerIssue[]) => issues.some((i) => i.severity === "error");

/**
 * Apply a pill change. Picking a platform re-locks the aspect ratio to that platform's
 * default (spec §4: "Auto-locks aspect ratio") and clamps the slide count into its range.
 */
export function applyComposerPatch(
  state: ComposerControlState,
  patch: Partial<ComposerControlState>,
): ComposerControlState {
  const next = { ...state, ...patch };
  if (patch.platform !== undefined && patch.platform !== state.platform) {
    const spec = PLATFORM_SPECS[patch.platform];
    if (patch.aspect === undefined) next.aspect = "auto";
    if (patch.slideCount === undefined && spec.minSlides !== undefined && spec.maxSlides !== undefined) {
      next.slideCount = Math.min(spec.maxSlides, Math.max(spec.minSlides, next.slideCount));
    }
  }
  return next;
}
