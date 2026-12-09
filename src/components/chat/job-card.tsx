"use client";
// Inline cards for job handles, generated assets, and schedule drafts.
import { Clapperboard, Download, GalleryHorizontal, Image as ImageIcon, CalendarRange, LoaderCircle, Sparkles, Wand2 } from "lucide-react";
import type { GeneratedAsset, JockaiDataParts } from "@/types/chat";
import { JobProgress } from "./job-progress";

const ICONS = { image: ImageIcon, carousel: GalleryHorizontal, video: Clapperboard, campaign: CalendarRange } as const;

export function JobCard({ data, onOpen }: { data: JockaiDataParts["job-handle"]; onOpen: () => void }) {
  const Icon = ICONS[data.assetType];
  return (
    <div className="w-full max-w-md">
      <button
        type="button"
        onClick={onOpen}
        className="flex w-full items-center gap-3 rounded-2xl border border-border bg-surface p-3 text-left hover:bg-surface-2"
      >
        <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-surface-2">
          <Icon className="size-5 text-muted" aria-hidden />
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2 text-sm font-medium capitalize">
            {data.assetType} job
            <LoaderCircle className="size-3.5 animate-spin text-subtle motion-reduce:animate-none" aria-hidden />
          </span>
          <span className="block truncate text-xs text-subtle">
            ~{data.estimatedCredits} cr estimated · {data.reservedCredits} cr held · {data.jobId}
          </span>
        </span>
        <span className="text-xs text-accent">Open in Studio</span>
      </button>
      {data.runId && data.publicAccessToken ? (
        <JobProgress runId={data.runId} accessToken={data.publicAccessToken} />
      ) : null}
    </div>
  );
}

export function GeneratedAssetCard({
  asset,
  onSelect,
  onIterate,
}: {
  asset: GeneratedAsset;
  onSelect: (asset: GeneratedAsset) => void;
  onIterate?: (asset: GeneratedAsset) => void;
}) {
  const first = asset.slides[0];
  const ext = first?.mimeType?.includes("jpeg") ? "jpg" : "png";
  const safeName = asset.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || asset.assetId;

  return (
    <div className="w-full max-w-lg overflow-hidden rounded-2xl border border-border bg-surface">
      {first && (
        <button
          type="button"
          onClick={() => onSelect(asset)}
          className="group relative block w-full overflow-hidden bg-background text-left"
        >
          {/* eslint-disable-next-line @next/next/no-img-element -- generated data URLs and CDN previews */}
          <img
            src={first.imageUrl}
            alt={asset.title}
            className="max-h-[420px] w-full object-contain transition-transform duration-200 group-hover:scale-[1.01]"
          />
          {asset.slides.length > 1 && (
            <span className="absolute right-3 bottom-3 rounded-full bg-black/75 px-2.5 py-1 text-xs font-medium text-white backdrop-blur-sm">
              1 / {asset.slides.length} slides
            </span>
          )}
        </button>
      )}
      <div className="flex items-center justify-between gap-3 border-t border-border px-3.5 py-2.5">
        <div className="min-w-0">
          <p className="flex items-center gap-1.5 truncate text-sm font-medium">
            <Sparkles className="size-3.5 shrink-0 text-accent" aria-hidden />
            <span className="truncate">{asset.title}</span>
          </p>
          <p className="truncate text-xs text-subtle">
            {asset.platform} · {asset.aspectRatio}
            {asset.slides.length > 1 ? ` · ${asset.slides.length} slides` : ""} · {asset.modelUsed}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {onIterate && (
            <button
              type="button"
              onClick={() => onIterate(asset)}
              title="Attach to prompt to modify or iterate"
              className="flex h-8 items-center gap-1 rounded-lg border border-border px-2.5 text-xs font-medium text-muted hover:bg-surface-2 hover:text-foreground"
            >
              <Wand2 className="size-3.5" aria-hidden />
              Iterate
            </button>
          )}
          {first && (
            <a
              href={first.imageUrl}
              download={`${safeName}.${ext}`}
              className="grid size-8 place-items-center rounded-lg border border-border text-muted hover:bg-surface-2 hover:text-foreground"
              aria-label="Download image"
              title="Download"
            >
              <Download className="size-3.5" />
            </a>
          )}
          <button
            type="button"
            onClick={() => onSelect(asset)}
            className="h-8 rounded-lg bg-accent px-3 text-xs font-medium text-accent-foreground hover:opacity-90"
          >
            Open in Studio
          </button>
        </div>
      </div>
    </div>
  );
}

export function ScheduleDraftCard({ data }: { data: JockaiDataParts["schedule-draft"] }) {
  const when = new Date(data.scheduledForIso);
  const label = Number.isNaN(when.getTime())
    ? data.scheduledForIso
    : new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short", timeZone: data.timezone }).format(when);
  return (
    <div className="flex max-w-md items-center gap-3 rounded-2xl border border-border bg-surface p-3 text-sm">
      <CalendarRange className="size-5 text-muted" aria-hidden />
      <span>
        Scheduled for <strong className="font-medium">{data.platform}</strong> · {label}
        <span className="block text-xs text-subtle">{data.timezone}</span>
      </span>
    </div>
  );
}
