// Custom queues, declared up front (spec §1). Video renders are the expensive, slow lane.
import { queue } from "@trigger.dev/sdk";

export const imageQueue = queue({ name: "image-generation", concurrencyLimit: 10 });
export const videoQueue = queue({ name: "video-generation", concurrencyLimit: 3 });
export const transcodeQueue = queue({ name: "media-transcode", concurrencyLimit: 4 });
