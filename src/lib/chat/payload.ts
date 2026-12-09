// Limits and compaction for /api/chat request bodies. Shared by the browser (compacts before sending)
// and the server (enforces the limits). Generated images are base64 data URLs: the model never needs
// them back, so they are stripped from history instead of being resent every turn.
import type { JockaiUIMessage } from "@/types/chat";

export const MAX_CHAT_BODY_BYTES = 8_000_000;
export const MAX_CHAT_MESSAGES = 80;
export const STRIPPED_IMAGE_URL = "about:blank#stripped";

export function compactMessagesForRequest(messages: JockaiUIMessage[]): JockaiUIMessage[] {
  const sliced = messages.slice(-MAX_CHAT_MESSAGES);
  const lastIdx = sliced.length - 1;

  return sliced.map((message, idx) => {
    const isLatestTurn = idx === lastIdx;
    const hasAsset = message.parts.some((part) => part.type === "data-generated-asset");
    const hasOldInlineFile =
      !isLatestTurn && message.parts.some((part) => part.type === "file" && part.url.startsWith("data:"));

    if (!hasAsset && !hasOldInlineFile) return message;

    return {
      ...message,
      parts: message.parts.map((part) => {
        if (part.type === "data-generated-asset") {
          return {
            ...part,
            data: {
              ...part.data,
              slides: part.data.slides.map((slide) =>
                slide.imageUrl.startsWith("data:") ? { ...slide, imageUrl: STRIPPED_IMAGE_URL } : slide,
              ),
            },
          };
        }
        // Keep active-turn attachments intact so the LLM receives them, but strip older
        // inline data: uploads so multi-turn chats don't re-upload megabytes every turn.
        if (!isLatestTurn && part.type === "file" && part.url.startsWith("data:")) {
          return {
            type: "text" as const,
            text: `[Previously attached ${part.mediaType}: ${part.filename ?? "asset"}]`,
          };
        }
        return part;
      }),
    };
  });
}
