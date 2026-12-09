import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import sharp from "sharp";
import { buildCritiqueRequest, critiqueText, runMultimodalCritique } from "@/lib/ai/providers/gemini-critic";
import { MEDIA_CRITIQUE_JSON_SCHEMA, buildRubricPrompt, parseCritique, weightedScore, type MediaCritique } from "@/lib/ai/rubrics/critique-schema";
import { concatArgs, concatListFile, exportSocialJpeg, imageTelemetry, socialMp4Args, summarizeProbe } from "@/lib/media/transcode";
import { criticMicro, happyWanMicro, nb3Micro } from "@/lib/wrapper/costs";
import { runImagePerfectionLoop, runVideoPerfectionLoop, type ImageLoopDeps, type VideoLoopDeps } from "@/lib/wrapper/loops";
import { bestAttempt, decideNext, policyFor } from "@/lib/wrapper/policy";
import { foldProgress, type WrapperProgress } from "@/lib/wrapper/streams";

const crit = (o: Partial<MediaCritique> = {}): MediaCritique => ({
  overallScore: 90,
  realismScore: 90,
  brandFidelityScore: 90,
  socialHookScore: 90,
  safeZoneScore: 90,
  audioSyncScore: null,
  criticalDefects: [],
  verdict: "APPROVE",
  editInstruction: "",
  revisedPrompt: "",
  reasoningSummary: "ok",
  ...o,
});
const uniform = (s: number, o: Partial<MediaCritique> = {}) =>
  crit({ realismScore: s, brandFidelityScore: s, socialHookScore: s, safeZoneScore: s, ...o });

describe("critique rubric", () => {
  it("recomputes a weighted score instead of trusting overallScore", () => {
    expect(weightedScore(uniform(80, { overallScore: 99 }))).toBe(80);
    expect(weightedScore(crit({ realismScore: 100, brandFidelityScore: 0, socialHookScore: 0, safeZoneScore: 0 }))).toBe(45);
    expect(weightedScore(uniform(100, { audioSyncScore: 0 }))).toBe(85);
  });

  it("clamps scores, de-dupes defects and accepts JSON strings", () => {
    const c = parseCritique(JSON.stringify(crit({ realismScore: 140, safeZoneScore: -5, criticalDefects: ["a", " a ", "", "b"] })));
    expect(c.realismScore).toBe(100);
    expect(c.safeZoneScore).toBe(0);
    expect(c.criticalDefects).toEqual(["a", "b"]);
    expect(() => parseCritique({ verdict: "MAYBE" })).toThrow();
  });

  it("emits a flat JSON schema without numeric bounds", () => {
    const s = JSON.stringify(MEDIA_CRITIQUE_JSON_SCHEMA);
    expect(s).not.toMatch(/minimum|maximum|minItems|maxItems/);
    expect(buildRubricPrompt({ assetKind: "video", platformLabel: "IG Reel", aspectRatio: "9:16", userBrief: "x", telemetry: { lufs: -14 } })).toMatch(/audioSyncScore \(lip sync/);
  });
});

describe("Gemini critic", () => {
  it("builds the request with model-specific thinking and no sampling params", () => {
    const r = buildCritiqueRequest("gemini-4-neon", { type: "image", mimeType: "image/png", base64: "AA" }, "grade");
    expect(r.generation_config).toEqual({ thinking_level: "high" });
    expect(JSON.stringify(r)).not.toMatch(/temperature|top_p|top_k|minimal/);
    expect(buildCritiqueRequest("gemini-4-hydrogen", { type: "video", mimeType: "video/mp4", uri: "files/x" }, "g").input[0]).toEqual({ type: "video", mime_type: "video/mp4", uri: "files/x" });
  });

  it("reads output_text or the last step, tolerating code fences", async () => {
    expect(critiqueText({ steps: [{ content: [{ type: "text", text: "a" }] }, { content: [{ type: "text", text: "b" }] }] })).toBe("b");
    const create = vi.fn(async () => ({ output_text: "```json\n" + JSON.stringify(uniform(91)) + "\n```" }));
    const c = await runMultimodalCritique({ model: "gemini-4-hydrogen", media: { type: "image", mimeType: "image/png", base64: "AA" }, rubricPrompt: "g", client: { interactions: { create } } });
    expect(weightedScore(c)).toBe(91);
  });
});

describe("wrapper policy", () => {
  const perfection = policyFor("perfection_loop", "image");
  const at = (n: number, score: number, c: MediaCritique | null = uniform(score)) => ({ attemptNumber: n, score, critique: c });

  it("maps polish modes to caps and thresholds", () => {
    expect(policyFor("fast_draft", "image")).toMatchObject({ maxDrafts: 1, draftCritic: null });
    expect(perfection).toMatchObject({ maxDrafts: 3, threshold: 88 });
    expect(policyFor("max_studio", "video")).toMatchObject({ maxDrafts: 2, threshold: 92 });
  });

  it("promotes at threshold only without critical defects", () => {
    expect(decideNext({ policy: perfection, attempts: [at(1, 90)], creditsLeftForAnotherDraft: true, allowTargetedEdit: true }).action).toBe("promote");
    const defect = at(1, 95, uniform(95, { criticalDefects: ["garbled_text"], verdict: "TARGETED_EDIT", editInstruction: "fix label" }));
    expect(decideNext({ policy: perfection, attempts: [defect], creditsLeftForAnotherDraft: true, allowTargetedEdit: true })).toEqual({ action: "targeted_edit", instruction: "fix label" });
  });

  it("never edits video, regenerates with the revised prompt instead", () => {
    const a = at(1, 70, uniform(70, { verdict: "TARGETED_EDIT", editInstruction: "fix", revisedPrompt: "better prompt" }));
    expect(decideNext({ policy: policyFor("perfection_loop", "video"), attempts: [a], creditsLeftForAnotherDraft: true, allowTargetedEdit: false })).toEqual({ action: "regenerate", prompt: "better prompt" });
  });

  it("stops on caps, budget, cancellation and diminishing returns", () => {
    const base = { policy: perfection, allowTargetedEdit: true };
    expect(decideNext({ ...base, attempts: [at(1, 70), at(2, 75), at(3, 80)], creditsLeftForAnotherDraft: true })).toEqual({ action: "stop", reason: "max_drafts" });
    expect(decideNext({ ...base, attempts: [at(1, 70)], creditsLeftForAnotherDraft: false })).toEqual({ action: "stop", reason: "budget" });
    expect(decideNext({ ...base, attempts: [at(1, 70)], creditsLeftForAnotherDraft: true, cancelled: true })).toEqual({ action: "stop", reason: "cancelled" });
    const longer = { ...perfection, maxDrafts: 5 };
    expect(decideNext({ ...base, policy: longer, attempts: [at(1, 70), at(2, 71), at(3, 72)], creditsLeftForAnotherDraft: true })).toEqual({ action: "stop", reason: "diminishing_returns" });
  });

  it("keeps the best attempt, earliest on ties", () => {
    expect(bestAttempt([at(1, 80), at(2, 85), at(3, 85), at(4, 60)])?.attemptNumber).toBe(2);
    expect(bestAttempt([])).toBeNull();
  });
});

describe("costs", () => {
  it("converts list prices to micro-credits at $0.045/credit", () => {
    expect(nb3Micro("2K")).toBe(1120);
    expect(happyWanMicro("1080p", 15)).toBe(66667);
    expect(happyWanMicro("480p", 15)).toBe(16667);
    expect(criticMicro("gemini-4-hydrogen", "image")).toBe(184);
    expect(criticMicro("gemini-4-neon", "video", 30)).toBe(1600);
  });
});

describe("transcode helpers", () => {
  it("builds social MP4 args: H.264 high, closed GOP, faststart, AAC 48k, -14 LUFS", () => {
    const a = socialMp4Args("in.mp4", "out.mp4", { width: 1080, height: 1920 });
    const s = a.join(" ");
    expect(s).toContain("-profile:v high");
    expect(s).toContain("-movflags +faststart");
    expect(s).toContain("-ar 48000");
    expect(s).toContain("loudnorm=I=-14:TP=-1.5:LRA=11");
    expect(s).toContain("-g 60");
    expect(s).toContain("scale=1080:1920:force_original_aspect_ratio=decrease");
    expect(a.at(-1)).toBe("out.mp4");
  });

  it("builds concat lists safely", () => {
    expect(concatListFile(["/tmp/a.mp4", "/tmp/it's.mp4"])).toBe("file '/tmp/a.mp4'\nfile '/tmp/it'\\''s.mp4'\n");
    expect(concatArgs("list.txt", "o.mp4")).toContain("copy");
  });

  it("summarizes ffprobe output", () => {
    expect(
      summarizeProbe({ format: { duration: "15.04" }, streams: [{ codec_type: "video", codec_name: "h264", width: 720, height: 1280, avg_frame_rate: "24000/1001" }, { codec_type: "audio", codec_name: "aac" }] }),
    ).toEqual({ durationSec: 15.04, width: 720, height: 1280, fps: 23.98, videoCodec: "h264", audioCodec: "aac" });
  });

  it("exports exact-size sRGB JPEGs under budget and reports telemetry", async () => {
    const png = await sharp({ create: { width: 900, height: 900, channels: 4, background: { r: 10, g: 120, b: 200, alpha: 0.5 } } }).png().toBuffer();
    const { bytes } = await exportSocialJpeg(png, { width: 1080, height: 1350 });
    const meta = await sharp(bytes).metadata();
    expect(meta).toMatchObject({ format: "jpeg", width: 1080, height: 1350, hasAlpha: false });
    expect(bytes.byteLength).toBeLessThan(7.5 * 1024 * 1024);
    const t = await imageTelemetry(bytes, 4 / 5);
    expect(t).toMatchObject({ width: 1080, height: 1350, aspectDelta: 0, format: "jpeg" });
  });
});

describe("perfection loops", () => {
  const img = { bytes: new Uint8Array([1]), mimeType: "image/png" };

  function imageDeps(scores: number[], overrides: Partial<ImageLoopDeps> = {}) {
    const events: WrapperProgress[] = [];
    const generate = vi.fn(async (...args: Parameters<ImageLoopDeps["generate"]>) => args && ({ ...img, interactionId: `int-${generate.mock.calls.length}`, costMicroCredits: 1000 }));
    let i = 0;
    const critique = vi.fn(async ({ model }: { model: string }) => {
      if (model === "gemini-4-neon") return { ...uniform(93), costMicroCredits: 300 };
      const s = scores[Math.min(i++, scores.length - 1)];
      return { ...uniform(s, { verdict: s >= 88 ? "APPROVE" : "REGENERATE", revisedPrompt: `try ${i}` }), costMicroCredits: 200 } as MediaCritique & { costMicroCredits: number };
    });
    const deps: ImageLoopDeps = {
      emit: async (p) => void events.push(p),
      isCancelled: () => false,
      store: async (_m, name) => `https://media.jockai.ai/o/j/${name}.png`,
      budgetMicro: 100_000,
      draftCostMicro: 1200,
      finalCostMicro: 1300,
      generate,
      critique,
      ...overrides,
    };
    return { deps, events, generate, critique };
  }

  it("iterates until approved, then renders the final from the best draft and gates it with Neon", async () => {
    const { deps, events, generate, critique } = imageDeps([70, 90]);
    const r = await runImagePerfectionLoop({ prompt: "coffee", policy: policyFor("perfection_loop", "image"), draftSize: "1K", finalSize: "2K" }, deps);
    expect(r).toMatchObject({ status: "completed", finalUrls: ["https://media.jockai.ai/o/j/final.png"], finalScore: 93, stopReason: "approved" });
    expect(generate.mock.calls.map((c) => c[0].size)).toEqual(["1K", "1K", "2K"]);
    expect(generate.mock.calls[1][0].prompt).toBe("try 1");
    expect(generate.mock.calls[2][0].previousInteractionId).toBe("int-2");
    expect(critique.mock.calls.at(-1)![0].model).toBe("gemini-4-neon");
    expect(r.spentMicroCredits).toBe(1000 * 3 + 200 * 2 + 300);
    expect(foldProgress(events)).toMatchObject({ status: "completed", score: 93 });
    expect(foldProgress(events).drafts.map((d) => d.score)).toEqual([70, 90]);
  });

  it("caps drafts and still promotes the best one", async () => {
    const { deps, generate } = imageDeps([60, 75, 70]);
    const r = await runImagePerfectionLoop({ prompt: "x", policy: policyFor("perfection_loop", "image"), draftSize: "1K", finalSize: "4K" }, deps);
    expect(r.stopReason).toBe("max_drafts");
    expect(generate.mock.calls.at(-1)![0].previousInteractionId).toBe("int-2");
  });

  it("fast draft is a single final-size render with no critic", async () => {
    const { deps, generate, critique } = imageDeps([0]);
    const r = await runImagePerfectionLoop({ prompt: "x", policy: policyFor("fast_draft", "image"), draftSize: "1K", finalSize: "2K" }, deps);
    expect(r).toMatchObject({ stopReason: "fast_draft", finalScore: null });
    expect(generate).toHaveBeenCalledTimes(1);
    expect(generate.mock.calls[0][0].size).toBe("2K");
    expect(critique).not.toHaveBeenCalled();
  });

  it("stops before spending when cancelled", async () => {
    const { deps, events, generate } = imageDeps([70], { isCancelled: () => true });
    const r = await runImagePerfectionLoop({ prompt: "x", policy: policyFor("perfection_loop", "image"), draftSize: "1K", finalSize: "2K" }, deps);
    expect(r.status).toBe("cancelled");
    expect(generate).not.toHaveBeenCalled();
    expect(foldProgress(events).status).toBe("cancelled");
  });

  it("video: keyframe -> 480p drafts -> one final render -> transcode, never editing", async () => {
    const events: WrapperProgress[] = [];
    const render = vi.fn(async ({ resolution }: Parameters<VideoLoopDeps["render"]>[0]) => ({ url: `https://media.jockai.ai/o/j/${resolution}-${render.mock.calls.length}.mp4`, costMicroCredits: resolution === "480p" ? 16_667 : 66_667 }));
    let n = 0;
    const deps: VideoLoopDeps = {
      emit: async (p) => void events.push(p),
      isCancelled: () => false,
      store: async (_m, name) => `https://media.jockai.ai/o/j/${name}.png`,
      budgetMicro: 400_000,
      draftCostMicro: 17_000,
      finalCostMicro: 68_000,
      keyframe: async () => ({ ...img, costMicroCredits: 1120 }),
      render,
      critiqueVideo: async ({ model }) =>
        model === "gemini-4-neon"
          ? { ...uniform(90, { audioSyncScore: 90 }), costMicroCredits: 800 }
          : { ...uniform(n++ === 0 ? 70 : 80, { audioSyncScore: 80, verdict: "TARGETED_EDIT", editInstruction: "fix lips", revisedPrompt: "sharper" }), costMicroCredits: 400 },
      transcode: vi.fn(async (url: string) => url.replace(".mp4", "-social.mp4")),
    };
    const r = await runVideoPerfectionLoop({ prompt: "reel", policy: policyFor("perfection_loop", "video"), finalResolution: "1080p" }, deps);
    expect(render.mock.calls.map((c) => c[0].resolution)).toEqual(["480p", "480p", "1080p"]);
    expect(render.mock.calls[1][0].prompt).toBe("sharper");
    expect(render.mock.calls.every((c) => c[0].firstFrameUrl === "https://media.jockai.ai/o/j/keyframe.png")).toBe(true);
    expect(r).toMatchObject({ status: "completed", stopReason: "max_drafts", finalScore: 90, finalUrls: ["https://media.jockai.ai/o/j/1080p-3-social.mp4"] });
    expect(foldProgress(events).status).toBe("completed");
  });
});

describe("durable job dispatch", () => {
  it("reserves, triggers with an idempotency key, and returns the job-handle part", async () => {
    const { dispatchWrapperJob } = await import("@/lib/wrapper/dispatch");
    const reserve = vi.fn(async () => ({ reservationId: "res-1" }));
    const release = vi.fn(async () => ({}));
    const trigger = vi.fn(async () => ({ id: "run_1", publicAccessToken: "pat_1" }));
    const part = await dispatchWrapperJob(
      { taskId: "image-perfection-loop", orgId: "org-1", jobId: "job-1", assetType: "image", estimatedCredits: 9, worstCaseCredits: 12.4, payload: { prompt: "x" } },
      { reserve, release, trigger },
    );
    expect(reserve).toHaveBeenCalledWith("org-1", 13_000, "job:job-1");
    expect(trigger).toHaveBeenCalledWith(
      "image-perfection-loop",
      { prompt: "x", jobId: "job-1", orgId: "org-1", reservationId: "res-1", budgetMicro: 13_000 },
      { idempotencyKey: "job:job-1", tags: ["org:org-1", "job:job-1", "image"] },
    );
    expect(part).toEqual({ jobId: "job-1", runId: "run_1", publicAccessToken: "pat_1", assetType: "image", estimatedCredits: 9, reservedCredits: 13 });
    expect(release).not.toHaveBeenCalled();
  });

  it("releases the hold when the trigger fails", async () => {
    const { dispatchWrapperJob } = await import("@/lib/wrapper/dispatch");
    const release = vi.fn(async () => ({}));
    await expect(
      dispatchWrapperJob(
        { taskId: "video-perfection-loop", orgId: "o", jobId: "j", assetType: "video", estimatedCredits: 288, worstCaseCredits: 317, payload: {} },
        { reserve: async () => ({ reservationId: "res-2" }), release, trigger: async () => { throw new Error("trigger down"); } },
      ),
    ).rejects.toThrow("trigger down");
    expect(release).toHaveBeenCalledWith("res-2");
  });
});
