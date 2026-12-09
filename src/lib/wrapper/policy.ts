// The self-correcting wrapper's decision logic (spec §6), as pure functions.
// Trigger.dev tasks call these; tests drive them directly.

import type { PolishMode } from "@/lib/composer/options";
import type { MediaCritique } from "@/lib/ai/rubrics/critique-schema";

export interface WrapperPolicy {
  /** Max drafts before forcing a decision. */
  maxDrafts: number;
  /** Weighted score needed to promote. */
  threshold: number;
  /** Critic for drafts; the final gate always uses Neon. */
  draftCritic: "gemini-4-hydrogen" | "gemini-4-neon" | null;
  /** Below this improvement across two consecutive attempts we stop iterating. */
  minDelta: number;
}

export function policyFor(mode: PolishMode, kind: "image" | "video"): WrapperPolicy {
  switch (mode) {
    case "fast_draft":
      return { maxDrafts: 1, threshold: 0, draftCritic: null, minDelta: 3 };
    case "perfection_loop":
      return { maxDrafts: kind === "video" ? 2 : 3, threshold: 88, draftCritic: "gemini-4-hydrogen", minDelta: 3 };
    case "max_studio":
      return { maxDrafts: kind === "video" ? 2 : 3, threshold: 92, draftCritic: "gemini-4-hydrogen", minDelta: 3 };
  }
}

export interface ScoredAttempt {
  attemptNumber: number;
  score: number;
  critique: MediaCritique | null;
}

/** Best-so-far retention: a worse retry never replaces a stronger earlier draft. Ties keep the earlier one. */
export function bestAttempt<T extends ScoredAttempt>(attempts: readonly T[]): T | null {
  let best: T | null = null;
  for (const a of attempts) if (!best || a.score > best.score) best = a;
  return best;
}

export type NextStep =
  | { action: "promote"; reason: string }
  | { action: "targeted_edit"; instruction: string }
  | { action: "regenerate"; prompt: string }
  | { action: "stop"; reason: "max_drafts" | "diminishing_returns" | "budget" | "cancelled" };

export interface DecideInput {
  policy: WrapperPolicy;
  attempts: readonly ScoredAttempt[];
  /** Credits still available inside the reservation for another draft. */
  creditsLeftForAnotherDraft: boolean;
  cancelled?: boolean;
  /** Videos never use automated edits (HappyWan bills input + output seconds). */
  allowTargetedEdit: boolean;
}

/** Decides what to do after scoring the latest attempt (spec §6 stage 4 termination guards). */
export function decideNext({ policy, attempts, creditsLeftForAnotherDraft, cancelled, allowTargetedEdit }: DecideInput): NextStep {
  if (cancelled) return { action: "stop", reason: "cancelled" };
  const latest = attempts.at(-1);
  if (!latest) throw new Error("decideNext needs at least one attempt.");

  const noCritical = (latest.critique?.criticalDefects.length ?? 0) === 0;
  if (policy.draftCritic === null) return { action: "promote", reason: "fast draft: no critic" };
  if (latest.score >= policy.threshold && noCritical) return { action: "promote", reason: `score ${latest.score} >= ${policy.threshold}` };
  if (attempts.length >= policy.maxDrafts) return { action: "stop", reason: "max_drafts" };
  if (!creditsLeftForAnotherDraft) return { action: "stop", reason: "budget" };

  if (attempts.length >= 3) {
    const [a, b, c] = attempts.slice(-3).map((x) => x.score);
    if (b - a < policy.minDelta && c - b < policy.minDelta) return { action: "stop", reason: "diminishing_returns" };
  }

  const critique = latest.critique;
  if (critique?.verdict === "TARGETED_EDIT" && allowTargetedEdit && critique.editInstruction.trim()) {
    return { action: "targeted_edit", instruction: critique.editInstruction.trim() };
  }
  const revised = critique?.revisedPrompt.trim();
  return { action: "regenerate", prompt: revised || "" };
}

/** Draft resolution ladder: cheap drafts first, final resolution only for the winner. */
export function draftResolution(kind: "image" | "video", finalRes: string): { draft: string; final: string } {
  if (kind === "video") return { draft: "480p", final: finalRes };
  return { draft: "1K", final: finalRes };
}
