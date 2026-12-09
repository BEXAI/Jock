// image-perfection-loop: 1K Nano Banana 3 drafts -> Hydrogen critic -> targeted edit / regenerate
// -> final render at the chosen size -> Neon gate -> R2 (spec §6).
import { task } from "@trigger.dev/sdk";
import { runMultimodalCritique } from "../src/lib/ai/providers/gemini-critic";
import { invokeNanoBanana3Google, type Nb3RequestInput } from "../src/lib/ai/providers/nano-banana-3";
import { buildRubricPrompt } from "../src/lib/ai/rubrics/critique-schema";
import { criticMicro, nb3Micro } from "../src/lib/wrapper/costs";
import { runImagePerfectionLoop } from "../src/lib/wrapper/loops";
import { draftResolution, policyFor } from "../src/lib/wrapper/policy";
import { imageQueue } from "./queues";
import { emit, isCancelled, settle, storeFor, type WrapperJobPayload } from "./shared";

export interface ImageJobPayload extends WrapperJobPayload {
  imageSize: "1K" | "2K" | "4K" | "8K";
  aspectRatio: NonNullable<Nb3RequestInput["aspectRatio"]>;
  platformLabel: string;
  brandHexes?: string[];
}

export const imagePerfectionLoop = task({
  id: "image-perfection-loop",
  queue: imageQueue,
  machine: "small-2x",
  run: async (p: ImageJobPayload) => {
    const policy = policyFor(p.polish, "image");
    const { draft } = draftResolution("image", p.imageSize);
    try {
      const result = await runImagePerfectionLoop(
        { prompt: p.prompt, policy, draftSize: draft, finalSize: p.imageSize },
        {
          budgetMicro: p.budgetMicro,
          draftCostMicro: nb3Micro(draft) + criticMicro("gemini-4-hydrogen", "image"),
          finalCostMicro: nb3Micro(p.imageSize) + criticMicro("gemini-4-neon", "image"),
          emit,
          isCancelled,
          store: storeFor(p),
          generate: async ({ prompt, size, previousInteractionId, editInstruction }) => {
            const res = await invokeNanoBanana3Google({
              prompt: editInstruction ?? prompt,
              imageSize: size as ImageJobPayload["imageSize"],
              aspectRatio: p.aspectRatio,
              previousInteractionId,
            });
            const out = res.outputs[0];
            if (!out?.base64) throw new Error("Nano Banana 3 returned no image bytes.");
            return {
              bytes: Buffer.from(out.base64, "base64"),
              mimeType: out.mimeType,
              interactionId: res.interactionId,
              costMicroCredits: nb3Micro(size),
            };
          },
          critique: async ({ media, prompt, model }) => {
            const c = await runMultimodalCritique({
              model,
              media: { type: "image", mimeType: media.mimeType, base64: Buffer.from(media.bytes).toString("base64") },
              rubricPrompt: buildRubricPrompt({
                assetKind: "image",
                platformLabel: p.platformLabel,
                aspectRatio: p.aspectRatio,
                brandHexes: p.brandHexes,
                userBrief: prompt,
              }),
            });
            return { ...c, costMicroCredits: criticMicro(model, "image") };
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
