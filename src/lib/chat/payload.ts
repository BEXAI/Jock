// Limits and compaction for /api/chat request bodies. Shared by the browser (compacts before sending)
// and the server (enforces the limits). Generated images are base64 data URLs: the model never needs
// them back, so they are stripped from history instead of being resent every turn.
import type { JockaiUIMessage } from "@/types/chat";

export const MAX_CHAT_BODY_BYTES = 1_000_000;
export const MAX_CHAT_MESSAGES = 80;
export const STRIPPED_IMAGE_URL = "about:blank#stripped";

export function compactMessagesForRequest(messages: JockaiUIMessage[]): JockaiUIMessage[] {
  return messages.slice(-MAX_CHAT_MESSAGES).map((message) => {
    if (!message.parts.some((part) => part.type === "data-generated-asset")) return message;
    return {
      ...message,
      parts: message.parts.map((part) =>
        part.type === "data-generated-asset"
          ? {
              ...part,
              data: {
                ...part.data,
                slides: part.data.slides.map((slide) =>
                  slide.imageUrl.startsWith("data:") ? { ...slide, imageUrl: STRIPPED_IMAGE_URL } : slide,
                ),
              },
            }
          : part,
      ),
    };
  });
}
