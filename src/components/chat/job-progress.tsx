"use client";
// Live wrapper telemetry for one Trigger.dev run (spec §3): stage, draft thumbnails with critic
// scores, final result, and a Stop button wired to the run's control input stream.
import { useInputStreamSend, useRealtimeStream } from "@trigger.dev/react-hooks";
import { CircleCheck, CircleX, LoaderCircle, Square } from "lucide-react";
import { foldProgress, wrapperProgressStream, type WrapperControl } from "@/lib/wrapper/streams";

export function JobProgress({ runId, accessToken }: { runId: string; accessToken: string }) {
  const { parts, error } = useRealtimeStream(wrapperProgressStream, runId, { accessToken, throttleInMs: 250 });
  const control = useInputStreamSend<WrapperControl>("wrapper-control", runId, { accessToken });
  const view = foldProgress(parts ?? []);

  return (
    <div className="mt-2 space-y-2 text-xs">
      <div className="flex items-center gap-2 text-muted">
        {view.status === "running" && <LoaderCircle className="size-3.5 animate-spin motion-reduce:animate-none" aria-hidden />}
        {view.status === "completed" && <CircleCheck className="size-3.5 text-accent" aria-hidden />}
        {(view.status === "failed" || view.status === "cancelled") && <CircleX className="size-3.5 text-danger" aria-hidden />}
        <span className="min-w-0 flex-1 truncate">
          {error
            ? "Lost the live connection; the job keeps running."
            : view.status === "completed"
              ? `Done${view.score !== null ? ` · score ${view.score}/100` : ""}`
              : view.status === "failed"
                ? view.error
                : view.status === "cancelled"
                  ? "Stopped"
                  : (view.message ?? "Queued")}
        </span>
        {view.status === "running" && (
          <button
            type="button"
            onClick={() => control.send({ action: "stop" })}
            disabled={!control.isReady || control.isLoading}
            className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-0.5 hover:bg-surface-2 disabled:opacity-50"
          >
            <Square className="size-3" aria-hidden /> Stop
          </button>
        )}
      </div>

      {view.drafts.length > 0 && (
        <details className="rounded-lg border border-border bg-surface-2/50 px-2.5 py-1.5" open={view.status === "running"}>
          <summary className="cursor-pointer select-none text-muted">Critique trace</summary>
          <ol className="mt-1.5 space-y-1.5">
            {view.drafts.map((d) => (
              <li key={d.attempt} className="flex items-start gap-2">
                {d.previewUrl && /\.(png|jpe?g|webp)$/i.test(d.previewUrl) && (
                  // eslint-disable-next-line @next/next/no-img-element -- CDN draft previews
                  <img src={d.previewUrl} alt={`Draft ${d.attempt}`} className="size-10 shrink-0 rounded object-cover" />
                )}
                <span className="min-w-0">
                  <span className="font-medium">
                    Draft {d.attempt}
                    {d.score !== null ? `: ${d.score}` : ""}
                  </span>
                  {d.summary ? <span className="block text-subtle">{d.summary}</span> : null}
                </span>
              </li>
            ))}
          </ol>
        </details>
      )}

      {view.finalUrls.length > 0 && (
        <div className="flex gap-1.5">
          {view.finalUrls.map((u) =>
            /\.mp4$/i.test(u) ? (
              <video key={u} src={u} controls className="max-h-64 rounded-lg" />
            ) : (
              // eslint-disable-next-line @next/next/no-img-element -- CDN finals
              <img key={u} src={u} alt="Final" className="max-h-64 rounded-lg" />
            ),
          )}
        </div>
      )}
    </div>
  );
}
