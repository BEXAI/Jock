// Realtime streams shared by Trigger.dev workers (writers) and the chat UI (readers), spec §3.
// Safe to import from client components: no secrets, no server-only modules.
import { streams } from "@trigger.dev/sdk";

export type WrapperStage = "drafting" | "critiquing" | "refining" | "promoting" | "transcoding";

export type WrapperProgress =
  | { type: "stage"; stage: WrapperStage; attempt: number; message: string }
  | {
      type: "draft";
      attempt: number;
      previewUrl: string | null;
      score: number | null;
      verdict: "APPROVE" | "TARGETED_EDIT" | "REGENERATE" | null;
      summary: string | null;
      critic: string | null;
    }
  | { type: "completed"; finalUrls: string[]; score: number | null; stopReason: string; creditsSettled: number }
  | { type: "failed"; error: string }
  | { type: "cancelled" };

export type WrapperControl = { action: "stop" };

export const wrapperProgressStream = streams.define<WrapperProgress>({ id: "wrapper-progress" });
export const wrapperControlInput = streams.input<WrapperControl>({ id: "wrapper-control" });

/** Folds a stream of progress parts into what the job card shows. */
export interface JobView {
  status: "running" | "completed" | "failed" | "cancelled";
  stage: WrapperStage | null;
  message: string | null;
  drafts: Extract<WrapperProgress, { type: "draft" }>[];
  finalUrls: string[];
  score: number | null;
  error: string | null;
}

export function foldProgress(parts: readonly WrapperProgress[]): JobView {
  const view: JobView = { status: "running", stage: null, message: null, drafts: [], finalUrls: [], score: null, error: null };
  for (const p of parts) {
    switch (p.type) {
      case "stage":
        view.stage = p.stage;
        view.message = p.message;
        break;
      case "draft":
        view.drafts = [...view.drafts.filter((d) => d.attempt !== p.attempt), p];
        break;
      case "completed":
        view.status = "completed";
        view.finalUrls = p.finalUrls;
        view.score = p.score;
        break;
      case "failed":
        view.status = "failed";
        view.error = p.error;
        break;
      case "cancelled":
        view.status = "cancelled";
        break;
    }
  }
  return view;
}
