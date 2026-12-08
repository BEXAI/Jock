"use client";
// Inline card for a `data-job-handle` part. Live progress (draft thumbnails, rubric scores,
// Stop/Steer) attaches here once trigger/streams.ts defines wrapperProgressStream and
// wrapperControlInput; until then the card shows the job and its credit hold.
import { Clapperboard, GalleryHorizontal, Image as ImageIcon, CalendarRange, LoaderCircle } from "lucide-react";
import type { JockaiDataParts } from "@/types/chat";

const ICONS = { image: ImageIcon, carousel: GalleryHorizontal, video: Clapperboard, campaign: CalendarRange } as const;

export function JobCard({ data, onOpen }: { data: JockaiDataParts["job-handle"]; onOpen: () => void }) {
  const Icon = ICONS[data.assetType];
  return (
    <button
      type="button"
      onClick={onOpen}
      className="flex w-full max-w-md items-center gap-3 rounded-2xl border border-border bg-surface p-3 text-left hover:bg-surface-2"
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
