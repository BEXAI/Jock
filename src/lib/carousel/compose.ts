import "server-only";
import { readFile } from "node:fs/promises";
import path from "node:path";
import satori from "satori";
import { exportSocialJpeg } from "@/lib/media/transcode";
import { IG_CANVAS, SAFE_ZONES, safeZoneRect, type CarouselBlueprint, type CarouselSlide, type TypographyPreset } from "./blueprint";

// Track A compositor (spec §7): blueprint -> Satori SVG -> sharp -> 1080x1350 progressive sRGB JPEG.
// Text is laid out inside the IG profile-grid safe zone so the 3:4 crop never clips it.

export interface FontSpec {
  name: string;
  data: ArrayBuffer | Buffer;
  weight?: 400 | 500 | 600 | 700 | 800 | 900;
  style?: "normal" | "italic";
}

let defaultFont: Buffer | null = null;
async function loadDefaultFont(): Promise<Buffer> {
  if (!defaultFont) defaultFont = await readFile(path.join(process.cwd(), "src/lib/carousel/fonts/Geist-Regular.ttf"));
  return defaultFont;
}

const TYPE_SCALE: Record<TypographyPreset, { headline: number; body: number; tracking: number; upper: boolean }> = {
  oversized_grotesk: { headline: 96, body: 34, tracking: -2, upper: false },
  editorial_serif: { headline: 76, body: 32, tracking: 0, upper: false },
  single_family_weight: { headline: 84, body: 34, tracking: -1, upper: true },
};

type Node = { type: string; props: Record<string, unknown> };
const el = (type: string, style: Record<string, unknown>, children?: unknown, extra: Record<string, unknown> = {}): Node => ({
  type,
  props: { style, ...(children === undefined ? {} : { children }), ...extra },
});

/** Builds the Satori element tree for one slide (exported for tests). */
export function slideTree(deck: CarouselBlueprint, slide: CarouselSlide, index: number, total: number): Node {
  const { width, height } = IG_CANVAS;
  const safe = safeZoneRect(SAFE_ZONES.ig_grid, width, height);
  const t = TYPE_SCALE[deck.typography];
  const justify = slide.align === "top" ? "flex-start" : slide.align === "center" ? "center" : "flex-end";
  const headlineSize = slide.headline.length > 60 ? Math.round(t.headline * 0.7) : t.headline;

  const layers: Node[] = [];
  if (slide.backgroundUrl) {
    layers.push(el("img", { position: "absolute", left: 0, top: 0, width, height, objectFit: "cover" }, undefined, { src: slide.backgroundUrl, width, height }));
    // Scrim so text stays legible over photos.
    layers.push(el("div", { position: "absolute", left: 0, top: 0, width, height, backgroundImage: "linear-gradient(180deg, rgba(0,0,0,0.05) 30%, rgba(0,0,0,0.65) 100%)" }));
  }
  layers.push(
    el(
      "div",
      { position: "absolute", left: safe.x, top: safe.y, width: safe.width, height: safe.height, display: "flex", flexDirection: "column", justifyContent: justify, gap: 28 },
      [
        el("div", { display: "flex", fontSize: 26, color: deck.palette.accent, letterSpacing: 2 }, slide.role === "cta" ? "SAVE + SHARE" : `${index + 1} / ${total}`),
        el("div", { display: "flex", fontSize: headlineSize, lineHeight: 1.05, letterSpacing: t.tracking, color: deck.palette.text }, t.upper ? slide.headline.toUpperCase() : slide.headline),
        ...(slide.body ? [el("div", { display: "flex", fontSize: t.body, lineHeight: 1.35, color: deck.palette.text, opacity: 0.88 }, slide.body)] : []),
        ...(deck.handle ? [el("div", { display: "flex", fontSize: 24, color: deck.palette.text, opacity: 0.7 }, `@${deck.handle.replace(/^@/, "")}`)] : []),
      ],
    ),
  );
  if (index < total - 1) {
    layers.push(el("div", { position: "absolute", right: safe.x, bottom: Math.round(height * 0.04), display: "flex", fontSize: 26, color: deck.palette.text, opacity: 0.75 }, "swipe →"));
  }
  return el("div", { width, height, display: "flex", position: "relative", backgroundColor: deck.palette.background, fontFamily: "Jockai" }, layers);
}

export async function renderSlideSvg(deck: CarouselBlueprint, index: number, fonts?: FontSpec[]): Promise<string> {
  const slide = deck.slides[index];
  if (!slide) throw new Error(`No slide ${index + 1}.`);
  const fontList = fonts?.length ? fonts : [{ name: "Jockai", data: await loadDefaultFont(), weight: 400 as const }];
  return satori(slideTree(deck, slide, index, deck.slides.length) as never, {
    width: IG_CANVAS.width,
    height: IG_CANVAS.height,
    fonts: fontList.map((f) => ({ name: f.name === fontList[0].name ? "Jockai" : f.name, data: f.data, weight: f.weight ?? 400, style: f.style ?? "normal" })),
  });
}

/** Renders one slide to an IG-ready JPEG (1080x1350, sRGB, < 7.5 MB). */
export async function renderSlideJpeg(deck: CarouselBlueprint, index: number, fonts?: FontSpec[]): Promise<Buffer> {
  const svg = await renderSlideSvg(deck, index, fonts);
  const { bytes } = await exportSocialJpeg(Buffer.from(svg), { ...IG_CANVAS, background: deck.palette.background });
  return bytes;
}

export async function renderDeck(deck: CarouselBlueprint, fonts?: FontSpec[]): Promise<Buffer[]> {
  const out: Buffer[] = [];
  for (let i = 0; i < deck.slides.length; i++) out.push(await renderSlideJpeg(deck, i, fonts));
  return out;
}
