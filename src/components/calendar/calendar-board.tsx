"use client";
// Monthly Schedule (spec §8): Month, Week, Queue and Instagram grid-preview views over
// scheduled_posts. Drag a post onto another day to move it; the server enforces optimistic
// locking (409 on a stale version) and bumps the version so stale publish runs skip it.
import { ArrowLeft, CalendarDays, ChevronLeft, ChevronRight, Grid3x3, List, Rows3 } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { cn } from "@/lib/utils";

interface Post {
  id: string;
  platform: string;
  postType: string;
  caption: string;
  mediaUrls: string[];
  scheduledForUtc: string;
  status: string;
  version: number;
  publishedPermalink: string | null;
  lastError: string | null;
}

type View = "month" | "week" | "queue" | "grid";
type LoadState = { kind: "loading" } | { kind: "ready" } | { kind: "unavailable"; message: string } | { kind: "error"; message: string };

const DAY_MS = 86_400_000;
const STATUS_TONE: Record<string, string> = {
  DRAFT: "bg-surface-2 text-muted",
  SCHEDULED: "bg-accent/15 text-accent",
  CLAIMED: "bg-info/15 text-info",
  PUBLISHING: "bg-info/15 text-info",
  PUBLISHED: "bg-success/15 text-success",
  FAILED: "bg-danger/15 text-danger",
  NEEDS_REAUTH: "bg-danger/15 text-danger",
};

const dayKey = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
const startOfWeek = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate() - d.getDay());

/** Moves a post to another day at the same local time of day. */
export function moveToDay(iso: string, target: Date): string {
  const src = new Date(iso);
  const out = new Date(target.getFullYear(), target.getMonth(), target.getDate(), src.getHours(), src.getMinutes(), src.getSeconds());
  return out.toISOString();
}

export function CalendarBoard() {
  const [view, setView] = useState<View>("month");
  const [cursor, setCursor] = useState(() => new Date());
  const [posts, setPosts] = useState<Post[]>([]);
  const [state, setState] = useState<LoadState>({ kind: "loading" });
  const [notice, setNotice] = useState<string | null>(null);

  const range = useMemo(() => {
    if (view === "week") {
      const from = startOfWeek(cursor);
      return { from, to: new Date(from.getTime() + 7 * DAY_MS) };
    }
    const from = startOfWeek(new Date(cursor.getFullYear(), cursor.getMonth(), 1));
    return { from, to: new Date(from.getTime() + 42 * DAY_MS) };
  }, [cursor, view]);

  const load = useCallback(async () => {
    setState({ kind: "loading" });
    try {
      const res = await fetch(`/api/schedule?from=${encodeURIComponent(range.from.toISOString())}&to=${encodeURIComponent(range.to.toISOString())}`, { cache: "no-store" });
      if (res.status === 401 || res.status === 403 || res.status === 503) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        setState({ kind: "unavailable", message: body.error ?? "Sign in to see your schedule." });
        setPosts([]);
        return;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setPosts(((await res.json()) as { posts: Post[] }).posts);
      setState({ kind: "ready" });
    } catch (err) {
      setState({ kind: "error", message: (err as Error).message });
    }
  }, [range]);

  useEffect(() => {
    // Fetching on range change is the effect's whole job.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const move = async (post: Post, day: Date) => {
    const scheduledForUtc = moveToDay(post.scheduledForUtc, day);
    if (scheduledForUtc === post.scheduledForUtc) return;
    setPosts((ps) => ps.map((p) => (p.id === post.id ? { ...p, scheduledForUtc } : p)));
    const res = await fetch(`/api/schedule/${encodeURIComponent(post.id)}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ expectedVersion: post.version, scheduledForUtc }),
    });
    if (res.ok) {
      const { post: saved } = (await res.json()) as { post: Post };
      setPosts((ps) => ps.map((p) => (p.id === saved.id ? saved : p)));
      setNotice(null);
    } else {
      setNotice(res.status === 409 ? "That post changed somewhere else; reloaded the latest version." : "Couldn't move that post.");
      void load();
    }
  };

  const byDay = useMemo(() => {
    const m = new Map<string, Post[]>();
    for (const p of posts) {
      const k = dayKey(new Date(p.scheduledForUtc));
      m.set(k, [...(m.get(k) ?? []), p]);
    }
    return m;
  }, [posts]);

  const days = Array.from({ length: Math.round((range.to.getTime() - range.from.getTime()) / DAY_MS) }, (_, i) => new Date(range.from.getTime() + i * DAY_MS));
  const shift = (dir: -1 | 1) =>
    setCursor((c) => (view === "week" ? new Date(c.getTime() + dir * 7 * DAY_MS) : new Date(c.getFullYear(), c.getMonth() + dir, 1)));
  const title = view === "week" ? `Week of ${range.from.toLocaleDateString(undefined, { month: "short", day: "numeric" })}` : cursor.toLocaleDateString(undefined, { month: "long", year: "numeric" });
  const igPosts = posts.filter((p) => p.platform === "INSTAGRAM" && p.mediaUrls[0]).sort((a, b) => b.scheduledForUtc.localeCompare(a.scheduledForUtc)).slice(0, 18);

  return (
    <main className="flex h-full flex-col bg-background text-foreground">
      <header className="flex flex-wrap items-center gap-3 border-b border-border px-5 py-3">
        <Link href="/" className="flex items-center gap-1.5 rounded-lg px-2 py-1 text-sm text-muted hover:bg-surface-2 hover:text-foreground">
          <ArrowLeft className="size-4" aria-hidden /> Chat
        </Link>
        <h1 className="text-base font-semibold">Monthly Schedule</h1>
        <div className="ml-auto flex items-center gap-1">
          <button type="button" onClick={() => shift(-1)} aria-label="Previous" className="grid size-8 place-items-center rounded-lg text-muted hover:bg-surface-2">
            <ChevronLeft className="size-4" />
          </button>
          <span className="min-w-36 text-center text-sm font-medium">{title}</span>
          <button type="button" onClick={() => shift(1)} aria-label="Next" className="grid size-8 place-items-center rounded-lg text-muted hover:bg-surface-2">
            <ChevronRight className="size-4" />
          </button>
        </div>
        <div role="tablist" aria-label="Calendar view" className="flex rounded-xl border border-border p-0.5">
          {(
            [
              ["month", "Month", CalendarDays],
              ["week", "Week", Rows3],
              ["queue", "Queue", List],
              ["grid", "IG grid", Grid3x3],
            ] as const
          ).map(([v, label, Icon]) => (
            <button
              key={v}
              role="tab"
              aria-selected={view === v}
              type="button"
              onClick={() => setView(v)}
              className={cn("flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs", view === v ? "bg-surface-2 text-foreground" : "text-muted hover:text-foreground")}
            >
              <Icon className="size-3.5" aria-hidden /> {label}
            </button>
          ))}
        </div>
      </header>

      {notice && <p className="border-b border-border bg-surface px-5 py-2 text-xs text-muted">{notice}</p>}

      <div className="min-h-0 flex-1 overflow-auto p-5">
        {state.kind === "unavailable" ? (
          <div className="mx-auto mt-16 max-w-md rounded-2xl border border-border bg-surface p-6 text-center">
            <CalendarDays className="mx-auto size-6 text-subtle" aria-hidden />
            <p className="mt-3 text-sm font-medium">Your schedule isn&apos;t available yet</p>
            <p className="mt-1 text-xs text-subtle">{state.message}</p>
          </div>
        ) : state.kind === "error" ? (
          <p className="text-sm text-danger">Couldn&apos;t load the schedule ({state.message}).</p>
        ) : view === "queue" ? (
          <ol className="mx-auto max-w-2xl space-y-2" aria-label="Publishing queue">
            {posts.length === 0 && <li className="text-sm text-subtle">Nothing scheduled in this range.</li>}
            {[...posts].sort((a, b) => a.scheduledForUtc.localeCompare(b.scheduledForUtc)).map((p) => (
              <li key={p.id} className="flex items-center gap-3 rounded-xl border border-border bg-surface p-3">
                <PostChip post={p} />
                <span className="ml-auto shrink-0 text-xs text-subtle">{new Date(p.scheduledForUtc).toLocaleString()}</span>
              </li>
            ))}
          </ol>
        ) : view === "grid" ? (
          <div className="mx-auto max-w-sm">
            <p className="mb-2 text-xs text-subtle">How your Instagram profile grid will look (newest first, 3:4 crop).</p>
            <div className="grid grid-cols-3 gap-0.5">
              {igPosts.map((p) => (
                // eslint-disable-next-line @next/next/no-img-element -- CDN media
                <img key={p.id} src={p.mediaUrls[0]} alt={p.caption.slice(0, 80)} className="aspect-[3/4] w-full object-cover" />
              ))}
              {igPosts.length === 0 && <p className="col-span-3 text-sm text-subtle">No Instagram posts in this range.</p>}
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-7 gap-px overflow-hidden rounded-xl border border-border bg-border" aria-busy={state.kind === "loading"}>
            {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((d) => (
              <div key={d} className="bg-surface px-2 py-1.5 text-[11px] font-medium text-subtle">
                {d}
              </div>
            ))}
            {days.map((day) => {
              const inMonth = view === "week" || day.getMonth() === cursor.getMonth();
              const items = byDay.get(dayKey(day)) ?? [];
              return (
                <div
                  key={day.toISOString()}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault();
                    const post = posts.find((p) => p.id === e.dataTransfer.getData("text/plain"));
                    if (post) void move(post, day);
                  }}
                  className={cn("min-h-24 bg-background p-1.5", view === "week" && "min-h-72", !inMonth && "opacity-50")}
                  aria-label={day.toDateString()}
                >
                  <div className="mb-1 text-[11px] text-subtle">{day.getDate()}</div>
                  <div className="space-y-1">
                    {items.map((p) => (
                      <div
                        key={p.id}
                        draggable={["DRAFT", "SCHEDULED", "FAILED", "NEEDS_REAUTH"].includes(p.status)}
                        onDragStart={(e) => e.dataTransfer.setData("text/plain", p.id)}
                        className="cursor-grab rounded-lg border border-border bg-surface p-1.5 active:cursor-grabbing"
                      >
                        <PostChip post={p} compact />
                      </div>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </main>
  );
}

function PostChip({ post, compact }: { post: Post; compact?: boolean }) {
  return (
    <div className="min-w-0">
      <div className="flex items-center gap-1.5">
        <span className="text-[10px] font-semibold tracking-wide text-muted">{post.platform}</span>
        <span className={cn("rounded px-1 text-[10px]", STATUS_TONE[post.status] ?? "bg-surface-2 text-muted")}>{post.status.toLowerCase().replace("_", " ")}</span>
        {!compact && <span className="text-[10px] text-subtle">{post.postType}</span>}
      </div>
      <p className={cn("truncate text-xs", compact ? "mt-0.5" : "mt-1")}>{post.caption || "(no caption)"}</p>
      {post.lastError && <p className="truncate text-[10px] text-danger">{post.lastError}</p>}
    </div>
  );
}
