"use client";
// Three-pane chat workspace (spec §4): left rail · conversation + composer · Studio Canvas.
// Signed-out visitors can type, use every pill and click starters; Send opens sign-in and
// the draft survives (persisted store).
import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport } from "ai";
import { PanelRightOpen } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { authClient } from "@/lib/auth-client";
import type { ChatRequestExtras } from "@/lib/composer/schema";
import type { ComposerControlState } from "@/lib/composer/schema";
import type { JockaiUIMessage } from "@/types/chat";
import { useComposerStore } from "@/stores/composer-store";
import { Composer } from "@/components/chat/composer";
import { Conversation } from "@/components/chat/conversation";
import { LeftRail } from "./left-rail";
import { SignInDialog } from "./sign-in-dialog";
import { StudioCanvas } from "./studio-canvas";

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

export function Workspace() {
  const railCollapsed = useComposerStore((s) => s.railCollapsed);
  const toggleRail = useComposerStore((s) => s.toggleRail);
  const canvasOpen = useComposerStore((s) => s.canvasOpen);
  const setCanvasOpen = useComposerStore((s) => s.setCanvasOpen);
  const setDraft = useComposerStore((s) => s.setDraft);
  const patchComposer = useComposerStore((s) => s.patchComposer);
  const [signInOpen, setSignInOpen] = useState(false);
  const session = authClient.useSession();
  const signedIn = Boolean(session.data?.user);

  // The store skips hydration on the server; load the saved draft/settings once mounted.
  useEffect(() => {
    void useComposerStore.persist.rehydrate();
  }, []);

  const transport = useMemo(() => new DefaultChatTransport<JockaiUIMessage>({ api: "/api/chat" }), []);
  const { messages, sendMessage, status, stop, error, regenerate, setMessages, clearError } = useChat<JockaiUIMessage>({ transport, throttle: 50 });
  const busy = status === "submitted" || status === "streaming";
  const hasConversation = messages.length > 0;

  const submit = (text: string) => {
    if (!signedIn) {
      setSignInOpen(true);
      return;
    }
    const body: ChatRequestExtras = { composer: useComposerStore.getState().composer };
    setDraft("");
    void sendMessage({ text }, { body });
  };

  const newChat = () => {
    void stop();
    setMessages([]);
    clearError();
  };

  return (
    <div className="flex h-dvh w-full">
      <LeftRail collapsed={railCollapsed} onToggle={toggleRail} onNewChat={newChat} signedIn={signedIn} balance={null} />

      <main className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 shrink-0 items-center justify-end gap-2 px-4">
          {!signedIn && !session.isPending && (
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

      {canvasOpen && <StudioCanvas onClose={() => setCanvasOpen(false)} />}
      <SignInDialog open={signInOpen} onClose={() => setSignInOpen(false)} />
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
