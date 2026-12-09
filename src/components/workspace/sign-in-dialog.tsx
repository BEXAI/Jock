"use client";
// Shown when a signed-out visitor presses Send. Their draft and pill settings are already
// persisted (zustand), so nothing is lost while they sign in.
import { X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { authClient } from "@/lib/auth-client";

export function SignInDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      setError(null); // a failure from an earlier attempt shouldn't greet the next one
      d.showModal();
    }
    if (!open && d.open) d.close();
  }, [open]);

  const google = async () => {
    setPending(true);
    setError(null);
    try {
      const res = await authClient.signIn.social({ provider: "google", callbackURL: "/" });
      if (res?.error) setError(res.error.message ?? "Google sign-in is unavailable right now.");
    } catch {
      setError("Sign-in isn't available yet. The auth service didn't respond.");
    } finally {
      setPending(false);
    }
  };

  return (
    <dialog
      ref={ref}
      onClose={onClose}
      onClick={(e) => e.target === ref.current && onClose()}
      aria-labelledby="signin-title"
      className="m-auto w-[min(26rem,calc(100vw-2rem))] rounded-3xl border border-border bg-elevated p-0 text-foreground shadow-2xl backdrop:bg-black/50 backdrop:backdrop-blur-sm"
    >
      <div className="p-6">
        <div className="flex items-start justify-between">
          <h2 id="signin-title" className="text-lg font-semibold">Sign in to generate</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="-m-1 rounded-full p-1 text-muted hover:bg-surface-2">
            <X className="size-4" />
          </button>
        </div>
        <p className="mt-1.5 text-sm text-muted">
          Generations use credits, so they need an account. Your prompt and settings are saved and will be here when you come back.
        </p>
        <button
          type="button"
          onClick={google}
          disabled={pending}
          className="mt-5 flex h-11 w-full items-center justify-center gap-2 rounded-full bg-foreground text-sm font-medium text-background hover:opacity-90 disabled:opacity-50"
        >
          {pending ? "Redirecting…" : "Continue with Google"}
        </button>
        {error && <p role="alert" className="mt-3 text-xs text-danger">{error}</p>}
        <button type="button" onClick={onClose} className="mt-3 h-10 w-full rounded-full text-sm text-muted hover:bg-surface-2">
          Keep exploring
        </button>
      </div>
    </dialog>
  );
}
