// ComposerControlState: the six dropdown pills, sent with every chat turn via
// DefaultChatTransport's body and re-parsed by /api/chat. The schema checks shape only;
// cross-field rules live in constraints.ts (validateComposer) so the UI can show them
// as they change and the server can reject blocking ones.
import { z } from "zod";
import {
  ASPECT_RATIOS,
  HOOK_PRESETS,
  IMAGE_RESOLUTIONS,
  MODEL_PIPELINES,
  PLATFORM_FORMATS,
  POLISH_MODES,
  PUBLISH_ACTIONS,
  VIDEO_DURATIONS,
  VIDEO_RESOLUTIONS,
} from "./options";

export const ComposerControlStateSchema = z.object({
  platform: z.enum(PLATFORM_FORMATS),
  slideCount: z.int().min(1).max(35),
  model: z.enum(MODEL_PIPELINES),
  aspect: z.enum(ASPECT_RATIOS),
  imageResolution: z.enum(IMAGE_RESOLUTIONS),
  videoResolution: z.enum(VIDEO_RESOLUTIONS),
  durationSec: z.literal(VIDEO_DURATIONS),
  brandKitId: z.string().min(1).max(128).nullable(),
  hook: z.enum(HOOK_PRESETS),
  safeZoneGuides: z.boolean(),
  aiDisclosure: z.boolean(),
  polish: z.enum(POLISH_MODES),
  publish: z.enum(PUBLISH_ACTIONS),
});

export type ComposerControlState = z.infer<typeof ComposerControlStateSchema>;

export const DEFAULT_COMPOSER_STATE: ComposerControlState = {
  platform: "auto",
  slideCount: 7,
  model: "auto",
  aspect: "auto",
  imageResolution: "2K",
  videoResolution: "1080p",
  durationSec: 15,
  brandKitId: null,
  hook: "none",
  safeZoneGuides: true,
  aiDisclosure: true,
  polish: "perfection_loop",
  publish: "save_draft",
};

/** Request body the client sends alongside `messages` on every turn. */
export const ChatRequestExtrasSchema = z.object({
  composer: ComposerControlStateSchema,
});
export type ChatRequestExtras = z.infer<typeof ChatRequestExtrasSchema>;
