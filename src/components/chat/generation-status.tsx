"use client";
// Live generation countdown cards, HappyWan video job poller + player, and inline tool error cards.
import { AlertTriangle, CheckCircle2, Clapperboard, Clock, Download, LoaderCircle, RefreshCw, Sparkles, Wand2, XCircle } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import type { GeneratedAsset, VideoJobData } from "@/types/chat";

export interface UiToastNotice {
  id: string;
  tone: "error" | "warning" | "success";
  title: string;
  message: string;
  actionLabel?: string;
  onAction?: () => void;
}

export function formatClock(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${String(rem).padStart(2, "0")}`;
}

const TOOL_META: Record<string, { title: string; subtitle: string; etaSec: number }> = {
  "tool-generate_social_image": {
    title: "Generating image",
    subtitle: "Nano Banana 3",
    etaSec: 22,
  },
  "tool-generate_carousel_slides": {
    title: "Generating carousel slides",
    subtitle: "Multi-slide visual deck",
    etaSec: 45,
  },
  "tool-generate_social_video": {
    title: "Submitting video to HappyWan",
    subtitle: "Connecting to fal.ai queue",
    etaSec: 10,
  },
  "tool-create_schedule_draft": {
    title: "Creating schedule draft",
    subtitle: "Preparing calendar slot",
    etaSec: 5,
  },
};

/**
 * Shown inline while a chat media tool is running so the user sees a ticking countdown,
 * progress bar, elapsed timer, and an automatic "taking longer than usual" notice if stalled.
 */
export function LiveCountdownCard({ toolType }: { toolType: string }) {
  const meta = TOOL_META[toolType] ?? { title: "Generating asset", subtitle: "Running tool", etaSec: 25 };
  const startedAtRef = useRef<number | null>(null);
  const [elapsedSec, setElapsedSec] = useState(0);

  useEffect(() => {
    startedAtRef.current = Date.now();
    const timer = setInterval(() => {
      if (startedAtRef.current !== null) {
        setElapsedSec(Math.floor((Date.now() - startedAtRef.current) / 1000));
      }
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  const remainingSec = Math.max(0, meta.etaSec - elapsedSec);
  const overtime = elapsedSec > meta.etaSec;
  const pct = overtime ? 96 : Math.min(94, Math.max(6, Math.round((elapsedSec / meta.etaSec) * 100)));

  return (
    <div
      role="status"
      aria-live="polite"
      className={cn(
        "w-full max-w-md rounded-2xl border p-3.5",
        overtime ? "border-warning/50 bg-warning/8" : "border-border bg-surface",
      )}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="grid size-8 shrink-0 place-items-center rounded-xl bg-surface-2">
            <LoaderCircle className={cn("size-4 animate-spin motion-reduce:animate-none", overtime ? "text-warning" : "text-accent")} aria-hidden />
          </span>
          <div className="min-w-0">
            <p className="truncate text-sm font-medium">{meta.title}</p>
            <p className="truncate text-xs text-subtle">
              {overtime ? "Taking longer than usual — still waiting on provider…" : meta.subtitle}
            </p>
          </div>
        </div>
        <span
          className={cn(
            "flex shrink-0 items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium tabular-nums",
            overtime ? "bg-warning/15 text-warning" : "bg-surface-2 text-foreground",
          )}
        >
          <Clock className="size-3" aria-hidden />
          {overtime ? `+${formatClock(elapsedSec - meta.etaSec)}` : `${formatClock(remainingSec)} left`}
        </span>
      </div>

      <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-surface-2">
        <div
          className={cn("h-full rounded-full transition-[width] duration-700", overtime ? "bg-warning" : "bg-accent")}
          style={{ width: `${pct}%` }}
        />
      </div>
      <div className="mt-1.5 flex items-center justify-between text-[11px] text-subtle tabular-nums">
        <span>Elapsed {formatClock(elapsedSec)}</span>
        <span>Est. total ~{formatClock(meta.etaSec)}</span>
      </div>
    </div>
  );
}

/**
 * Visible inline failure card when a tool call throws or returns `{ ok: false, error }`.
 */
export function ToolErrorCard({
  title,
  message,
  onRetry,
}: {
  title: string;
  message: string;
  onRetry?: () => void;
}) {
  return (
    <div role="alert" className="w-full max-w-md rounded-2xl border border-danger/50 bg-danger/10 p-3.5 text-sm">
      <div className="flex items-start gap-2.5">
        <AlertTriangle className="mt-0.5 size-4 shrink-0 text-danger" aria-hidden />
        <div className="min-w-0 flex-1">
          <p className="font-medium text-foreground">{title}</p>
          <p className="mt-0.5 text-xs leading-5 text-muted">{message}</p>
        </div>
        {onRetry && (
          <button
            type="button"
            onClick={onRetry}
            className="flex shrink-0 items-center gap-1 rounded-full border border-border bg-elevated px-3 py-1 text-xs font-medium hover:bg-surface-2"
          >
            <RefreshCw className="size-3" aria-hidden />
            Retry
          </button>
        )}
      </div>
    </div>
  );
}

interface CompletedVideo {
  videoUrl: string;
  contentType: string | null;
  durationSec: number;
  width: number | null;
  height: number | null;
}

const VIDEO_CACHE_PREFIX = "jockai-video-done:";

function readCachedVideo(requestId: string): CompletedVideo | null {
  try {
    const raw = localStorage.getItem(VIDEO_CACHE_PREFIX + requestId);
    return raw ? (JSON.parse(raw) as CompletedVideo) : null;
  } catch {
    return null;
  }
}

function writeCachedVideo(requestId: string, video: CompletedVideo) {
  try {
    localStorage.setItem(VIDEO_CACHE_PREFIX + requestId, JSON.stringify(video));
  } catch {
    // ignore quota error
  }
}

function buildVideoAsset(job: VideoJobData, video: CompletedVideo): GeneratedAsset {
  return {
    assetId: job.jobId,
    kind: "video",
    title: job.title,
    platform: job.platform,
    aspectRatio: job.aspectRatio,
    modelUsed: `fal:${job.endpoint}`,
    caption: job.caption,
    hashtags: job.hashtags,
    slides: [],
    videoUrl: video.videoUrl,
    durationSec: video.durationSec || job.durationSec,
    createdAtIso: job.startedAtIso,
  };
}

/**
 * Live HappyWan video generation card: polls fal.ai via /api/video/status, ticks a real
 * countdown clock, shows queue position, supports Cancel, surfaces failures loudly, and
 * transitions directly into an inline <video> player + Studio Canvas handoff when done.
 */
export function VideoJobCard({
  job,
  onSelectAsset,
  onIterateAsset,
  onNotify,
  onRetry,
}: {
  job: VideoJobData;
  onSelectAsset: (asset: GeneratedAsset) => void;
  onIterateAsset?: (asset: GeneratedAsset) => void;
  onNotify?: (notice: UiToastNotice) => void;
  onRetry?: () => void;
}) {
  const [cached] = useState<CompletedVideo | null>(() => readCachedVideo(job.requestId));
  const [phase, setPhase] = useState<"IN_QUEUE" | "IN_PROGRESS" | "COMPLETED" | "FAILED" | "CANCELED">(
    cached ? "COMPLETED" : "IN_QUEUE",
  );
  const [queuePosition, setQueuePosition] = useState<number | null>(null);
  const [falLogs, setFalLogs] = useState<string[]>([]);
  const [lastCheckedMs, setLastCheckedMs] = useState<number | null>(null);
  const [video, setVideo] = useState<CompletedVideo | null>(cached);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [canceling, setCanceling] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(() => {
    const started = Date.parse(job.startedAtIso);
    return Number.isFinite(started) ? Math.max(0, Math.floor((Date.now() - started) / 1000)) : 0;
  });

  const notifiedRef = useRef(false);
  const onNotifyRef = useRef(onNotify);
  const onSelectRef = useRef(onSelectAsset);
  useEffect(() => {
    onNotifyRef.current = onNotify;
    onSelectRef.current = onSelectAsset;
  }, [onNotify, onSelectAsset]);

  // 1-second countdown clock while active.
  useEffect(() => {
    if (phase === "COMPLETED" || phase === "FAILED" || phase === "CANCELED") return;
    const started = Date.parse(job.startedAtIso);
    const originMs = Number.isFinite(started) ? started : Date.now();
    const timer = setInterval(() => {
      setElapsedSec(Math.max(0, Math.floor((Date.now() - originMs) / 1000)));
    }, 1000);
    return () => clearInterval(timer);
  }, [phase, job.startedAtIso]);

  // Poll /api/video/status every 4s while queued/rendering.
  useEffect(() => {
    if (phase === "COMPLETED" || phase === "FAILED" || phase === "CANCELED") return;
    let active = true;
    let consecutiveNetErrors = 0;

    const poll = async () => {
      try {
        const res = await fetch("/api/video/status", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ endpoint: job.endpoint, requestId: job.requestId }),
        });
        const data = (await res.json()) as {
          status?: "IN_QUEUE" | "IN_PROGRESS" | "COMPLETED" | "FAILED";
          queuePosition?: number | null;
          logs?: string[];
          checkedAtIso?: string;
          video?: CompletedVideo;
          error?: string;
          retryable?: boolean;
        };
        if (!active) return;
        setLastCheckedMs(Date.now());
        if (Array.isArray(data.logs) && data.logs.length > 0) {
          setFalLogs(data.logs);
        }

        if (!res.ok || data.status === "FAILED") {
          const msg = data.error || `HappyWan video job failed (HTTP ${res.status}).`;
          if (data.retryable && consecutiveNetErrors < 3) {
            consecutiveNetErrors += 1;
            return;
          }
          setPhase("FAILED");
          setErrorMsg(msg);
          if (!notifiedRef.current) {
            notifiedRef.current = true;
            onNotifyRef.current?.({
              id: `vid-fail-${job.jobId}`,
              tone: "error",
              title: "HappyWan video generation failed",
              message: msg,
            });
          }
          return;
        }

        consecutiveNetErrors = 0;
        if (data.status === "COMPLETED" && data.video?.videoUrl) {
          writeCachedVideo(job.requestId, data.video);
          setVideo(data.video);
          setPhase("COMPLETED");
          const asset = buildVideoAsset(job, data.video);
          if (!notifiedRef.current) {
            notifiedRef.current = true;
            onNotifyRef.current?.({
              id: `vid-ok-${job.jobId}`,
              tone: "success",
              title: "HappyWan video ready",
              message: `${job.title} (${job.resolution} · ${Math.round(data.video.durationSec || job.durationSec)}s)`,
              actionLabel: "Open in Studio",
              onAction: () => onSelectRef.current(asset),
            });
          }
          return;
        }

        if (data.status === "IN_PROGRESS" || data.status === "IN_QUEUE") {
          setPhase(data.status);
          setQueuePosition(data.queuePosition ?? null);
        }
      } catch (err) {
        if (!active) return;
        consecutiveNetErrors += 1;
        if (consecutiveNetErrors >= 4) {
          const msg = err instanceof Error ? err.message : "Lost connection while checking HappyWan status.";
          setPhase("FAILED");
          setErrorMsg(msg);
          if (!notifiedRef.current) {
            notifiedRef.current = true;
            onNotifyRef.current?.({
              id: `vid-net-${job.jobId}`,
              tone: "error",
              title: "Video status check failed",
              message: msg,
            });
          }
        }
      }
    };

    void poll();
    const interval = setInterval(() => void poll(), 4000);
    return () => {
      active = false;
      clearInterval(interval);
    };
  }, [phase, job]);

  const handleCancel = async () => {
    setCanceling(true);
    try {
      await fetch("/api/video/cancel", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ endpoint: job.endpoint, requestId: job.requestId }),
      });
    } finally {
      setCanceling(false);
      setPhase("CANCELED");
    }
  };

  if (phase === "COMPLETED" && video) {
    const asset = buildVideoAsset(job, video);
    const safeName = job.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || job.jobId;
    return (
      <div className="w-full max-w-lg overflow-hidden rounded-2xl border border-border bg-surface">
        <div className="relative bg-black">
          <video
            src={video.videoUrl}
            controls
            playsInline
            className="max-h-[440px] w-full object-contain"
          />
          <span className="pointer-events-none absolute top-3 left-3 flex items-center gap-1 rounded-full bg-black/75 px-2.5 py-1 text-[11px] font-medium text-white backdrop-blur-sm">
            <CheckCircle2 className="size-3 text-success" aria-hidden />
            HappyWan · {job.resolution} · {Math.round(video.durationSec || job.durationSec)}s
          </span>
        </div>
        <div className="flex items-center justify-between gap-3 border-t border-border px-3.5 py-2.5">
          <div className="min-w-0">
            <p className="flex items-center gap-1.5 truncate text-sm font-medium">
              <Sparkles className="size-3.5 shrink-0 text-accent" aria-hidden />
              <span className="truncate">{job.title}</span>
            </p>
            <p className="truncate text-xs text-subtle">
              {job.platform} · {job.aspectRatio} · fal:{job.endpoint}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {onIterateAsset && (
              <button
                type="button"
                onClick={() => onIterateAsset(asset)}
                title="Attach video to prompt to edit or extend"
                className="flex h-8 items-center gap-1 rounded-lg border border-border px-2.5 text-xs font-medium text-muted hover:bg-surface-2 hover:text-foreground"
              >
                <Wand2 className="size-3.5" aria-hidden />
                Iterate
              </button>
            )}
            <a
              href={video.videoUrl}
              download={`${safeName}.mp4`}
              target="_blank"
              rel="noreferrer"
              className="grid size-8 place-items-center rounded-lg border border-border text-muted hover:bg-surface-2 hover:text-foreground"
              aria-label="Download video"
              title="Download MP4"
            >
              <Download className="size-3.5" />
            </a>
            <button
              type="button"
              onClick={() => onSelectAsset(asset)}
              className="h-8 rounded-lg bg-accent px-3 text-xs font-medium text-accent-foreground hover:opacity-90"
            >
              Open in Studio
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (phase === "FAILED") {
    return (
      <ToolErrorCard
        title={`HappyWan video failed (${job.title})`}
        message={errorMsg ?? "The video provider rejected or dropped this render job."}
        onRetry={onRetry}
      />
    );
  }

  if (phase === "CANCELED") {
    return (
      <div className="flex w-full max-w-md items-center gap-2.5 rounded-2xl border border-border bg-surface p-3.5 text-xs text-muted">
        <XCircle className="size-4 shrink-0 text-subtle" aria-hidden />
        <span>Canceled HappyWan video job ({job.title}).</span>
      </div>
    );
  }

  const remainingSec = Math.max(0, job.estimatedSeconds - elapsedSec);
  const overtime = elapsedSec > job.estimatedSeconds;
  const pct = overtime ? 95 : Math.min(93, Math.max(5, Math.round((elapsedSec / job.estimatedSeconds) * 100)));
  const statusLabel =
    phase === "IN_QUEUE"
      ? queuePosition != null
        ? `Queued on HappyWan (position #${queuePosition + 1})`
        : "Queued on HappyWan (fal.ai)"
      : "Rendering video + synchronized audio on HappyWan";

  return (
    <div
      role="status"
      aria-live="polite"
      className={cn(
        "w-full max-w-lg rounded-2xl border p-4",
        overtime ? "border-warning/50 bg-warning/8" : "border-border bg-surface",
      )}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-surface-2">
            <Clapperboard className={cn("size-5", overtime ? "text-warning" : "text-accent")} aria-hidden />
          </span>
          <div className="min-w-0">
            <p className="flex items-center gap-2 truncate text-sm font-semibold">
              <span className="truncate">{job.title}</span>
              <LoaderCircle className={cn("size-3.5 shrink-0 animate-spin motion-reduce:animate-none", overtime ? "text-warning" : "text-accent")} aria-hidden />
            </p>
            <p className="truncate text-xs text-muted">{statusLabel}</p>
          </div>
        </div>
        <span
          className={cn(
            "flex shrink-0 items-center gap-1 rounded-full px-2.5 py-1 text-xs font-semibold tabular-nums",
            overtime ? "bg-warning/15 text-warning" : "bg-surface-2 text-foreground",
          )}
        >
          <Clock className="size-3" aria-hidden />
          {overtime ? `Overtime +${formatClock(elapsedSec - job.estimatedSeconds)}` : `${formatClock(remainingSec)} left`}
        </span>
      </div>

      <div className="mt-3.5 h-2 w-full overflow-hidden rounded-full bg-surface-2">
        <div
          className={cn("h-full rounded-full transition-[width] duration-700", overtime ? "bg-warning" : "bg-accent")}
          style={{ width: `${pct}%` }}
        />
      </div>

      <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-subtle tabular-nums">
        <span>
          Elapsed {formatClock(elapsedSec)} · Est. ~{formatClock(job.estimatedSeconds)} · {job.resolution} · {job.durationSec}s · {job.aspectRatio}
        </span>
        <button
          type="button"
          onClick={() => void handleCancel()}
          disabled={canceling}
          className="rounded-full border border-border px-2.5 py-0.5 text-[11px] font-medium text-muted hover:bg-surface-2 hover:text-foreground disabled:opacity-40"
        >
          {canceling ? "Canceling…" : "Cancel"}
        </button>
      </div>

      <div className="mt-2 flex items-center justify-between gap-2 border-t border-border/50 pt-2 text-[10px] text-subtle">
        <span className="flex min-w-0 items-center gap-1.5 truncate">
          <span className="size-1.5 shrink-0 rounded-full bg-success" aria-hidden />
          <span className="truncate">
            {falLogs.length > 0
              ? falLogs[falLogs.length - 1]
              : lastCheckedMs
                ? `Live fal.ai heartbeat · ${job.endpoint.split("/").pop()} · id ${job.requestId.slice(0, 8)}`
                : `Connecting to fal.ai · id ${job.requestId.slice(0, 8)}`}
          </span>
        </span>
        {lastCheckedMs && <span className="shrink-0 tabular-nums">polling every 4s</span>}
      </div>
    </div>
  );
}
