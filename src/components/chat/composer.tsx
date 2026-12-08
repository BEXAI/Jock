"use client";
// The floating composer: prompt box, six pills (spec §4), live credit estimate and
// cross-field issues with one-click fixes. Send is disabled while any blocking issue remains.
import {
  ArrowUp,
  CalendarClock,
  Coins,
  Cpu,
  Info,
  LayoutGrid,
  Minus,
  Plus,
  Ratio,
  Sparkles,
  Square,
  TriangleAlert,
  Wand2,
  CircleAlert,
} from "lucide-react";
import { useLayoutEffect, useMemo, useRef } from "react";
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
  onSubmit: (text: string) => void;
  onStop: () => void;
  placement: "top" | "bottom";
}) {
  const composer = useComposerStore((s) => s.composer);
  const draft = useComposerStore((s) => s.draft);
  const setDraft = useComposerStore((s) => s.setDraft);
  const patch = useComposerStore((s) => s.patchComposer);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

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
  const canSend = draft.trim().length > 0 && !blocked && !busy;

  // Grow with content up to ~12 lines without layout jump.
  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 288)}px`;
  }, [draft]);

  const submit = () => {
    if (!canSend) return;
    onSubmit(draft.trim());
  };

  return (
    <div className="w-full">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
        className="rounded-3xl border border-border bg-elevated shadow-xl shadow-black/20 focus-within:border-subtle"
      >
        <label htmlFor="jockai-prompt" className="sr-only">Describe the post you want to make</label>
        <textarea
          id="jockai-prompt"
          ref={textareaRef}
          rows={1}
          value={draft}
          maxLength={20_000}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              submit();
            }
          }}
          placeholder="Describe a post, carousel or Reel…"
          className="block max-h-72 min-h-14 w-full resize-none bg-transparent px-5 pt-4 pb-2 text-[15px] leading-6 text-foreground placeholder:text-subtle focus:outline-none"
        />

        <div className="flex flex-wrap items-center gap-1.5 px-3 pb-3">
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
