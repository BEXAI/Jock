"use client";
// Three-pane chat workspace (spec §4): left rail · conversation + composer · Studio Canvas.
// Works out of the box using server API keys with no sign-in required by default
// (set NEXT_PUBLIC_REQUIRE_AUTH=true to re-enable the sign-in gate).
import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport } from "ai";
import { PanelRightOpen } from "lucide-react";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { authClient } from "@/lib/auth-client";
import type { ChatRequestExtras, ComposerControlState } from "@/lib/composer/schema";
import type { GeneratedAsset, JockaiUIMessage } from "@/types/chat";
import { useComposerStore } from "@/stores/composer-store";
import { Composer } from "@/components/chat/composer";
import { Conversation } from "@/components/chat/conversation";
import { LeftRail, type ThreadSummary } from "./left-rail";
import { SignInDialog } from "./sign-in-dialog";
import { StudioCanvas } from "./studio-canvas";
import { useServerThreadSync } from "./thread-sync";

const REQUIRE_AUTH = process.env.NEXT_PUBLIC_REQUIRE_AUTH === "true";
const THREADS_KEY = "jockai-threads-v1";

interface StoredThread {
  id: string;
  title: string;
  updatedAt: number;
  messages: JockaiUIMessage[];
}

export const STARTERS: { label: string; prompt: string; patch: Partial<ComposerControlState> }[] = [
  {
    label: "7-slide IG carousel",
    prompt: "A 7-slide Instagram carousel: 5 mistakes first-time founders make with pricing.",
    patch: { platform: "ig_carousel_api", slideCount: 7, hook: "step_by_step" },
  },
  {
    label: "15 s product Reel",
    prompt: "A 15-second Reel revealing our new matte-black water bottle, beat-synced.",
    patch: { platform: "ig_reel", durationSec: 15, hook: "product_hero" },
  },
  {
    label: "TikTok before / after",
    prompt: "A TikTok showing a messy desk turning into a clean minimal setup.",
    patch: { platform: "tiktok_video", durationSec: 10, hook: "before_after" },
  },
  {
    label: "LinkedIn thought post",
    prompt: "A LinkedIn post with one bold graphic: why small teams ship faster.",
    patch: { platform: "linkedin_post", hook: "contrarian" },
  },
];

const EMPTY_THREADS: StoredThread[] = [];
const threadListeners = new Set<() => void>();
let cachedRaw: string | null | undefined;
let cachedThreads: StoredThread[] = EMPTY_THREADS;

function subscribeThreads(listener: () => void) {
  threadListeners.add(listener);
  return () => {
    threadListeners.delete(listener);
  };
}

function getThreadsSnapshot(): StoredThread[] {
  try {
    const raw = localStorage.getItem(THREADS_KEY);
    if (raw === cachedRaw) return cachedThreads;
    cachedRaw = raw;
    if (!raw) {
      cachedThreads = EMPTY_THREADS;
      return cachedThreads;
    }
    const parsed = JSON.parse(raw);
    cachedThreads = Array.isArray(parsed) ? (parsed as StoredThread[]) : EMPTY_THREADS;
    return cachedThreads;
  } catch {
    return EMPTY_THREADS;
  }
}

function getServerThreadsSnapshot(): StoredThread[] {
  return EMPTY_THREADS;
}

function saveStoredThreads(threads: StoredThread[]) {
  const trimmed = threads.slice(0, 12);
  try {
    const serialized = JSON.stringify(trimmed);
    localStorage.setItem(THREADS_KEY, serialized);
    cachedRaw = serialized;
    cachedThreads = trimmed;
  } catch {
    // If large base64 images exceed localStorage quota, store text-only history instead.
    try {
      const compact = trimmed.map((t) => ({
        ...t,
        messages: t.messages.map((m) => ({
          ...m,
          parts: m.parts.filter((p) => p.type !== "data-generated-asset"),
        })),
      }));
      const serialized = JSON.stringify(compact);
      localStorage.setItem(THREADS_KEY, serialized);
      cachedRaw = serialized;
      cachedThreads = compact;
    } catch {
      // ignore storage failure
    }
  }
  for (const listener of threadListeners) listener();
}

function findLatestAsset(messages: JockaiUIMessage[]): GeneratedAsset | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const parts = messages[i].parts;
    for (let j = parts.length - 1; j >= 0; j--) {
      const part = parts[j];
      if (part.type === "data-generated-asset") {
        return part.data;
      }
    }
  }
  return null;
}

function threadTitleFromMessages(messages: JockaiUIMessage[]): string {
  const firstUser = messages.find((m) => m.role === "user");
  const textPart = firstUser?.parts.find((p) => p.type === "text");
  const text = textPart && textPart.type === "text" ? textPart.text.trim() : "New chat";
  return text.length > 48 ? `${text.slice(0, 48)}…` : text || "New chat";
}

function SessionObserver({ onSignedIn }: { onSignedIn: (signedIn: boolean, pending: boolean) => void }) {
  const session = authClient.useSession();
  const signedIn = Boolean(session.data?.user);
  useEffect(() => {
    onSignedIn(signedIn, session.isPending);
  }, [signedIn, session.isPending, onSignedIn]);
  return null;
}

export function Workspace() {
  const railCollapsed = useComposerStore((s) => s.railCollapsed);
  const toggleRail = useComposerStore((s) => s.toggleRail);
  const canvasOpen = useComposerStore((s) => s.canvasOpen);
  const setCanvasOpen = useComposerStore((s) => s.setCanvasOpen);
  const setDraft = useComposerStore((s) => s.setDraft);
  const patchComposer = useComposerStore((s) => s.patchComposer);
  const [signInOpen, setSignInOpen] = useState(false);
  const [signedIn, setSignedIn] = useState(false);
  const [authPending, setAuthPending] = useState(REQUIRE_AUTH);
  const [selectedAsset, setSelectedAsset] = useState<GeneratedAsset | null>(null);
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  const activeThreadIdRef = useRef<string | null>(null);
  const threads = useSyncExternalStore(subscribeThreads, getThreadsSnapshot, getServerThreadsSnapshot);
  // Signed in: mirror threads to Postgres so a refresh or another device restores them.
  useServerThreadSync(signedIn, threads, saveStoredThreads);

  const transport = useMemo(() => new DefaultChatTransport<JockaiUIMessage>({ api: "/api/chat" }), []);
  const { messages, sendMessage, status, stop, error, regenerate, setMessages, clearError } = useChat<JockaiUIMessage>({
    transport,
    throttle: 50,
    onData: (part) => {
      if (part.type === "data-generated-asset") {
        setSelectedAsset(part.data);
        setCanvasOpen(true);
      }
    },
    onFinish: ({ messages: finalMessages }) => {
      if (finalMessages.length === 0) return;
      const id = activeThreadIdRef.current ?? `thr_${Date.now().toString(36)}`;
      activeThreadIdRef.current = id;
      setActiveThreadId(id);
      const prev = getThreadsSnapshot();
      saveStoredThreads([
        { id, title: threadTitleFromMessages(finalMessages), updatedAt: Date.now(), messages: finalMessages },
        ...prev.filter((t) => t.id !== id),
      ]);
    },
  });
  const busy = status === "submitted" || status === "streaming";
  const hasConversation = messages.length > 0;

  // Hydrate persisted draft/settings once mounted.
  useEffect(() => {
    void useComposerStore.persist.rehydrate();
  }, []);

  const submit = (text: string) => {
    if (REQUIRE_AUTH && !signedIn) {
      setSignInOpen(true);
      return;
    }
    if (!activeThreadIdRef.current) {
      const id = `thr_${Date.now().toString(36)}`;
      activeThreadIdRef.current = id;
      setActiveThreadId(id);
    }
    const body: ChatRequestExtras = { composer: useComposerStore.getState().composer };
    setDraft("");
    void sendMessage({ text }, { body });
  };

  const newChat = () => {
    void stop();
    setMessages([]);
    activeThreadIdRef.current = null;
    setActiveThreadId(null);
    setSelectedAsset(null);
    clearError();
  };

  const selectThread = (id: string) => {
    const found = threads.find((t) => t.id === id);
    if (!found) return;
    void stop();
    clearError();
    activeThreadIdRef.current = found.id;
    setActiveThreadId(found.id);
    setMessages(found.messages);
    setSelectedAsset(findLatestAsset(found.messages));
  };

  const handleSelectAsset = (asset: GeneratedAsset) => {
    setSelectedAsset(asset);
    setCanvasOpen(true);
  };

  const threadSummaries: ThreadSummary[] = threads.map((t) => ({ id: t.id, title: t.title }));

  return (
    <div className="flex h-dvh w-full">
      {REQUIRE_AUTH && (
        <SessionObserver
          onSignedIn={(s, pending) => {
            setSignedIn(s);
            setAuthPending(pending);
          }}
        />
      )}
      <LeftRail
        collapsed={railCollapsed}
        onToggle={toggleRail}
        onNewChat={newChat}
        signedIn={signedIn}
        directApiMode={!REQUIRE_AUTH}
        balance={null}
        threads={threadSummaries}
        activeThreadId={activeThreadId}
        onSelectThread={selectThread}
      />

      <main className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 shrink-0 items-center justify-end gap-2 px-4">
          {REQUIRE_AUTH && !signedIn && !authPending && (
            <button type="button" onClick={() => setSignInOpen(true)} className="h-8 rounded-full border border-border px-3.5 text-sm hover:bg-surface-2">
              Sign in
            </button>
          )}
          {!canvasOpen && (
            <button
              type="button"
              onClick={() => setCanvasOpen(true)}
              aria-label="Open Studio Canvas"
              className="grid size-9 place-items-center rounded-xl text-muted hover:bg-surface-2 hover:text-foreground"
            >
              <PanelRightOpen className="size-4.5" />
            </button>
          )}
        </header>

        {hasConversation ? (
          <>
            <Conversation
              messages={messages}
              status={status}
              error={error}
              onRetry={() => void regenerate({ body: { composer: useComposerStore.getState().composer } satisfies ChatRequestExtras })}
              onOpenCanvas={() => setCanvasOpen(true)}
              onSelectAsset={handleSelectAsset}
            />
            <div className="mx-auto w-full max-w-3xl px-4 pb-5">
              <Composer busy={busy} onSubmit={submit} onStop={() => void stop()} placement="top" />
            </div>
          </>
        ) : (
          <Landing
            onStarter={(s) => {
              patchComposer(s.patch);
              setDraft(s.prompt);
              document.getElementById("jockai-prompt")?.focus();
            }}
          >
            <Composer busy={busy} onSubmit={submit} onStop={() => void stop()} placement="bottom" />
          </Landing>
        )}
      </main>

      {canvasOpen && <StudioCanvas asset={selectedAsset} onClose={() => setCanvasOpen(false)} />}
      {REQUIRE_AUTH && <SignInDialog open={signInOpen} onClose={() => setSignInOpen(false)} />}
    </div>
  );
}

function Landing({ children, onStarter }: { children: React.ReactNode; onStarter: (s: (typeof STARTERS)[number]) => void }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center overflow-y-auto px-4 pt-[14vh] pb-10">
      <h1 className="text-center text-3xl font-semibold tracking-tight sm:text-4xl">What are we posting today?</h1>
      <p className="mt-3 text-center text-muted">Describe it once. Jockai drafts, critiques, polishes and schedules it.</p>
      <div className="mt-8 w-full max-w-3xl">{children}</div>
      <div className="mt-5 flex max-w-3xl flex-wrap justify-center gap-2">
        {STARTERS.map((s) => (
          <button
            key={s.label}
            type="button"
            onClick={() => onStarter(s)}
            className="rounded-full border border-border bg-surface px-3.5 py-1.5 text-sm text-muted hover:bg-surface-2 hover:text-foreground"
          >
            {s.label}
          </button>
        ))}
      </div>
    </div>
  );
}

/** Static first paint while the client workspace loads (prerendered). */
export function WorkspaceSkeleton() {
  return (
    <div className="flex h-dvh w-full" aria-busy="true">
      <div className="hidden h-full w-[260px] shrink-0 border-r border-border bg-surface md:block" />
      <div className="flex flex-1 flex-col items-center px-4 pt-[calc(14vh+3.5rem)]">
        <h1 className="text-center text-3xl font-semibold tracking-tight sm:text-4xl">What are we posting today?</h1>
        <p className="mt-3 text-center text-muted">Describe it once. Jockai drafts, critiques, polishes and schedules it.</p>
        <div className="mt-8 h-[7.5rem] w-full max-w-3xl rounded-3xl border border-border bg-elevated" />
      </div>
    </div>
  );
}
