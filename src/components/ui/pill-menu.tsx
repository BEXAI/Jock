"use client";
// Composer pill: a button that opens a popover of option groups.
// Keyboard: Enter/Space/ArrowDown opens, arrows move between options, Escape closes and
// returns focus to the pill. Clicking outside closes it.
import { Check, ChevronDown } from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";

export function PillMenu({
  icon,
  label,
  value,
  tone = "default",
  placement = "top",
  width = "w-80",
  children,
}: {
  icon: ReactNode;
  label: string;
  value: string;
  tone?: "default" | "error" | "warning";
  placement?: "top" | "bottom";
  width?: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const panelId = useId();

  useEffect(() => {
    if (!open) return;
    const onPointer = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointer);
    const first = panelRef.current?.querySelector<HTMLElement>('[aria-checked="true"], [role="menuitemradio"], button, input');
    first?.focus();
    return () => document.removeEventListener("pointerdown", onPointer);
  }, [open]);

  const onPanelKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      setOpen(false);
      buttonRef.current?.focus();
      return;
    }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const items = Array.from(panelRef.current?.querySelectorAll<HTMLElement>('[role="menuitemradio"], [role="menuitemcheckbox"], [data-menu-item]') ?? []);
    const i = items.indexOf(document.activeElement as HTMLElement);
    const next = e.key === "ArrowDown" ? Math.min(items.length - 1, i + 1) : Math.max(0, i - 1);
    items[next]?.focus();
    e.preventDefault();
  };

  return (
    <div ref={rootRef} className="relative">
      <button
        ref={buttonRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        aria-label={`${label}: ${value}`}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" && !open) {
            e.preventDefault();
            setOpen(true);
          }
        }}
        className={cn(
          "flex h-8 items-center gap-1.5 rounded-full border px-3 text-xs font-medium whitespace-nowrap transition-colors",
          "focus-visible:outline-2 focus-visible:outline-accent",
          tone === "error"
            ? "border-danger/60 bg-danger/10 text-danger"
            : tone === "warning"
              ? "border-warning/60 bg-warning/10 text-warning"
              : "border-border bg-surface text-muted hover:bg-surface-2 hover:text-foreground",
          open && tone === "default" && "bg-surface-2 text-foreground",
        )}
      >
        <span className="[&>svg]:size-3.5" aria-hidden>{icon}</span>
        <span className="max-w-36 truncate">{value}</span>
        <ChevronDown className={cn("size-3 transition-transform", open && "rotate-180")} aria-hidden />
      </button>
      {open && (
        <div
          ref={panelRef}
          id={panelId}
          role="menu"
          aria-label={label}
          onKeyDown={onPanelKeyDown}
          className={cn(
            "absolute left-0 z-40 max-h-[min(28rem,60vh)] overflow-y-auto rounded-2xl border border-border bg-elevated p-1.5 shadow-2xl shadow-black/30",
            width,
            placement === "top" ? "bottom-full mb-2" : "top-full mt-2",
          )}
        >
          <p className="px-2.5 pt-1.5 pb-1 text-[11px] font-semibold tracking-wide text-subtle uppercase">{label}</p>
          {children}
        </div>
      )}
    </div>
  );
}

export function MenuGroup({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={title} className="py-1 [&+&]:border-t [&+&]:border-border">
      {title && <p className="px-2.5 pt-1 pb-1 text-[11px] font-medium text-subtle">{title}</p>}
      {children}
    </div>
  );
}

export function MenuOption({
  selected,
  label,
  hint,
  badge,
  disabled,
  onSelect,
}: {
  selected: boolean;
  label: string;
  hint?: string;
  badge?: string;
  disabled?: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      role="menuitemradio"
      aria-checked={selected}
      aria-disabled={disabled || undefined}
      onClick={() => !disabled && onSelect()}
      className={cn(
        "flex w-full items-start gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm outline-none",
        "hover:bg-surface-2 focus-visible:bg-surface-2",
        disabled && "cursor-not-allowed opacity-50",
      )}
    >
      <Check className={cn("mt-0.5 size-3.5 shrink-0", selected ? "text-accent" : "invisible")} aria-hidden />
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-2">
          <span className="text-foreground">{label}</span>
          {badge && <span className="rounded-full bg-surface-2 px-1.5 py-px text-[10px] text-muted">{badge}</span>}
        </span>
        {hint && <span className="block text-xs text-subtle">{hint}</span>}
      </span>
    </button>
  );
}

export function MenuToggle({ checked, label, hint, onChange }: { checked: boolean; label: string; hint?: string; onChange: (v: boolean) => void }) {
  return (
    <button
      type="button"
      role="menuitemcheckbox"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className="flex w-full items-center gap-3 rounded-lg px-2.5 py-1.5 text-left text-sm outline-none hover:bg-surface-2 focus-visible:bg-surface-2"
    >
      <span className="min-w-0 flex-1">
        <span className="block text-foreground">{label}</span>
        {hint && <span className="block text-xs text-subtle">{hint}</span>}
      </span>
      <span aria-hidden className={cn("relative h-4.5 w-8 shrink-0 rounded-full transition-colors", checked ? "bg-accent" : "bg-surface-2 ring-1 ring-border")}>
        <span className={cn("absolute top-0.5 size-3.5 rounded-full bg-white shadow transition-all", checked ? "left-4" : "left-0.5")} />
      </span>
    </button>
  );
}
