"use client";
// The floating composer: prompt box, six pills (spec §4), live credit estimate and
// cross-field issues with one-click fixes. Send is disabled while any blocking issue remains.
import {
  ArrowUp,
  CalendarClock,
  CircleAlert,
  Coins,
  Cpu,
  Film,
  Info,
  LayoutGrid,
  Minus,
  Paperclip,
  Plus,
  Ratio,
  Sparkles,
  Square,
  TriangleAlert,
  Wand2,
  X,
} from "lucide-react";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  ACCEPTED_MEDIA_ACCEPT,
  formatBytes,
  MAX_ATTACHMENTS,
  prepareFileAttachment,
  type PromptAttachment,
} from "@/lib/chat/attachments";
import { estimateCredits } from "@/lib/composer/estimate";
import { hasBlockingIssue, resolveComposer, validateComposer, type ComposerIssue } from "@/lib/composer/constraints";
import {
  ASPECT_LABELS,
  ASPECT_RATIOS,
  HOOK_LABELS,
  HOOK_PRESETS,
  IMAGE_RESOLUTIONS,
  MODEL_PIPELINES,
  MODEL_SPECS,
  PLATFORM_FORMATS,
  PLATFORM_SPECS,
  POLISH_LABELS,
  POLISH_MODES,
  PUBLISH_ACTIONS,
  PUBLISH_LABELS,
  VIDEO_DURATIONS,
  VIDEO_RESOLUTIONS,
} from "@/lib/composer/options";
import type { ComposerControlState } from "@/lib/composer/schema";
import { cn } from "@/lib/utils";
import { useComposerStore } from "@/stores/composer-store";
import { MenuGroup, MenuOption, MenuToggle, PillMenu } from "@/components/ui/pill-menu";

const PILL_FIELDS: Record<string, (keyof ComposerControlState)[]> = {
  platform: ["platform", "slideCount"],
  model: ["model"],
  ratio: ["aspect", "imageResolution", "videoResolution", "durationSec"],
  brand: ["brandKitId", "hook", "safeZoneGuides", "aiDisclosure"],
  polish: ["polish"],
  publish: ["publish"],
};

function pillTone(issues: ComposerIssue[], pill: string): "default" | "error" | "warning" {
  const mine = issues.filter((i) => PILL_FIELDS[pill].includes(i.field));
  if (mine.some((i) => i.severity === "error")) return "error";
  if (mine.some((i) => i.severity === "warning")) return "warning";
  return "default";
}

const durationLabel = (d: number) => (d === -1 ? "Auto length" : `${d} s`);

export function Composer({
  busy,
  onSubmit,
  onStop,
  placement,
}: {
  busy: boolean;
  onSubmit: (text: string, attachments: PromptAttachment[]) => void;
  onStop: () => void;
  placement: "top" | "bottom";
}) {
  const composer = useComposerStore((s) => s.composer);
  const draft = useComposerStore((s) => s.draft);
  const setDraft = useComposerStore((s) => s.setDraft);
  const attachments = useComposerStore((s) => s.attachments);
  const addAttachments = useComposerStore((s) => s.addAttachments);
  const removeAttachment = useComposerStore((s) => s.removeAttachment);
  const patch = useComposerStore((s) => s.patchComposer);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [attachError, setAttachError] = useState<string | null>(null);
  const [readingFiles, setReadingFiles] = useState(false);

  const issues = useMemo(() => validateComposer(composer), [composer]);
  const resolved = useMemo(() => resolveComposer(composer), [composer]);
  const estimate = useMemo(() => estimateCredits(composer), [composer]);
  const polishCosts = useMemo(
    () => Object.fromEntries(POLISH_MODES.map((p) => [p, estimateCredits({ ...composer, polish: p }).expected])),
    [composer],
  );
  const blocked = hasBlockingIssue(issues);
  const spec = PLATFORM_SPECS[composer.platform];
  const showImage = resolved.kind !== "video";
  const showVideo = resolved.kind === "video" || resolved.kind === "pack";
  const canSend = (draft.trim().length > 0 || attachments.length > 0) && !blocked && !busy && !readingFiles;

  // Grow with content up to ~12 lines without layout jump.
  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 288)}px`;
  }, [draft]);

  const handleFiles = async (fileList: FileList | File[]) => {
    const files = Array.from(fileList);
    if (files.length === 0) return;

    const remainingSlots = MAX_ATTACHMENTS - attachments.length;
    if (remainingSlots <= 0) {
      setAttachError(`You can attach up to ${MAX_ATTACHMENTS} assets per prompt.`);
      return;
    }

    setAttachError(null);
    setReadingFiles(true);
    try {
      const toProcess = files.slice(0, remainingSlots);
      const results = await Promise.all(toProcess.map((f) => prepareFileAttachment(f)));
      const accepted = results.map((r) => r.attachment).filter((a): a is PromptAttachment => Boolean(a));
      const errors = results.map((r) => r.error).filter((e): e is string => Boolean(e));
      if (files.length > remainingSlots) {
        errors.push(`Only the first ${remainingSlots} file(s) were added (max ${MAX_ATTACHMENTS} per prompt).`);
      }
      if (accepted.length > 0) addAttachments(accepted);
      if (errors.length > 0) setAttachError(errors[0]);
    } finally {
      setReadingFiles(false);
    }
  };

  const submit = () => {
    if (!canSend) return;
    setAttachError(null);
    const promptText = draft.trim() || "Iterate on the attached asset.";
    onSubmit(promptText, attachments);
  };

  return (
    <div className="w-full">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
        onDragOver={(e) => {
          if (Array.from(e.dataTransfer.types).includes("Files")) {
            e.preventDefault();
            setDragging(true);
          }
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
        }}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          if (e.dataTransfer.files?.length) void handleFiles(e.dataTransfer.files);
        }}
        className={cn(
          "relative rounded-3xl border bg-elevated shadow-xl shadow-black/20 transition-colors focus-within:border-subtle",
          dragging ? "border-accent ring-2 ring-accent/30" : "border-border",
        )}
      >
        <input
          ref={fileInputRef}
          type="file"
          accept={ACCEPTED_MEDIA_ACCEPT}
          multiple
          className="hidden"
          aria-label="Attach images or videos"
          onChange={(e) => {
            if (e.target.files?.length) void handleFiles(e.target.files);
            e.target.value = "";
          }}
        />

        {dragging && (
          <div className="pointer-events-none absolute inset-0 z-20 grid place-items-center rounded-3xl bg-elevated/90 backdrop-blur-xs">
            <p className="flex items-center gap-2 text-sm font-medium text-accent">
              <Paperclip className="size-4" aria-hidden />
              Drop images or videos to attach for modification
            </p>
          </div>
        )}

        {attachments.length > 0 && (
          <ul
            aria-label="Attached assets"
            className="flex flex-wrap gap-2 border-b border-border/60 px-4 pt-3.5 pb-2.5"
          >
            {attachments.map((att) => (
              <li
                key={att.id}
                className="group relative flex max-w-[220px] items-center gap-2 rounded-2xl border border-border bg-surface p-1.5 pr-7"
              >
                {att.kind === "image" ? (
                  // eslint-disable-next-line @next/next/no-img-element -- local upload or generated preview
                  <img
                    src={att.url}
                    alt={att.name}
                    className="size-10 shrink-0 rounded-xl border border-border/60 object-cover"
                  />
                ) : (
                  <span className="grid size-10 shrink-0 place-items-center rounded-xl border border-border/60 bg-background text-accent">
                    <Film className="size-4.5" aria-hidden />
                  </span>
                )}
                <div className="min-w-0">
                  <p className="truncate text-xs font-medium text-foreground">{att.name}</p>
                  <p className="truncate text-[10px] text-subtle">
                    {att.source === "generated" ? "Iterating" : att.kind === "video" ? "Video" : "Image"}
                    {att.sizeBytes ? ` · ${formatBytes(att.sizeBytes)}` : ""}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => removeAttachment(att.id)}
                  aria-label={`Remove ${att.name}`}
                  className="absolute top-1.5 right-1.5 grid size-5 place-items-center rounded-full text-subtle hover:bg-surface-2 hover:text-foreground"
                >
                  <X className="size-3" />
                </button>
              </li>
            ))}
          </ul>
        )}

        <label htmlFor="jockai-prompt" className="sr-only">Describe the post you want to make</label>
        <textarea
          id="jockai-prompt"
          ref={textareaRef}
          rows={1}
          value={draft}
          maxLength={20_000}
          onChange={(e) => setDraft(e.target.value)}
          onPaste={(e) => {
            const pastedFiles = Array.from(e.clipboardData?.files ?? []);
            if (pastedFiles.length > 0) {
              e.preventDefault();
              void handleFiles(pastedFiles);
            }
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              submit();
            }
          }}
          placeholder={
            attachments.length > 0
              ? "Describe how you want to modify or iterate on the attached asset(s)…"
              : "Describe a post, carousel or Reel… or attach an image/video"
          }
          className="block max-h-72 min-h-14 w-full resize-none bg-transparent px-5 pt-4 pb-2 text-[15px] leading-6 text-foreground placeholder:text-subtle focus:outline-none"
        />

        <div className="flex flex-wrap items-center gap-1.5 px-3 pb-3">
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            disabled={busy || readingFiles || attachments.length >= MAX_ATTACHMENTS}
            title="Attach images or videos to iterate on"
            aria-label="Attach images or videos"
            className={cn(
              "inline-flex h-8 items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium transition-colors disabled:opacity-40",
              attachments.length > 0
                ? "border-accent/50 bg-accent/10 text-accent hover:bg-accent/15"
                : "border-border bg-surface text-muted hover:bg-surface-2 hover:text-foreground",
            )}
          >
            <Paperclip className="size-3.5" aria-hidden />
            <span>{readingFiles ? "Reading…" : attachments.length > 0 ? `Attach (${attachments.length})` : "Attach"}</span>
          </button>
          <PillMenu icon={<LayoutGrid />} label="Platform & Format" value={spec.short} tone={pillTone(issues, "platform")} placement={placement}>
            <MenuGroup>
              {PLATFORM_FORMATS.map((p) => (
                <MenuOption key={p} selected={composer.platform === p} label={PLATFORM_SPECS[p].label} onSelect={() => patch({ platform: p })} />
              ))}
            </MenuGroup>
            {resolved.kind === "carousel" && (
              <MenuGroup title={`Slides (${spec.minSlides}–${spec.maxSlides})`}>
                <div className="flex items-center gap-2 px-2.5 py-1.5">
                  <button
                    type="button"
                    data-menu-item
                    aria-label="Fewer slides"
                    onClick={() => patch({ slideCount: Math.max(1, composer.slideCount - 1) })}
                    className="grid size-7 place-items-center rounded-lg border border-border hover:bg-surface-2"
                  >
                    <Minus className="size-3.5" />
                  </button>
                  <output className="w-8 text-center text-sm tabular-nums" aria-live="polite">{composer.slideCount}</output>
                  <button
                    type="button"
                    data-menu-item
                    aria-label="More slides"
                    onClick={() => patch({ slideCount: Math.min(35, composer.slideCount + 1) })}
                    className="grid size-7 place-items-center rounded-lg border border-border hover:bg-surface-2"
                  >
                    <Plus className="size-3.5" />
                  </button>
                  <span className="text-xs text-subtle">6–10 slides tend to perform best</span>
                </div>
              </MenuGroup>
            )}
          </PillMenu>

          <PillMenu icon={<Cpu />} label="Model & Pipeline" value={MODEL_SPECS[composer.model].short} tone={pillTone(issues, "model")} placement={placement}>
            <MenuGroup>
              {MODEL_PIPELINES.map((m) => (
                <MenuOption key={m} selected={composer.model === m} label={MODEL_SPECS[m].label} hint={MODEL_SPECS[m].hint} onSelect={() => patch({ model: m })} />
              ))}
            </MenuGroup>
          </PillMenu>

          <PillMenu
            icon={<Ratio />}
            label="Ratio, Duration & Quality"
            value={[
              composer.aspect === "auto" ? resolved.aspect : composer.aspect,
              showVideo ? composer.videoResolution : composer.imageResolution,
              showVideo ? durationLabel(composer.durationSec) : null,
            ]
              .filter(Boolean)
              .join(" · ")}
            tone={pillTone(issues, "ratio")}
            placement={placement}
          >
            <MenuGroup title="Aspect ratio">
              {ASPECT_RATIOS.map((a) => {
                const allowed = a === "auto" || spec.allowedAspects.includes(a);
                return (
                  <MenuOption
                    key={a}
                    selected={composer.aspect === a}
                    label={a === "auto" ? `Auto (Platform: ${spec.defaultAspect})` : ASPECT_LABELS[a]}
                    badge={!allowed ? "Not supported" : a === "3:4" && spec.instagramApi ? "No API" : undefined}
                    disabled={!allowed}
                    onSelect={() => patch({ aspect: a })}
                  />
                );
              })}
            </MenuGroup>
            {showImage && (
              <MenuGroup title="Image resolution">
                {IMAGE_RESOLUTIONS.map((r) => (
                  <MenuOption key={r} selected={composer.imageResolution === r} label={r} badge={r === "2K" ? "Default" : undefined} onSelect={() => patch({ imageResolution: r })} />
                ))}
              </MenuGroup>
            )}
            {showVideo && (
              <>
                <MenuGroup title="Video resolution">
                  {VIDEO_RESOLUTIONS.map((r) => (
                    <MenuOption key={r} selected={composer.videoResolution === r} label={r} badge={r === "1080p" ? "Default" : undefined} onSelect={() => patch({ videoResolution: r })} />
                  ))}
                </MenuGroup>
                <MenuGroup title="Length">
                  {VIDEO_DURATIONS.map((d) => (
                    <MenuOption key={d} selected={composer.durationSec === d} label={durationLabel(d)} onSelect={() => patch({ durationSec: d })} />
                  ))}
                </MenuGroup>
              </>
            )}
          </PillMenu>

          <PillMenu
            icon={<Sparkles />}
            label="Social Growth & Brand Kit"
            value={composer.hook === "none" ? "Brand & Hook" : HOOK_LABELS[composer.hook]}
            tone={pillTone(issues, "brand")}
            placement={placement}
          >
            <MenuGroup title="Brand kit">
              <MenuOption selected={composer.brandKitId === null} label="No brand kit" onSelect={() => patch({ brandKitId: null })} />
              <p className="px-2.5 py-1 text-xs text-subtle">Brand kits you create will appear here.</p>
            </MenuGroup>
            <MenuGroup title="Hook preset">
              {HOOK_PRESETS.map((h) => (
                <MenuOption key={h} selected={composer.hook === h} label={HOOK_LABELS[h]} onSelect={() => patch({ hook: h })} />
              ))}
            </MenuGroup>
            <MenuGroup>
              <MenuToggle checked={composer.safeZoneGuides} label="Safe-zone guides" hint="Keep text clear of platform UI" onChange={(v) => patch({ safeZoneGuides: v })} />
              <MenuToggle checked={composer.aiDisclosure} label="AI disclosure" hint="Label synthetic media (is_ai_generated / is_aigc)" onChange={(v) => patch({ aiDisclosure: v })} />
            </MenuGroup>
          </PillMenu>

          <PillMenu icon={<Wand2 />} label="Backend Wrapper Polish Mode" value={POLISH_LABELS[composer.polish].label} tone={pillTone(issues, "polish")} placement={placement}>
            <MenuGroup>
              {POLISH_MODES.map((p) => (
                <MenuOption
                  key={p}
                  selected={composer.polish === p}
                  label={POLISH_LABELS[p].label}
                  hint={POLISH_LABELS[p].hint}
                  badge={`~${polishCosts[p]} cr`}
                  onSelect={() => patch({ polish: p })}
                />
              ))}
            </MenuGroup>
          </PillMenu>

          <PillMenu icon={<CalendarClock />} label="Publish & Schedule" value={PUBLISH_LABELS[composer.publish].label} tone={pillTone(issues, "publish")} placement={placement}>
            <MenuGroup>
              {PUBLISH_ACTIONS.map((a) => (
                <MenuOption key={a} selected={composer.publish === a} label={PUBLISH_LABELS[a].label} hint={PUBLISH_LABELS[a].hint} onSelect={() => patch({ publish: a })} />
              ))}
            </MenuGroup>
          </PillMenu>

          <div className="ml-auto flex items-center gap-2">
            <span
              className="flex h-8 items-center gap-1.5 rounded-full px-2.5 text-xs text-muted tabular-nums"
              title="Estimate. When the job starts, the server reserves the worst case and refunds whatever isn't used."
              aria-live="polite"
            >
              <Coins className="size-3.5" aria-hidden />
              <span>
                {estimate.approximate ? "≈" : "~"}
                {estimate.expected} cr
                <span className="text-subtle"> · up to {estimate.worstCase}</span>
                {estimate.batchDiscount && <span className="text-success"> · −50% batch</span>}
              </span>
            </span>
            {busy ? (
              <button
                type="button"
                onClick={onStop}
                aria-label="Stop generating"
                className="grid size-9 place-items-center rounded-full bg-foreground text-background hover:opacity-90"
              >
                <Square className="size-3.5 fill-current" />
              </button>
            ) : (
              <button
                type="submit"
                disabled={!canSend}
                aria-label={blocked ? "Fix the highlighted settings to send" : "Send"}
                className="grid size-9 place-items-center rounded-full bg-accent text-accent-foreground transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-30"
              >
                <ArrowUp className="size-4.5" />
              </button>
            )}
          </div>
        </div>
      </form>

      {attachError && (
        <div role="alert" className="mt-2 flex items-center justify-between gap-2 rounded-xl border border-danger/40 bg-danger/8 px-3 py-2 text-xs text-foreground">
          <span className="flex items-center gap-2">
            <CircleAlert className="size-3.5 shrink-0 text-danger" aria-hidden />
            {attachError}
          </span>
          <button type="button" onClick={() => setAttachError(null)} aria-label="Dismiss attachment error" className="text-subtle hover:text-foreground">
            <X className="size-3.5" />
          </button>
        </div>
      )}
      {issues.length > 0 && <IssueList issues={issues} onFix={patch} />}
    </div>
  );
}

function IssueList({ issues, onFix }: { issues: ComposerIssue[]; onFix: (p: Partial<ComposerControlState>) => void }) {
  return (
    <ul className="mt-2 space-y-1.5" aria-label="Settings to review">
      {issues.map((issue) => {
        const Icon = issue.severity === "error" ? CircleAlert : issue.severity === "warning" ? TriangleAlert : Info;
        return (
          <li
            key={issue.id}
            role={issue.severity === "error" ? "alert" : undefined}
            className={cn(
              "flex flex-wrap items-start gap-x-3 gap-y-1.5 rounded-xl border px-3 py-2 text-xs",
              issue.severity === "error" && "border-danger/40 bg-danger/8 text-foreground",
              issue.severity === "warning" && "border-warning/40 bg-warning/8 text-foreground",
              issue.severity === "info" && "border-border bg-surface text-muted",
            )}
          >
            <Icon
              className={cn(
                "mt-px size-3.5 shrink-0",
                issue.severity === "error" ? "text-danger" : issue.severity === "warning" ? "text-warning" : "text-info",
              )}
              aria-hidden
            />
            <span className="min-w-0 flex-1 leading-5">{issue.message}</span>
            {issue.fixes.length > 0 && (
              <span className="flex flex-wrap gap-1.5">
                {issue.fixes.map((fix) => (
                  <button
                    key={fix.label}
                    type="button"
                    onClick={() => onFix(fix.patch)}
                    className="rounded-full border border-border bg-elevated px-2.5 py-0.5 font-medium text-foreground hover:bg-surface-2"
                  >
                    {fix.label}
                  </button>
                ))}
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}
