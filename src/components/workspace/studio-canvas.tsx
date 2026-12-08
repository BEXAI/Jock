"use client";
// Right-hand Studio Canvas drawer, resizable 460–560 px (spec §4). Shows the frame for the
// current settings with the platform safe zones, so creators see the constraints before spending.
import { Grid3x3, X } from "lucide-react";
import { useRef, useState } from "react";
import { resolveComposer } from "@/lib/composer/constraints";
import { PLATFORM_SPECS } from "@/lib/composer/options";
import { cn } from "@/lib/utils";
import { CANVAS_MAX_WIDTH, CANVAS_MIN_WIDTH, useComposerStore } from "@/stores/composer-store";

const ASPECT_CSS: Record<string, string> = { "4:5": "4 / 5", "9:16": "9 / 16", "1:1": "1 / 1", "16:9": "16 / 9", "21:9": "21 / 9", "3:4": "3 / 4" };

export function StudioCanvas({ onClose }: { onClose: () => void }) {
  const composer = useComposerStore((s) => s.composer);
  const width = useComposerStore((s) => s.canvasWidth);
  const setWidth = useComposerStore((s) => s.setCanvasWidth);
  const [overlay, setOverlay] = useState(true);
  const drag = useRef<{ x: number; w: number } | null>(null);
  const r = resolveComposer(composer);
  const spec = PLATFORM_SPECS[composer.platform];
  const vertical = r.aspect === "9:16";
  const igGrid = spec.instagramApi || composer.platform === "ig_carousel_export";
  const slides = r.kind === "carousel" ? r.slides : 1;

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
        <div>
          <h2 className="text-sm font-semibold">Studio Canvas</h2>
          <p className="text-xs text-subtle">{spec.label} · {r.aspect}{r.kind === "carousel" ? ` · ${slides} slides` : ""}</p>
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
            style={{ aspectRatio: ASPECT_CSS[r.aspect] }}
            data-testid="canvas-frame"
          >
            <div className="absolute inset-0 grid place-items-center px-6 text-center text-xs text-subtle">
              Your {r.kind === "pack" ? "assets" : r.kind} will appear here while it generates.
            </div>
            {overlay && vertical && (
              <>
                <div className="absolute inset-x-0 top-0 h-[14%] bg-danger/15 ring-1 ring-danger/30 ring-inset" title="Top 14%: covered by platform UI" />
                <div className="absolute inset-x-0 bottom-0 h-[35%] bg-danger/15 ring-1 ring-danger/30 ring-inset" title="Bottom 35%: covered by captions and buttons" />
              </>
            )}
            {overlay && !vertical && igGrid && r.aspect === "4:5" && (
              // IG profile grid crops 4:5 to ~3:4: ~67 px off each side of 1080 (6.2%), plus a 10% margin top and bottom.
              <div className="pointer-events-none absolute inset-y-[10%] inset-x-[6.2%] rounded-sm ring-2 ring-info/70" title="Profile grid 3:4 crop" />
            )}
          </div>
          {overlay && (
            <p className="mt-2 text-[11px] text-subtle">
              {vertical
                ? "Red bands: platform UI covers the top 14% and bottom 35%. Keep text out of them."
                : igGrid && r.aspect === "4:5"
                  ? "Blue box: what the Instagram profile grid shows (3:4 crop)."
                  : "No safe-zone guide for this format."}
            </p>
          )}
        </div>

        {r.kind === "carousel" && (
          <ol className="mt-5 flex gap-2 overflow-x-auto pb-2" aria-label="Slides">
            {Array.from({ length: slides }, (_, i) => (
              <li
                key={i}
                className="grid w-14 shrink-0 place-items-center rounded-lg border border-border bg-background text-[11px] text-subtle"
                style={{ aspectRatio: ASPECT_CSS[r.aspect] }}
              >
                {i + 1}
              </li>
            ))}
          </ol>
        )}

        <section className="mt-6">
          <h3 className="text-xs font-semibold tracking-wide text-subtle uppercase">Critique trace</h3>
          <p className="mt-1.5 text-xs text-subtle">Rubric scores from each polish pass will show here.</p>
        </section>
      </div>

      <footer className="border-t border-border p-4">
        <button type="button" disabled className="h-10 w-full rounded-full bg-accent text-sm font-medium text-accent-foreground disabled:opacity-40">
          Schedule to Calendar
        </button>
      </footer>
    </aside>
  );
}
