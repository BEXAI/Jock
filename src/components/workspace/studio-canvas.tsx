"use client";
// Right-hand Studio Canvas drawer, resizable 460–560 px (spec §4). Shows generated assets or
// the live frame for the current settings with platform safe zones and one-click download.
import { ArrowLeft, ArrowRight, Check, Copy, Download, FileArchive, Grid3x3, Wand2, X } from "lucide-react";
import { useRef, useState } from "react";
import { IG_API_MAX_SLIDES, moveSlide, splitForInstagram } from "@/lib/carousel/blueprint";
import { exportKit } from "@/lib/carousel/zip";
import { resolveComposer } from "@/lib/composer/constraints";
import { PLATFORM_SPECS } from "@/lib/composer/options";
import { cn } from "@/lib/utils";
import { CANVAS_MAX_WIDTH, CANVAS_MIN_WIDTH, useComposerStore } from "@/stores/composer-store";
import type { GeneratedAsset, GeneratedSlide } from "@/types/chat";

const ASPECT_CSS: Record<string, string> = { "4:5": "4 / 5", "9:16": "9 / 16", "1:1": "1 / 1", "16:9": "16 / 9", "21:9": "21 / 9", "3:4": "3 / 4" };

export function StudioCanvas({
  asset,
  onClose,
  onIterate,
}: {
  asset: GeneratedAsset | null;
  onClose: () => void;
  onIterate?: (asset: GeneratedAsset) => void;
}) {
  const composer = useComposerStore((s) => s.composer);
  const width = useComposerStore((s) => s.canvasWidth);
  const setWidth = useComposerStore((s) => s.setCanvasWidth);
  const [overlay, setOverlay] = useState(true);
  const [slideIdx, setSlideIdx] = useState(0);
  const [copied, setCopied] = useState(false);
  const drag = useRef<{ x: number; w: number } | null>(null);
  // Carousel Studio edits (order + copy) live per asset; switching assets starts fresh.
  const [edits, setEdits] = useState<{ assetId: string; slides: GeneratedSlide[] } | null>(null);
  const [exporting, setExporting] = useState<string | null>(null);
  const r = resolveComposer(composer);
  const spec = PLATFORM_SPECS[composer.platform];
  const deckSlides: GeneratedSlide[] = asset ? (edits?.assetId === asset.assetId ? edits.slides : asset.slides) : [];
  const updateSlides = (fn: (s: GeneratedSlide[]) => GeneratedSlide[]) => asset && setEdits({ assetId: asset.assetId, slides: fn(deckSlides) });

  const activeRatio = asset?.aspectRatio && ASPECT_CSS[asset.aspectRatio] ? asset.aspectRatio : r.aspect;
  const vertical = activeRatio === "9:16";
  const igGrid = spec.instagramApi || composer.platform === "ig_carousel_export" || Boolean(asset?.platform.toLowerCase().includes("instagram"));
  const slides = asset ? deckSlides.length : r.kind === "carousel" ? r.slides : 1;
  const clampedIdx = deckSlides.length > 0 ? Math.min(slideIdx, deckSlides.length - 1) : 0;
  const activeSlide = deckSlides[clampedIdx] ?? null;

  const moveActive = (delta: number) => {
    const to = clampedIdx + delta;
    if (to < 0 || to >= deckSlides.length) return;
    updateSlides((s) => moveSlide(s, clampedIdx, to));
    setSlideIdx(to);
  };
  const editActive = (patch: Partial<GeneratedSlide>) =>
    updateSlides((s) => s.map((slide, i) => (i === clampedIdx ? { ...slide, ...patch } : slide)));

  /** Mobile Export Kit: numbered images + caption.txt, built in the browser (no server, no AI spend). */
  const exportZip = async () => {
    if (!asset) return;
    setExporting("Packing…");
    try {
      const files = await Promise.all(deckSlides.map(async (s) => new Uint8Array(await (await fetch(s.imageUrl)).arrayBuffer())));
      const copy = deckSlides
        .map((s, i) => [`Slide ${i + 1}`, s.title, s.body].filter(Boolean).join("\n"))
        .join("\n\n");
      const zip = exportKit(files, [captionText, copy].filter(Boolean).join("\n\n---\n\n"), ext);
      const url = URL.createObjectURL(new Blob([zip as BlobPart], { type: "application/zip" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = `${baseName}-export-kit.zip`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      setExporting(null);
    } catch {
      setExporting("Couldn't pack the slides. Download them one by one instead.");
    }
  };
  const captionText = [asset?.caption, asset?.hashtags?.join(" ")].filter(Boolean).join("\n\n");

  const copyCaption = async () => {
    if (!captionText) return;
    try {
      await navigator.clipboard.writeText(captionText);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // clipboard unavailable
    }
  };

  const ext = activeSlide?.mimeType?.includes("jpeg") ? "jpg" : "png";
  const baseName = asset ? asset.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || asset.assetId : "jockai";
  const downloadName = asset ? `${baseName}${deckSlides.length > 1 ? `-slide-${clampedIdx + 1}` : ""}.${ext}` : "jockai-asset.png";
  const igParts = igGrid && deckSlides.length > IG_API_MAX_SLIDES && deckSlides.length <= 20 ? splitForInstagram(deckSlides) : null;

  return (
    <aside aria-label="Studio Canvas" style={{ width }} className="relative flex h-full shrink-0 flex-col border-l border-border bg-surface">
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize Studio Canvas"
        aria-valuemin={CANVAS_MIN_WIDTH}
        aria-valuemax={CANVAS_MAX_WIDTH}
        aria-valuenow={width}
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === "ArrowLeft") setWidth(width + 20);
          if (e.key === "ArrowRight") setWidth(width - 20);
        }}
        onPointerDown={(e) => {
          drag.current = { x: e.clientX, w: width };
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => drag.current && setWidth(drag.current.w + (drag.current.x - e.clientX))}
        onPointerUp={() => (drag.current = null)}
        className="absolute inset-y-0 -left-1 z-10 w-2 cursor-col-resize hover:bg-accent/30 focus-visible:bg-accent/40 focus-visible:outline-none"
      />
      <header className="flex h-14 items-center justify-between border-b border-border px-4">
        <div className="min-w-0 pr-2">
          <h2 className="truncate text-sm font-semibold">{asset ? asset.title : "Studio Canvas"}</h2>
          <p className="truncate text-xs text-subtle">
            {asset ? asset.platform : spec.label} · {activeRatio}
            {slides > 1 ? ` · ${slides} slides` : ""}
          </p>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setOverlay((o) => !o)}
            aria-pressed={overlay}
            title="Safe-zone overlay"
            className={cn("grid size-8 place-items-center rounded-lg hover:bg-surface-2", overlay ? "text-accent" : "text-muted")}
          >
            <Grid3x3 className="size-4" aria-hidden />
            <span className="sr-only">Safe-zone overlay</span>
          </button>
          <button type="button" onClick={onClose} aria-label="Close Studio Canvas" className="grid size-8 place-items-center rounded-lg text-muted hover:bg-surface-2">
            <X className="size-4" />
          </button>
        </div>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto p-5">
        <div className={cn("mx-auto", vertical ? "w-[58%]" : "w-full")}>
          <div
            className="relative overflow-hidden rounded-xl border border-dashed border-border bg-background"
            style={{ aspectRatio: ASPECT_CSS[activeRatio] }}
            data-testid="canvas-frame"
          >
            {asset?.kind === "video" && asset.videoUrl ? (
              <video src={asset.videoUrl} controls playsInline className="size-full object-cover" />
            ) : activeSlide ? (
              // eslint-disable-next-line @next/next/no-img-element -- generated data URLs and CDN previews
              <img src={activeSlide.imageUrl} alt={activeSlide.title ?? asset?.title ?? "Generated asset"} className="size-full object-cover" />
            ) : (
              <div className="absolute inset-0 grid place-items-center px-6 text-center text-xs text-subtle">
                Your {r.kind === "pack" ? "assets" : r.kind} will appear here while it generates.
              </div>
            )}
            {overlay && vertical && (
              <>
                <div className="pointer-events-none absolute inset-x-0 top-0 h-[14%] bg-danger/15 ring-1 ring-danger/30 ring-inset" title="Top 14%: covered by platform UI" />
                <div className="pointer-events-none absolute inset-x-0 bottom-0 h-[35%] bg-danger/15 ring-1 ring-danger/30 ring-inset" title="Bottom 35%: covered by captions and buttons" />
              </>
            )}
            {overlay && !vertical && igGrid && activeRatio === "4:5" && (
              // IG profile grid crops 4:5 to ~3:4: ~67 px off each side of 1080 (6.2%), plus a 10% margin top and bottom.
              <div className="pointer-events-none absolute inset-y-[10%] inset-x-[6.2%] rounded-sm ring-2 ring-info/70" title="Profile grid 3:4 crop" />
            )}
          </div>
          {overlay && (
            <p className="mt-2 text-[11px] text-subtle">
              {vertical
                ? "Red bands: platform UI covers the top 14% and bottom 35%. Keep text out of them."
                : igGrid && activeRatio === "4:5"
                  ? "Blue box: what the Instagram profile grid shows (3:4 crop)."
                  : "No safe-zone guide for this format."}
            </p>
          )}
        </div>

        {asset && deckSlides.length > 1 ? (
          <ol className="mt-5 flex gap-2 overflow-x-auto pb-2" aria-label="Slides">
            {deckSlides.map((s, i) => (
              <li
                key={s.index}
                className="shrink-0"
                draggable
                onDragStart={(e) => e.dataTransfer.setData("text/plain", String(i))}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  const from = Number(e.dataTransfer.getData("text/plain"));
                  if (Number.isInteger(from) && from !== i) {
                    updateSlides((all) => moveSlide(all, from, i));
                    setSlideIdx(i);
                  }
                }}
              >
                <button
                  type="button"
                  onClick={() => setSlideIdx(i)}
                  className={cn(
                    "relative block w-14 overflow-hidden rounded-lg border bg-background",
                    i === clampedIdx ? "border-accent ring-2 ring-accent/40" : "border-border opacity-75 hover:opacity-100",
                  )}
                  style={{ aspectRatio: ASPECT_CSS[activeRatio] }}
                  aria-label={`Slide ${i + 1}`}
                >
                  {/* eslint-disable-next-line @next/next/no-img-element -- generated data URLs */}
                  <img src={s.imageUrl} alt={s.title ?? `Slide ${i + 1}`} className="size-full object-cover" />
                  <span className="absolute right-1 bottom-1 rounded bg-black/70 px-1 text-[10px] text-white">{i + 1}</span>
                </button>
              </li>
            ))}
          </ol>
        ) : (
          !asset &&
          r.kind === "carousel" && (
            <ol className="mt-5 flex gap-2 overflow-x-auto pb-2" aria-label="Slides">
              {Array.from({ length: slides }, (_, i) => (
                <li
                  key={i}
                  className="grid w-14 shrink-0 place-items-center rounded-lg border border-border bg-background text-[11px] text-subtle"
                  style={{ aspectRatio: ASPECT_CSS[activeRatio] }}
                >
                  {i + 1}
                </li>
              ))}
            </ol>
          )
        )}

        {activeSlide && asset && deckSlides.length > 1 && (
          <section className="mt-5 rounded-xl border border-border bg-background p-3" aria-label="Carousel Studio">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold tracking-wide text-subtle uppercase">Slide {clampedIdx + 1} copy</h3>
              <div className="flex items-center gap-1">
                <button type="button" onClick={() => moveActive(-1)} disabled={clampedIdx === 0} aria-label="Move slide earlier" className="grid size-7 place-items-center rounded-md text-muted hover:bg-surface-2 disabled:opacity-40">
                  <ArrowLeft className="size-3.5" />
                </button>
                <button type="button" onClick={() => moveActive(1)} disabled={clampedIdx === deckSlides.length - 1} aria-label="Move slide later" className="grid size-7 place-items-center rounded-md text-muted hover:bg-surface-2 disabled:opacity-40">
                  <ArrowRight className="size-3.5" />
                </button>
              </div>
            </div>
            <label className="mt-2 block text-[11px] text-subtle">
              Headline
              <input
                value={activeSlide.title ?? ""}
                onChange={(e) => editActive({ title: e.target.value.slice(0, 140) })}
                className="mt-1 w-full rounded-lg border border-border bg-surface px-2.5 py-1.5 text-sm text-foreground focus:border-accent focus:outline-none"
              />
            </label>
            <label className="mt-2 block text-[11px] text-subtle">
              Body
              <textarea
                value={activeSlide.body ?? ""}
                onChange={(e) => editActive({ body: e.target.value.slice(0, 600) })}
                rows={3}
                className="mt-1 w-full resize-none rounded-lg border border-border bg-surface px-2.5 py-1.5 text-xs leading-5 text-foreground focus:border-accent focus:outline-none"
              />
            </label>
            <p className="mt-1.5 text-[11px] text-subtle">Drag thumbnails to reorder. Edits go into the export kit; nothing is regenerated.</p>
          </section>
        )}

        {igParts && (
          <p className="mt-3 rounded-lg border border-border bg-background p-2.5 text-[11px] leading-5 text-muted">
            Instagram&apos;s API publishes up to {IG_API_MAX_SLIDES} slides, so this deck schedules as {igParts.length} posts ({igParts.map((p) => p.length).join(" + ")} slides), or use the export kit to post all {deckSlides.length} from your phone.
          </p>
        )}

        {captionText && (
          <section className="mt-5">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold tracking-wide text-subtle uppercase">Caption</h3>
              <button
                type="button"
                onClick={() => void copyCaption()}
                className="flex items-center gap-1 rounded-md px-2 py-1 text-xs text-muted hover:bg-surface-2 hover:text-foreground"
              >
                {copied ? <Check className="size-3.5 text-success" /> : <Copy className="size-3.5" />}
                {copied ? "Copied" : "Copy"}
              </button>
            </div>
            <p className="mt-1.5 rounded-xl border border-border bg-background p-3 text-xs leading-5 whitespace-pre-wrap text-foreground">
              {captionText}
            </p>
          </section>
        )}

        <section className="mt-6">
          <h3 className="text-xs font-semibold tracking-wide text-subtle uppercase">Model &amp; generation</h3>
          <p className="mt-1.5 text-xs text-subtle">
            {asset ? `Generated with ${asset.modelUsed} · ${asset.aspectRatio}` : "Rubric scores and model metadata will show here."}
          </p>
        </section>
      </div>

      <footer className="space-y-2 border-t border-border p-4">
        {asset && onIterate && (
          <button
            type="button"
            onClick={() => onIterate(asset)}
            className="flex h-10 w-full items-center justify-center gap-2 rounded-full border border-border text-sm font-medium hover:bg-surface-2"
          >
            <Wand2 className="size-4" aria-hidden />
            Attach to prompt &amp; iterate
          </button>
        )}
        {asset && deckSlides.length > 1 && (
          <button
            type="button"
            onClick={() => void exportZip()}
            disabled={exporting === "Packing…"}
            className="flex h-10 w-full items-center justify-center gap-2 rounded-full border border-border text-sm font-medium hover:bg-surface-2 disabled:opacity-50"
          >
            <FileArchive className="size-4" aria-hidden />
            {exporting === "Packing…" ? "Packing…" : `Export kit (${deckSlides.length} slides + caption)`}
          </button>
        )}
        {exporting && exporting !== "Packing…" && <p className="text-center text-[11px] text-danger">{exporting}</p>}
        {asset?.kind === "video" && asset.videoUrl ? (
          <a
            href={asset.videoUrl}
            download={`${baseName}.mp4`}
            target="_blank"
            rel="noreferrer"
            className="flex h-10 w-full items-center justify-center gap-2 rounded-full bg-accent text-sm font-medium text-accent-foreground hover:opacity-90"
          >
            <Download className="size-4" aria-hidden />
            Download Video (MP4)
          </a>
        ) : activeSlide ? (
          <a
            href={activeSlide.imageUrl}
            download={downloadName}
            className="flex h-10 w-full items-center justify-center gap-2 rounded-full bg-accent text-sm font-medium text-accent-foreground hover:opacity-90"
          >
            <Download className="size-4" aria-hidden />
            Download {deckSlides.length > 1 ? `Slide ${clampedIdx + 1}` : "Asset"}
          </a>
        ) : (
          <button type="button" disabled className="h-10 w-full rounded-full bg-accent text-sm font-medium text-accent-foreground disabled:opacity-40">
            Download Asset
          </button>
        )}
      </footer>
    </aside>
  );
}
