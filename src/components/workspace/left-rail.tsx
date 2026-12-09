"use client";
// Collapsible left rail: 260 px expanded / 64 px collapsed (spec §4).
import Link from "next/link";
import { CalendarDays, Coins, Images, KeyRound, Link2, MessageSquare, MessageSquarePlus, Palette, PanelLeftClose, PanelLeftOpen } from "lucide-react";
import type { ReactNode } from "react";
import { meterLevel } from "@/lib/composer/meter";
import { cn } from "@/lib/utils";

export interface CreditBalance {
  availableCredits: number;
  allowanceCredits: number;
}

export interface ThreadSummary {
  id: string;
  title: string;
}

const NAV: { label: string; icon: ReactNode }[] = [
  { label: "Monthly Schedule", icon: <CalendarDays /> },
  { label: "Brand Kits", icon: <Palette /> },
  { label: "Asset Library", icon: <Images /> },
  { label: "Connected Accounts", icon: <Link2 /> },
];

export function LeftRail({
  collapsed,
  onToggle,
  onNewChat,
  signedIn,
  directApiMode,
  balance,
  threads,
  activeThreadId,
  onSelectThread,
}: {
  collapsed: boolean;
  onToggle: () => void;
  onNewChat: () => void;
  signedIn: boolean;
  directApiMode: boolean;
  balance: CreditBalance | null;
  threads: ThreadSummary[];
  activeThreadId: string | null;
  onSelectThread: (id: string) => void;
}) {
  return (
    <nav
      aria-label="Workspace"
      className={cn(
        "flex h-full shrink-0 flex-col border-r border-border bg-surface transition-[width] duration-200 motion-reduce:transition-none",
        collapsed ? "w-16" : "w-[260px]",
      )}
    >
      <div className={cn("flex h-14 items-center px-3", collapsed ? "justify-center" : "justify-between")}>
        {!collapsed && <span className="pl-1.5 text-[15px] font-semibold tracking-tight">Jockai</span>}
        <button
          type="button"
          onClick={onToggle}
          aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          aria-expanded={!collapsed}
          className="grid size-9 place-items-center rounded-xl text-muted hover:bg-surface-2 hover:text-foreground"
        >
          {collapsed ? <PanelLeftOpen className="size-4.5" /> : <PanelLeftClose className="size-4.5" />}
        </button>
      </div>

      <div className="px-3">
        <RailButton collapsed={collapsed} icon={<MessageSquarePlus />} label="New chat" onClick={onNewChat} />
      </div>

      {!collapsed && (
        <div className="mt-5 min-h-0 flex-1 overflow-y-auto px-3">
          <p className="px-2.5 pb-1.5 text-[11px] font-semibold tracking-wide text-subtle uppercase">Recent</p>
          {threads.length > 0 ? (
            <ul className="space-y-0.5">
              {threads.map((t) => (
                <li key={t.id}>
                  <button
                    type="button"
                    onClick={() => onSelectThread(t.id)}
                    className={cn(
                      "flex h-9 w-full items-center gap-2 rounded-xl px-2.5 text-left text-sm hover:bg-surface-2",
                      t.id === activeThreadId ? "bg-surface-2 text-foreground" : "text-muted",
                    )}
                  >
                    <MessageSquare className="size-3.5 shrink-0 text-subtle" aria-hidden />
                    <span className="truncate">{t.title}</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="px-2.5 text-xs text-subtle">
              {directApiMode || signedIn ? "No saved threads yet." : "Sign in to keep your threads."}
            </p>
          )}
        </div>
      )}
      {collapsed && <div className="flex-1" />}

      <div className="space-y-0.5 px-3 pb-2">
        {NAV.map((item) =>
          item.label === "Monthly Schedule" ? (
            <Link
              key={item.label}
              href="/calendar"
              title={collapsed ? item.label : undefined}
              aria-label={collapsed ? item.label : undefined}
              className={cn(
                "flex h-9 w-full items-center gap-2.5 rounded-xl px-2.5 text-sm text-muted hover:bg-surface-2 hover:text-foreground [&>svg]:size-4.5 [&>svg]:shrink-0",
                collapsed && "justify-center px-0",
              )}
            >
              {item.icon}
              {!collapsed && <span className="flex-1 truncate text-left">{item.label}</span>}
            </Link>
          ) : (
            <RailButton key={item.label} collapsed={collapsed} icon={item.icon} label={item.label} soon />
          ),
        )}
      </div>

      <CreditMeter collapsed={collapsed} signedIn={signedIn} directApiMode={directApiMode} balance={balance} />
    </nav>
  );
}

function RailButton({
  collapsed,
  icon,
  label,
  onClick,
  soon,
}: {
  collapsed: boolean;
  icon: ReactNode;
  label: string;
  onClick?: () => void;
  soon?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={soon}
      title={soon ? `${label} (coming soon)` : collapsed ? label : undefined}
      aria-label={collapsed ? label : undefined}
      className={cn(
        "flex h-9 w-full items-center gap-2.5 rounded-xl px-2.5 text-sm text-muted [&>svg]:size-4.5 [&>svg]:shrink-0",
        "enabled:hover:bg-surface-2 enabled:hover:text-foreground disabled:cursor-default",
        collapsed && "justify-center px-0",
      )}
    >
      {icon}
      {!collapsed && <span className="flex-1 truncate text-left">{label}</span>}
      {!collapsed && soon && <span className="rounded-full bg-surface-2 px-1.5 py-px text-[10px] text-subtle">Soon</span>}
    </button>
  );
}

function CreditMeter({
  collapsed,
  signedIn,
  directApiMode,
  balance,
}: {
  collapsed: boolean;
  signedIn: boolean;
  directApiMode: boolean;
  balance: CreditBalance | null;
}) {
  if (directApiMode && !signedIn) {
    const label = "Direct API mode · Ready";
    if (collapsed) {
      return (
        <div className="grid place-items-center border-t border-border py-3" title={label}>
          <KeyRound className="size-4.5 text-success" aria-label={label} />
        </div>
      );
    }
    return (
      <div className="border-t border-border p-4" aria-label="Workspace mode">
        <div className="flex items-center gap-2 text-xs text-muted">
          <span className="size-2 rounded-full bg-success" aria-hidden />
          <span>Direct API mode</span>
        </div>
        <p className="mt-1 text-[11px] text-subtle">Using server API keys · No sign-in required</p>
      </div>
    );
  }

  const level = balance ? meterLevel(balance.availableCredits, balance.allowanceCredits) : "ok";
  const pct = balance && balance.allowanceCredits > 0 ? Math.max(0, Math.min(1, balance.availableCredits / balance.allowanceCredits)) : 0;
  const bar = level === "empty" || level === "low" ? "bg-danger" : level === "half" ? "bg-warning" : "bg-accent";
  const text = !signedIn ? "Sign in to see credits" : balance ? `${balance.availableCredits.toLocaleString()} credits` : "Balance unavailable";

  if (collapsed) {
    return (
      <div className="grid place-items-center border-t border-border py-3" title={text}>
        <Coins className={cn("size-4.5", level === "ok" ? "text-muted" : level === "half" ? "text-warning" : "text-danger")} aria-label={text} />
      </div>
    );
  }
  return (
    <div className="border-t border-border p-4" aria-label="Credit balance">
      <div className="flex items-center justify-between text-xs">
        <span className="flex items-center gap-1.5 text-muted">
          <Coins className="size-3.5" aria-hidden />
          {text}
        </span>
        {signedIn && balance && (
          <button type="button" disabled title="Top-ups arrive with billing" className="text-accent disabled:opacity-50">
            Top up
          </button>
        )}
      </div>
      {signedIn && balance && (
        <>
          <div
            className="mt-2 h-1.5 overflow-hidden rounded-full bg-surface-2"
            role="meter"
            aria-valuemin={0}
            aria-valuemax={balance.allowanceCredits}
            aria-valuenow={balance.availableCredits}
          >
            <div className={cn("h-full rounded-full", bar)} style={{ width: `${pct * 100}%` }} />
          </div>
          {level !== "ok" && (
            <p role="status" className={cn("mt-1.5 text-[11px]", level === "half" ? "text-warning" : "text-danger")}>
              {level === "empty" ? "Out of credits." : level === "low" ? "80% of this month's credits used." : "Half of this month's credits used."}
            </p>
          )}
        </>
      )}
    </div>
  );
}
