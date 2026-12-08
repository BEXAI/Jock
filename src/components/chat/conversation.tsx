"use client";
// Message list. Follows new output only while the reader is pinned to the bottom, so
// scrolling up to read never gets yanked back down mid-stream.
import { ArrowDown, LoaderCircle } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ChatStatus } from "ai";
import type { GeneratedAsset, JockaiUIMessage } from "@/types/chat";
import { cn } from "@/lib/utils";
import { GeneratedAssetCard, JobCard, ScheduleDraftCard } from "./job-card";

const PIN_THRESHOLD_PX = 80;

export function Conversation({
  messages,
  status,
  error,
  onRetry,
  onOpenCanvas,
  onSelectAsset,
}: {
  messages: JockaiUIMessage[];
  status: ChatStatus;
  error: Error | undefined;
  onRetry: () => void;
  onOpenCanvas: () => void;
  onSelectAsset: (asset: GeneratedAsset) => void;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const pinnedRef = useRef(true);
  const [showJump, setShowJump] = useState(false);

  const onScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const pinned = el.scrollHeight - el.scrollTop - el.clientHeight < PIN_THRESHOLD_PX;
    pinnedRef.current = pinned;
    setShowJump(!pinned);
  }, []);

  const jumpToBottom = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    pinnedRef.current = true;
    setShowJump(false);
  }, []);

  // A new user turn always re-pins.
  const lastRole = messages.at(-1)?.role;
  useEffect(() => {
    if (lastRole === "user") pinnedRef.current = true;
  }, [lastRole, messages.length]);

  useLayoutEffect(() => {
    if (pinnedRef.current && scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  }, [messages, status]);

  const waiting = status === "submitted";

  return (
    <div className="relative min-h-0 flex-1">
      <div ref={scrollRef} onScroll={onScroll} className="h-full overflow-y-auto [overflow-anchor:none]">
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 pt-8 pb-6" role="log" aria-live="polite" aria-busy={status === "streaming" || waiting}>
          {messages.map((m) => (
            <Message key={m.id} message={m} onOpenCanvas={onOpenCanvas} onSelectAsset={onSelectAsset} />
          ))}
          {waiting && <p className="shimmer text-sm">Thinking…</p>}
          {error && (
            <div role="alert" className="flex items-center justify-between gap-3 rounded-2xl border border-danger/40 bg-danger/8 px-4 py-3 text-sm">
              <span>{describeError(error)}</span>
              <button type="button" onClick={onRetry} className="shrink-0 rounded-full border border-border bg-elevated px-3 py-1 text-xs font-medium hover:bg-surface-2">
                Retry
              </button>
            </div>
          )}
        </div>
      </div>
      {showJump && (
        <button
          type="button"
          onClick={jumpToBottom}
          aria-label="Jump to latest"
          className="absolute bottom-3 left-1/2 grid size-8 -translate-x-1/2 place-items-center rounded-full border border-border bg-elevated shadow-lg hover:bg-surface-2"
        >
          <ArrowDown className="size-4" />
        </button>
      )}
    </div>
  );
}

function describeError(error: Error): string {
  const msg = error.message || "";
  try {
    const parsed = JSON.parse(msg) as { error?: string };
    if (typeof parsed.error === "string" && parsed.error.trim()) return parsed.error;
  } catch {
    // not JSON
  }
  if (/\b(404|405)\b|not found/i.test(msg)) return "The chat backend isn't connected yet (/api/chat is not available).";
  if (/\b401\b|unauthori[sz]ed/i.test(msg)) return "Your session has expired. Sign in again to continue.";
  if (/\b402\b|insufficient/i.test(msg)) return "Not enough credits for this request. Top up or pick a cheaper setting.";
  if (/GEMINI_API_KEY|GOOGLE_GENERATIVE_AI_API_KEY|API key/i.test(msg)) {
    return "Server API key missing or invalid. Add GEMINI_API_KEY in your environment variables.";
  }
  return msg.length > 0 && msg.length < 220 ? msg : "Something went wrong while generating a reply.";
}

function Message({
  message,
  onOpenCanvas,
  onSelectAsset,
}: {
  message: JockaiUIMessage;
  onOpenCanvas: () => void;
  onSelectAsset: (asset: GeneratedAsset) => void;
}) {
  const isUser = message.role === "user";
  return (
    <div className={cn("flex flex-col gap-2", isUser ? "items-end" : "items-start")}>
      {message.parts.map((part, i) => {
        const key = `${message.id}-${i}`;
        switch (part.type) {
          case "text":
            return (
              <div
                key={key}
                className={cn(
                  "text-[15px] leading-7 whitespace-pre-wrap",
                  isUser ? "max-w-[85%] rounded-3xl bg-surface-2 px-4 py-2.5" : "w-full text-foreground",
                )}
              >
                {part.text}
              </div>
            );
          case "reasoning":
            return part.text ? (
              <details key={key} className="w-full text-sm text-subtle">
                <summary className="cursor-pointer select-none">Reasoning</summary>
                <p className="mt-1 whitespace-pre-wrap">{part.text}</p>
              </details>
            ) : null;
          case "file":
            return part.mediaType.startsWith("image/") ? (
              // eslint-disable-next-line @next/next/no-img-element -- user attachments are arbitrary data/blob URLs
              <img key={key} src={part.url} alt={part.filename ?? "Attachment"} className="max-h-64 rounded-2xl border border-border" />
            ) : (
              <span key={key} className="rounded-xl border border-border px-3 py-1.5 text-xs text-muted">{part.filename ?? part.mediaType}</span>
            );
          case "data-job-handle":
            return <JobCard key={key} data={part.data} onOpen={onOpenCanvas} />;
          case "data-generated-asset":
            return <GeneratedAssetCard key={key} asset={part.data} onSelect={onSelectAsset} />;
          case "data-schedule-draft":
            return <ScheduleDraftCard key={key} data={part.data} />;
          default: {
            if (typeof part.type === "string" && part.type.startsWith("tool-")) {
              const state = "state" in part ? String(part.state) : "";
              if (state === "input-streaming" || state === "input-available") {
                const label =
                  part.type === "tool-generate_carousel_slides"
                    ? "Generating carousel slides…"
                    : part.type === "tool-generate_social_image"
                      ? "Generating visual asset…"
                      : "Working…";
                return (
                  <div key={key} className="flex items-center gap-2 rounded-full border border-border bg-surface px-3 py-1.5 text-xs text-muted">
                    <LoaderCircle className="size-3.5 animate-spin text-accent motion-reduce:animate-none" aria-hidden />
                    <span>{label}</span>
                  </div>
                );
              }
            }
            return null;
          }
        }
      })}
    </div>
  );
}
