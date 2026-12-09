// video-perfection-loop: NB3 2K keyframe -> 480p HappyWan drafts (max 2) -> Gemini 4 video+audio
// critic -> one final render -> Neon gate -> FFmpeg normalize -> R2 (spec §6). Never automates
// HappyWan edit-video (it bills input + output seconds).
import { task } from "@trigger.dev/sdk";
import { runMultimodalCritique } from "../src/lib/ai/providers/gemini-critic";
import { pollHappyWan, submitHappyWan } from "../src/lib/ai/providers/happywan";
import { invokeNanoBanana3Google } from "../src/lib/ai/providers/nano-banana-3";
import { getServerApiKeys } from "../src/lib/ai/server-keys";
import { buildRubricPrompt } from "../src/lib/ai/rubrics/critique-schema";
import { criticMicro, happyWanMicro, nb3Micro } from "../src/lib/wrapper/costs";
import { runVideoPerfectionLoop } from "../src/lib/wrapper/loops";
import { policyFor } from "../src/lib/wrapper/policy";
import { mediaTranscode } from "./media-transcode";
import { videoQueue } from "./queues";
import { emit, fetchBytes, isCancelled, settle, storeFor, type WrapperJobPayload } from "./shared";

export interface VideoJobPayload extends WrapperJobPayload {
  resolution: "480p" | "720p" | "1080p";
  durationSec: number;
  aspectRatio: "9:16" | "16:9" | "1:1" | "4:3" | "3:4" | "21:9";
  width: number;
  height: number;
  tier: "standard" | "prime";
  platformLabel: string;
}

/** Uploads a video to the Gemini Files API so the critic can watch frames and hear audio. */
async function geminiFileUri(url: string): Promise<{ uri: string; mimeType: string }> {
  const apiKey = getServerApiKeys().geminiApiKey;
  if (!apiKey) throw new Error("Missing GEMINI_API_KEY.");
  const { GoogleGenAI } = await import("@google/genai");
  const ai = new GoogleGenAI({ apiKey });
  const media = await fetchBytes(url);
  const file = await ai.files.upload({ file: new Blob([new Uint8Array(media.bytes)], { type: "video/mp4" }), config: { mimeType: "video/mp4" } });
  if (!file.uri) throw new Error("Gemini Files API returned no uri.");
  return { uri: file.uri, mimeType: "video/mp4" };
}

export const videoPerfectionLoop = task({
  id: "video-perfection-loop",
  queue: videoQueue,
  machine: "small-2x",
  run: async (p: VideoJobPayload) => {
    const policy = policyFor(p.polish, "video");
    const store = storeFor(p);
    try {
      const result = await runVideoPerfectionLoop(
        { prompt: p.prompt, policy, finalResolution: p.resolution },
        {
          budgetMicro: p.budgetMicro,
          draftCostMicro: happyWanMicro("480p", p.durationSec) + criticMicro("gemini-4-hydrogen", "video", p.durationSec),
          finalCostMicro: happyWanMicro(p.resolution, p.durationSec) + criticMicro("gemini-4-neon", "video", p.durationSec),
          emit,
          isCancelled,
          store,
          keyframe: async (prompt) => {
            const res = await invokeNanoBanana3Google({ prompt: `Opening frame: ${prompt}`, imageSize: "2K", aspectRatio: p.aspectRatio });
            const out = res.outputs[0];
            if (!out?.base64) throw new Error("No keyframe returned.");
            return { bytes: Buffer.from(out.base64, "base64"), mimeType: out.mimeType, costMicroCredits: nb3Micro("2K") };
          },
          render: async ({ prompt, resolution, firstFrameUrl }) => {
            const handle = await submitHappyWan({
              tier: p.tier,
              taskType: "image_to_video",
              prompt,
              resolution: resolution as VideoJobPayload["resolution"],
              aspectRatio: p.aspectRatio,
              duration: p.durationSec,
              firstFrameUrl,
            });
            const video = await pollHappyWan(handle, { intervalMs: 10_000, timeoutMs: 30 * 60_000 });
            // Mirror right away: provider URLs expire.
            const mirrored = await store(await fetchBytes(video.videoUrl), `${resolution}-${handle.requestId}`);
            return { url: mirrored, costMicroCredits: happyWanMicro(resolution, video.durationSec || p.durationSec) };
          },
          critiqueVideo: async ({ url, prompt, model }) => {
            const file = await geminiFileUri(url);
            const c = await runMultimodalCritique({
              model,
              media: { type: "video", mimeType: file.mimeType, uri: file.uri },
              rubricPrompt: buildRubricPrompt({ assetKind: "video", platformLabel: p.platformLabel, aspectRatio: p.aspectRatio, userBrief: prompt }),
            });
            return { ...c, costMicroCredits: criticMicro(model, "video", p.durationSec) };
          },
          transcode: async (url) => {
            const out = await mediaTranscode.triggerAndWait({ orgId: p.orgId, jobId: p.jobId, sourceUrl: url, width: p.width, height: p.height }).unwrap();
            return out.url;
          },
        },
      );
      await settle(p, result);
      return result;
    } catch (err) {
      await settle(p, null, err);
      throw err;
    }
  },
});
