import { z } from "zod";

// Carousel blueprint (spec §7, Track A): the structured deck Hydrogen writes and the Studio edits.
// Typography lives here, not in pixels, so a headline fix re-renders for $0 of AI spend.

export const TYPOGRAPHY_PRESETS = ["oversized_grotesk", "editorial_serif", "single_family_weight"] as const;
export type TypographyPreset = (typeof TYPOGRAPHY_PRESETS)[number];

const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/, "Use #RRGGBB.");

export const CarouselSlideSchema = z.object({
  role: z.enum(["hook", "body", "cta"]),
  headline: z.string().trim().min(1).max(140),
  body: z.string().trim().max(600).default(""),
  /** https or data: image behind the text (Nano Banana 3 background or cutout). */
  backgroundUrl: z.string().max(12_000_000).optional(),
  align: z.enum(["top", "center", "bottom"]).default("bottom"),
});
export type CarouselSlide = z.output<typeof CarouselSlideSchema>;

export const CarouselBlueprintSchema = z.object({
  title: z.string().trim().min(1).max(200),
  typography: z.enum(TYPOGRAPHY_PRESETS).default("oversized_grotesk"),
  palette: z
    .object({ background: hex.default("#111114"), text: hex.default("#ffffff"), accent: hex.default("#7c5cff") })
    .default({ background: "#111114", text: "#ffffff", accent: "#7c5cff" }),
  handle: z.string().trim().max(40).optional(),
  slides: z.array(CarouselSlideSchema).min(1).max(35),
});
export type CarouselBlueprint = z.output<typeof CarouselBlueprintSchema>;
export type CarouselBlueprintInput = z.input<typeof CarouselBlueprintSchema>;

/** IG feed carousel canvas (4:5). Auto-published IG carousels must be 4:5 (Meta error 36003 for 3:4). */
export const IG_CANVAS = { width: 1080, height: 1350 } as const;

/** Instagram API publishes 2-10 children per carousel. */
export const IG_API_MAX_SLIDES = 10;
export const IG_API_MIN_SLIDES = 2;

/**
 * Splits a deck for Instagram's API: up to 10 slides publish as-is; 11-20 become balanced
 * parts ("Part 1 / Part 2") so each is a valid 2-10 slide carousel. Beyond 20, IG can't take it.
 */
export function splitForInstagram<T>(slides: readonly T[]): T[][] {
  if (slides.length <= IG_API_MAX_SLIDES) return [slides.slice()];
  if (slides.length > 20) throw new Error("Instagram carousels top out at 20 slides; use TikTok (up to 35) or trim the deck.");
  const first = Math.ceil(slides.length / 2);
  return [slides.slice(0, first), slides.slice(first)];
}

/** Moves one slide (Studio drag-reorder), returning a new array. */
export function moveSlide<T>(slides: readonly T[], from: number, to: number): T[] {
  const out = slides.slice();
  if (from < 0 || from >= out.length || to < 0 || to >= out.length) return out;
  const [s] = out.splice(from, 1);
  out.splice(to, 0, s);
  return out;
}

export interface SafeZone {
  label: string;
  /** Fractions of width/height kept clear. */
  top: number;
  bottom: number;
  left: number;
  right: number;
}

/** Safe zones from spec §7: IG profile grid crops a 4:5 post to ~3:4 (≈6.2% per side) plus 10% top/bottom margins. */
export const SAFE_ZONES = {
  ig_grid: { label: "IG 3:4 profile grid", top: 0.1, bottom: 0.1, left: 0.0625, right: 0.0625 },
  vertical_ui: { label: "Reels / TikTok UI", top: 0.14, bottom: 0.35, left: 0.04, right: 0.12 },
} as const satisfies Record<string, SafeZone>;

export function safeZoneRect(zone: SafeZone, width: number, height: number) {
  return {
    x: Math.round(width * zone.left),
    y: Math.round(height * zone.top),
    width: Math.round(width * (1 - zone.left - zone.right)),
    height: Math.round(height * (1 - zone.top - zone.bottom)),
  };
}
