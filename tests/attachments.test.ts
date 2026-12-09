import { describe, expect, it } from "vitest";
import { formatBytes, isAcceptedMediaType, toFileUIParts, type PromptAttachment } from "@/lib/chat/attachments";
import { compactMessagesForRequest } from "@/lib/chat/payload";
import type { JockaiUIMessage } from "@/types/chat";

describe("prompt attachment helpers", () => {
  it("accepts supported image and video MIME types and rejects unsupported ones", () => {
    expect(isAcceptedMediaType("image/png")).toBe("image");
    expect(isAcceptedMediaType("image/jpeg")).toBe("image");
    expect(isAcceptedMediaType("image/webp")).toBe("image");
    expect(isAcceptedMediaType("video/mp4")).toBe("video");
    expect(isAcceptedMediaType("video/quicktime")).toBe("video");
    expect(isAcceptedMediaType("video/webm")).toBe("video");
    expect(isAcceptedMediaType("application/pdf")).toBeNull();
    expect(isAcceptedMediaType("text/plain")).toBeNull();
  });

  it("converts PromptAttachments into AI SDK FileUIPart entries", () => {
    const items: PromptAttachment[] = [
      {
        id: "att_1",
        kind: "image",
        name: "hero.png",
        mediaType: "image/png",
        url: "data:image/png;base64,AAAA",
        source: "upload",
      },
      {
        id: "att_2",
        kind: "video",
        name: "clip.mp4",
        mediaType: "video/mp4",
        url: "https://v3.fal.media/files/clip.mp4",
        source: "generated",
      },
    ];
    expect(toFileUIParts(items)).toEqual([
      { type: "file", mediaType: "image/png", filename: "hero.png", url: "data:image/png;base64,AAAA" },
      { type: "file", mediaType: "video/mp4", filename: "clip.mp4", url: "https://v3.fal.media/files/clip.mp4" },
    ]);
  });

  it("formats byte sizes cleanly", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(2048)).toBe("2 KB");
    expect(formatBytes(2.5 * 1024 * 1024)).toBe("2.5 MB");
  });

  it("preserves active-turn inline file attachments while compacting earlier turns", () => {
    const messages: JockaiUIMessage[] = [
      {
        id: "m1",
        role: "user",
        parts: [
          { type: "file", mediaType: "image/png", filename: "old.png", url: "data:image/png;base64,OLD" },
          { type: "text", text: "First prompt" },
        ],
      },
      {
        id: "m2",
        role: "assistant",
        parts: [{ type: "text", text: "Done" }],
      },
      {
        id: "m3",
        role: "user",
        parts: [
          { type: "file", mediaType: "image/jpeg", filename: "new.jpg", url: "data:image/jpeg;base64,NEW" },
          { type: "text", text: "Modify this one" },
        ],
      },
    ];

    const compacted = compactMessagesForRequest(messages);
    expect(compacted[0].parts[0]).toEqual({
      type: "text",
      text: "[Previously attached image/png: old.png]",
    });
    expect(compacted[2].parts[0]).toEqual({
      type: "file",
      mediaType: "image/jpeg",
      filename: "new.jpg",
      url: "data:image/jpeg;base64,NEW",
    });
  });
});
