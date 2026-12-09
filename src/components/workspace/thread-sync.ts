"use client";
// Keeps the browser's thread list (localStorage) in step with Postgres (/api/threads) while the
// user is signed in, so a refresh or another device restores full threads (spec Phase 2).
// Signed out, or on a server without a database (503), it does nothing and threads stay local.
import { useEffect, useRef } from "react";
import type { JockaiUIMessage } from "@/types/chat";

export interface SyncThread {
  id: string;
  title: string;
  updatedAt: number;
  messages: JockaiUIMessage[];
}

const ID_RE = /^[A-Za-z0-9_-]{6,64}$/;
const PUSH_DEBOUNCE_MS = 1_200;

/** Newest copy of each thread wins; result is sorted newest first and capped. */
export function mergeThreads(local: readonly SyncThread[], remote: readonly SyncThread[], cap = 12): SyncThread[] {
  const byId = new Map<string, SyncThread>();
  for (const t of [...local, ...remote]) {
    const prev = byId.get(t.id);
    if (!prev || t.updatedAt > prev.updatedAt) byId.set(t.id, t);
  }
  return [...byId.values()].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, cap);
}

async function pullRemote(signal: AbortSignal): Promise<SyncThread[] | null> {
  const res = await fetch("/api/threads?limit=12", { signal, cache: "no-store" });
  if (!res.ok) return null;
  const { threads } = (await res.json()) as { threads: Array<{ id: string; title: string; updatedAt: string }> };
  const full = await Promise.all(
    threads.map(async (t) => {
      const r = await fetch(`/api/threads/${encodeURIComponent(t.id)}`, { signal, cache: "no-store" });
      if (!r.ok) return null;
      const { thread } = (await r.json()) as { thread: { id: string; title: string; updatedAt: string; messages: JockaiUIMessage[] } };
      return { id: thread.id, title: thread.title, updatedAt: Date.parse(thread.updatedAt), messages: thread.messages };
    }),
  );
  return full.filter((t): t is SyncThread => t !== null);
}

export function useServerThreadSync(
  signedIn: boolean,
  threads: readonly SyncThread[],
  replaceAll: (threads: SyncThread[]) => void,
) {
  const synced = useRef(new Map<string, number>());
  const pulled = useRef(false);
  const disabled = useRef(false);

  // Pull once per sign-in and merge into the local list.
  useEffect(() => {
    if (!signedIn) {
      pulled.current = false;
      return;
    }
    if (pulled.current) return;
    const ctl = new AbortController();
    pullRemote(ctl.signal)
      .then((remote) => {
        pulled.current = true;
        if (!remote) {
          disabled.current = true; // 401/403/503: server-side threads unavailable
          return;
        }
        disabled.current = false;
        for (const t of remote) synced.current.set(t.id, t.updatedAt);
        replaceAll(mergeThreads(threads, remote));
      })
      .catch(() => {});
    return () => ctl.abort();
    // Pull on sign-in only; later local changes are pushed below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signedIn]);

  // Push threads that changed locally since their last sync.
  useEffect(() => {
    if (!signedIn || !pulled.current || disabled.current) return;
    const dirty = threads.filter((t) => ID_RE.test(t.id) && (synced.current.get(t.id) ?? 0) < t.updatedAt && t.messages.length > 0);
    if (dirty.length === 0) return;
    const timer = setTimeout(() => {
      for (const t of dirty) {
        void fetch("/api/threads", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ id: t.id, title: t.title.slice(0, 200) || "New chat", messages: t.messages.slice(-400) }),
        })
          .then((r) => {
            if (r.ok) synced.current.set(t.id, t.updatedAt);
            else if (r.status === 401 || r.status === 503) disabled.current = true;
          })
          .catch(() => {});
      }
    }, PUSH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [signedIn, threads]);
}
