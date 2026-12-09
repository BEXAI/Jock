// The "see, analyze, iterate" loops (spec §6), with every side effect injected so they run the
// same inside a Trigger.dev task and inside unit tests.

import type { MediaCritique } from "@/lib/ai/rubrics/critique-schema";
import { weightedScore } from "@/lib/ai/rubrics/critique-schema";
import { bestAttempt, decideNext, type NextStep, type ScoredAttempt, type WrapperPolicy } from "./policy";
import type { WrapperProgress } from "./streams";

export interface Media {
  bytes: Uint8Array;
  mimeType: string;
}

export interface Attempt extends ScoredAttempt {
  stage: "draft" | "targeted_edit" | "final";
  prompt: string;
  url: string | null;
  interactionId: string | null;
  costMicroCredits: number;
}

interface CommonDeps {
  emit: (p: WrapperProgress) => Promise<void>;
  isCancelled: () => boolean;
  /** Persists an artifact (R2) and returns its URL. */
  store: (media: Media, name: string) => Promise<string>;
  /** Records an attempt (generation_attempts). Optional. */
  record?: (a: Attempt) => Promise<void>;
  /** Credits (micro) still unspent inside this job's reservation. */
  budgetMicro: number;
}

// ------------------------------------------------------------------------------------------------
// Image loop
// ------------------------------------------------------------------------------------------------

export interface ImageLoopDeps extends CommonDeps {
  generate: (args: {
    prompt: string;
    size: string;
    previousInteractionId?: string;
    editInstruction?: string;
  }) => Promise<Media & { interactionId: string | null; costMicroCredits: number }>;
  critique: (args: { media: Media; prompt: string; model: "gemini-4-hydrogen" | "gemini-4-neon" }) => Promise<
    MediaCritique & { costMicroCredits: number }
  >;
  /** Estimated cost of one more draft + critique, used for the budget guard. */
  draftCostMicro: number;
  finalCostMicro: number;
}

export interface LoopResult {
  status: "completed" | "cancelled";
  finalUrls: string[];
  finalScore: number | null;
  stopReason: string;
  attempts: Attempt[];
  spentMicroCredits: number;
}

export async function runImagePerfectionLoop(
  input: { prompt: string; policy: WrapperPolicy; draftSize: string; finalSize: string },
  deps: ImageLoopDeps,
): Promise<LoopResult> {
  const attempts: Attempt[] = [];
  let spent = 0;
  let prompt = input.prompt;
  let editFrom: Attempt | null = null;
  let editInstruction: string | undefined;
  let step: NextStep | null = null;

  const cancelled = async (): Promise<LoopResult | null> => {
    if (!deps.isCancelled()) return null;
    await deps.emit({ type: "cancelled" });
    return { status: "cancelled", finalUrls: [], finalScore: null, stopReason: "cancelled", attempts, spentMicroCredits: spent };
  };

  // Fast draft: one render at final size, no critic.
  const singlePass = input.policy.draftCritic === null;

  while (true) {
    const c = await cancelled();
    if (c) return c;
    const n = attempts.length + 1;
    await deps.emit({ type: "stage", stage: editInstruction ? "refining" : "drafting", attempt: n, message: editInstruction ? "Applying a targeted edit" : `Draft ${n}` });
    const media = await deps.generate({
      prompt,
      size: singlePass ? input.finalSize : input.draftSize,
      previousInteractionId: editFrom?.interactionId ?? undefined,
      editInstruction,
    });
    spent += media.costMicroCredits;
    const url = await deps.store(media, `draft-${n}`);

    let critique: (MediaCritique & { costMicroCredits: number }) | null = null;
    if (input.policy.draftCritic) {
      await deps.emit({ type: "stage", stage: "critiquing", attempt: n, message: "Critic is reviewing the draft" });
      critique = await deps.critique({ media, prompt, model: input.policy.draftCritic });
      spent += critique.costMicroCredits;
    }
    const attempt: Attempt = {
      attemptNumber: n,
      stage: editInstruction ? "targeted_edit" : "draft",
      prompt,
      url,
      interactionId: media.interactionId,
      costMicroCredits: media.costMicroCredits + (critique?.costMicroCredits ?? 0),
      critique,
      score: critique ? weightedScore(critique) : 100,
    };
    attempts.push(attempt);
    await deps.record?.(attempt);
    await deps.emit({
      type: "draft",
      attempt: n,
      previewUrl: url,
      score: critique ? attempt.score : null,
      verdict: critique?.verdict ?? null,
      summary: critique?.reasoningSummary ?? null,
      critic: input.policy.draftCritic,
    });

    if (singlePass) {
      return finish(attempts, [url], null, "fast_draft", spent, deps);
    }

    step = decideNext({
      policy: input.policy,
      attempts,
      creditsLeftForAnotherDraft: deps.budgetMicro - spent >= deps.draftCostMicro + deps.finalCostMicro,
      cancelled: deps.isCancelled(),
      allowTargetedEdit: true,
    });
    if (step.action === "targeted_edit") {
      editFrom = attempt;
      editInstruction = step.instruction;
      continue;
    }
    if (step.action === "regenerate") {
      editFrom = null;
      editInstruction = undefined;
      if (step.prompt) prompt = step.prompt;
      continue;
    }
    break;
  }

  if (step?.action === "stop" && step.reason === "cancelled") {
    const c = await cancelled();
    if (c) return c;
  }

  // Promote the best draft: re-render at final size from its interaction (multi-turn), then the Neon gate.
  const best = bestAttempt(attempts)!;
  await deps.emit({ type: "stage", stage: "promoting", attempt: attempts.length + 1, message: `Rendering final at ${input.finalSize}` });
  const final = await deps.generate({
    prompt: best.prompt,
    size: input.finalSize,
    previousInteractionId: best.interactionId ?? undefined,
    editInstruction: best.interactionId ? `Render this exact image at ${input.finalSize} without changing the composition.` : undefined,
  });
  spent += final.costMicroCredits;
  const finalUrl = await deps.store(final, "final");
  const gate = await deps.critique({ media: final, prompt: best.prompt, model: "gemini-4-neon" });
  spent += gate.costMicroCredits;
  const finalAttempt: Attempt = {
    attemptNumber: attempts.length + 1,
    stage: "final",
    prompt: best.prompt,
    url: finalUrl,
    interactionId: final.interactionId,
    costMicroCredits: final.costMicroCredits + gate.costMicroCredits,
    critique: gate,
    score: weightedScore(gate),
  };
  attempts.push(finalAttempt);
  await deps.record?.(finalAttempt);
  const reason = step?.action === "promote" ? "approved" : step?.action === "stop" ? step.reason : "approved";
  return finish(attempts, [finalUrl], finalAttempt.score, reason, spent, deps);
}

async function finish(
  attempts: Attempt[],
  finalUrls: string[],
  score: number | null,
  stopReason: string,
  spent: number,
  deps: CommonDeps,
): Promise<LoopResult> {
  await deps.emit({ type: "completed", finalUrls, score, stopReason, creditsSettled: Math.ceil(spent / 1000) });
  return { status: "completed", finalUrls, finalScore: score, stopReason, attempts, spentMicroCredits: spent };
}

// ------------------------------------------------------------------------------------------------
// Video loop: NB3 keyframe -> 480p HappyWan drafts (max 2, no automated edits) -> one final render
// ------------------------------------------------------------------------------------------------

export interface VideoLoopDeps extends CommonDeps {
  keyframe: (prompt: string) => Promise<Media & { costMicroCredits: number }>;
  render: (args: { prompt: string; resolution: string; firstFrameUrl: string }) => Promise<{
    url: string;
    costMicroCredits: number;
  }>;
  critiqueVideo: (args: { url: string; prompt: string; model: "gemini-4-hydrogen" | "gemini-4-neon" }) => Promise<
    MediaCritique & { costMicroCredits: number }
  >;
  /** Normalizes to social MP4 (-14 LUFS, faststart) and returns the stored URL. */
  transcode: (url: string) => Promise<string>;
  draftCostMicro: number;
  finalCostMicro: number;
}

export async function runVideoPerfectionLoop(
  input: { prompt: string; policy: WrapperPolicy; finalResolution: string },
  deps: VideoLoopDeps,
): Promise<LoopResult> {
  const attempts: Attempt[] = [];
  let spent = 0;
  let prompt = input.prompt;
  const isCancelled = async () => {
    if (!deps.isCancelled()) return false;
    await deps.emit({ type: "cancelled" });
    return true;
  };
  const cancelledResult = (): LoopResult => ({ status: "cancelled", finalUrls: [], finalScore: null, stopReason: "cancelled", attempts, spentMicroCredits: spent });

  await deps.emit({ type: "stage", stage: "drafting", attempt: 0, message: "Locking the start frame" });
  const kf = await deps.keyframe(prompt);
  spent += kf.costMicroCredits;
  const keyframeUrl = await deps.store(kf, "keyframe");
  if (await isCancelled()) return cancelledResult();

  const singlePass = input.policy.draftCritic === null;
  let step: NextStep | null = null;
  while (!singlePass) {
    const n = attempts.length + 1;
    await deps.emit({ type: "stage", stage: "drafting", attempt: n, message: `480p draft ${n}` });
    const draft = await deps.render({ prompt, resolution: "480p", firstFrameUrl: keyframeUrl });
    spent += draft.costMicroCredits;
    await deps.emit({ type: "stage", stage: "critiquing", attempt: n, message: "Critic is watching the draft" });
    const critique = await deps.critiqueVideo({ url: draft.url, prompt, model: input.policy.draftCritic ?? "gemini-4-hydrogen" });
    spent += critique.costMicroCredits;
    const attempt: Attempt = {
      attemptNumber: n,
      stage: "draft",
      prompt,
      url: draft.url,
      interactionId: null,
      costMicroCredits: draft.costMicroCredits + critique.costMicroCredits,
      critique,
      score: weightedScore(critique),
    };
    attempts.push(attempt);
    await deps.record?.(attempt);
    await deps.emit({ type: "draft", attempt: n, previewUrl: draft.url, score: attempt.score, verdict: critique.verdict, summary: critique.reasoningSummary, critic: input.policy.draftCritic });

    step = decideNext({
      policy: input.policy,
      attempts,
      creditsLeftForAnotherDraft: deps.budgetMicro - spent >= deps.draftCostMicro + deps.finalCostMicro,
      cancelled: deps.isCancelled(),
      // Never automate HappyWan edit-video: input + output seconds are billed.
      allowTargetedEdit: false,
    });
    if (step.action === "regenerate") {
      if (step.prompt) prompt = step.prompt;
      continue;
    }
    break;
  }
  if (await isCancelled()) return cancelledResult();

  const winningPrompt = singlePass ? prompt : bestAttempt(attempts)!.prompt;
  await deps.emit({ type: "stage", stage: "promoting", attempt: attempts.length + 1, message: `Rendering final at ${input.finalResolution}` });
  const final = await deps.render({ prompt: winningPrompt, resolution: input.finalResolution, firstFrameUrl: keyframeUrl });
  spent += final.costMicroCredits;

  let score: number | null = null;
  let gateCritique: (MediaCritique & { costMicroCredits: number }) | null = null;
  if (!singlePass) {
    gateCritique = await deps.critiqueVideo({ url: final.url, prompt: winningPrompt, model: "gemini-4-neon" });
    spent += gateCritique.costMicroCredits;
    score = weightedScore(gateCritique);
  }
  await deps.emit({ type: "stage", stage: "transcoding", attempt: attempts.length + 1, message: "Normalizing for social (H.264, -14 LUFS)" });
  const finalUrl = await deps.transcode(final.url);
  const finalAttempt: Attempt = {
    attemptNumber: attempts.length + 1,
    stage: "final",
    prompt: winningPrompt,
    url: finalUrl,
    interactionId: null,
    costMicroCredits: final.costMicroCredits + (gateCritique?.costMicroCredits ?? 0),
    critique: gateCritique,
    score: score ?? 100,
  };
  attempts.push(finalAttempt);
  await deps.record?.(finalAttempt);
  const reason = singlePass ? "fast_draft" : step?.action === "stop" ? step.reason : "approved";
  return finish(attempts, [finalUrl], score, reason, spent, deps);
}
