import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  falNb3Endpoint,
  invokeNanoBanana3Fal,
  NB3_FAL_EDIT_ENDPOINT,
  NB3_FAL_ENDPOINT,
  Nb3RequestSchema,
  toFalNb3Input,
  toGoogleInteraction,
} from "@/lib/ai/providers/nano-banana-3";

describe("Nano Banana 3 multimodal edit routing", () => {
  it("routes fal.ai requests to google/nano-banana-3/edit with image_urls when referenceImageUrls are present", () => {
    const req = Nb3RequestSchema.parse({
      prompt: "Change the background to a sunset skyline",
      aspectRatio: "4:5",
      imageSize: "2K",
      referenceImageUrls: ["https://v3.fal.media/files/original.jpg"],
    });

    expect(falNb3Endpoint(req)).toBe(NB3_FAL_EDIT_ENDPOINT);
    expect(toFalNb3Input(req)).toMatchObject({
      prompt: "Change the background to a sunset skyline",
      image_urls: ["https://v3.fal.media/files/original.jpg"],
      aspect_ratio: "4:5",
      resolution: "2K",
    });

    const fresh = Nb3RequestSchema.parse({ prompt: "Fresh poster" });
    expect(falNb3Endpoint(fresh)).toBe(NB3_FAL_ENDPOINT);
    expect(toFalNb3Input(fresh)).not.toHaveProperty("image_urls");
  });

  it("submits fal edit jobs to google/nano-banana-3/edit and polls the app root", async () => {
    const urls: string[] = [];
    const mockFetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      urls.push(url);
      if (url.endsWith("/google/nano-banana-3/edit")) {
        return new Response(JSON.stringify({ request_id: "req-edit-123456" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.endsWith("/status")) {
        return new Response(JSON.stringify({ status: "COMPLETED" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(
        JSON.stringify({ images: [{ url: "https://v3.fal.media/files/edited.jpg", content_type: "image/jpeg" }] }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });

    const res = await invokeNanoBanana3Fal(
      {
        prompt: "Make the lighting warmer",
        referenceImageUrls: ["https://v3.fal.media/files/source.png"],
      },
      { apiKey: "fal-test", fetchImpl: mockFetch as unknown as typeof fetch, sleep: async () => {} },
    );

    expect(urls[0]).toBe("https://queue.fal.run/google/nano-banana-3/edit");
    expect(urls[1]).toBe("https://queue.fal.run/google/nano-banana-3/requests/req-edit-123456/status");
    expect(res.outputs[0]?.url).toBe("https://v3.fal.media/files/edited.jpg");
  });

  it("accepts base64 image data URIs directly in referenceImageUrls for fal.ai edit fallback", () => {
    const req = Nb3RequestSchema.parse({
      prompt: "Female influencer holding this product jar in natural daylight",
      referenceImageUrls: ["data:image/jpeg;base64,/9j/4AAQ"],
    });
    expect(falNb3Endpoint(req)).toBe(NB3_FAL_EDIT_ENDPOINT);
    expect(toFalNb3Input(req)).toMatchObject({
      image_urls: ["data:image/jpeg;base64,/9j/4AAQ"],
    });
  });

  it("includes referenceImages and previousInteractionId in Google Interactions payloads", () => {
    const req = Nb3RequestSchema.parse({
      prompt: "Swap jacket color to navy",
      previousInteractionId: "int_abc123",
      referenceImages: [{ mimeType: "image/png", data: "AAAA" }],
    });
    const body = toGoogleInteraction(req);
    expect(body.previous_interaction_id).toBe("int_abc123");
    expect(body.input).toEqual([
      { type: "image", mime_type: "image/png", data: "AAAA" },
      { type: "text", text: "Swap jacket color to navy" },
    ]);
  });
});
