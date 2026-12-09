"use client";
// Client UI state. The draft and pill settings persist in localStorage, so a visitor who
// hits Send before signing in keeps everything they typed and picked (spec §4).
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { applyComposerPatch } from "@/lib/composer/constraints";
import { ComposerControlStateSchema, DEFAULT_COMPOSER_STATE, type ComposerControlState } from "@/lib/composer/schema";
import { MAX_ATTACHMENTS, type PromptAttachment } from "@/lib/chat/attachments";

interface ComposerStore {
  composer: ComposerControlState;
  draft: string;
  attachments: PromptAttachment[];
  railCollapsed: boolean;
  canvasOpen: boolean;
  canvasWidth: number;
  patchComposer: (patch: Partial<ComposerControlState>) => void;
  resetComposer: () => void;
  setDraft: (draft: string) => void;
  addAttachments: (items: PromptAttachment[]) => void;
  removeAttachment: (id: string) => void;
  clearAttachments: () => void;
  toggleRail: () => void;
  setCanvasOpen: (open: boolean) => void;
  setCanvasWidth: (width: number) => void;
}

export const CANVAS_MIN_WIDTH = 460;
export const CANVAS_MAX_WIDTH = 560;
const clampCanvas = (w: number) => Math.min(CANVAS_MAX_WIDTH, Math.max(CANVAS_MIN_WIDTH, Math.round(w)));

export const useComposerStore = create<ComposerStore>()(
  persist(
    (set) => ({
      composer: DEFAULT_COMPOSER_STATE,
      draft: "",
      attachments: [],
      railCollapsed: false,
      canvasOpen: false,
      canvasWidth: CANVAS_MIN_WIDTH,
      patchComposer: (patch) => set((s) => ({ composer: applyComposerPatch(s.composer, patch) })),
      resetComposer: () => set({ composer: DEFAULT_COMPOSER_STATE }),
      setDraft: (draft) => set({ draft }),
      addAttachments: (items) =>
        set((s) => {
          const existingUrls = new Set(s.attachments.map((a) => a.url));
          const fresh = items.filter((i) => !existingUrls.has(i.url));
          return { attachments: [...s.attachments, ...fresh].slice(0, MAX_ATTACHMENTS) };
        }),
      removeAttachment: (id) => set((s) => ({ attachments: s.attachments.filter((a) => a.id !== id) })),
      clearAttachments: () => set({ attachments: [] }),
      toggleRail: () => set((s) => ({ railCollapsed: !s.railCollapsed })),
      setCanvasOpen: (canvasOpen) => set({ canvasOpen }),
      setCanvasWidth: (w) => set({ canvasWidth: clampCanvas(w) }),
    }),
    {
      name: "jockai-composer",
      version: 1,
      storage: createJSONStorage(() => localStorage),
      partialize: (s) => ({ composer: s.composer, draft: s.draft, railCollapsed: s.railCollapsed, canvasWidth: s.canvasWidth }),
      // Never trust stored state: an old or hand-edited value falls back to the defaults.
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as Partial<ComposerStore>;
        const composer = ComposerControlStateSchema.safeParse(p.composer);
        return {
          ...current,
          composer: composer.success ? composer.data : DEFAULT_COMPOSER_STATE,
          draft: typeof p.draft === "string" ? p.draft.slice(0, 20_000) : "",
          railCollapsed: p.railCollapsed === true,
          canvasWidth: typeof p.canvasWidth === "number" ? clampCanvas(p.canvasWidth) : CANVAS_MIN_WIDTH,
        };
      },
      skipHydration: true,
    },
  ),
);
