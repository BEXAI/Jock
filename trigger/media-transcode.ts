// media-transcode: FFmpeg social MP4 (H.264 High, faststart, AAC 48 kHz, -14 LUFS) -> R2.
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { task } from "@trigger.dev/sdk";
import { socialMp4Args } from "../src/lib/media/transcode";
import { mediaKey, putMedia } from "../src/lib/storage/r2";
import { transcodeQueue } from "./queues";
import { fetchBytes } from "./shared";

const run = promisify(execFile);

export const mediaTranscode = task({
  id: "media-transcode",
  queue: transcodeQueue,
  machine: "medium-2x",
  run: async (p: { orgId: string; jobId: string; sourceUrl: string; width: number; height: number; name?: string }) => {
    const dir = await mkdtemp(path.join(tmpdir(), "jockai-"));
    try {
      const src = await fetchBytes(p.sourceUrl);
      const input = path.join(dir, "in.mp4");
      const output = path.join(dir, "out.mp4");
      await writeFile(input, src.bytes);
      await run("ffmpeg", socialMp4Args(input, output, { width: p.width, height: p.height }), { maxBuffer: 16 * 1024 * 1024 });
      const bytes = await readFile(output);
      const url = await putMedia(mediaKey(p.orgId, p.jobId, `${p.name ?? "final"}.mp4`), bytes, "video/mp4");
      return { url, bytes: bytes.byteLength };
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
});
