// Trigger.dev v4 project config (spec §2, Phase 4). Deploy with `npx trigger.dev deploy` once
// TRIGGER_PROJECT_REF and TRIGGER_SECRET_KEY exist; the web app builds and runs without them.
import { ffmpeg } from "@trigger.dev/build/extensions/core";
import { defineConfig } from "@trigger.dev/sdk";

export default defineConfig({
  project: process.env.TRIGGER_PROJECT_REF ?? "proj_jockai_unset",
  dirs: ["./trigger"],
  runtime: "node",
  maxDuration: 3600,
  retries: {
    enabledInDev: false,
    default: { maxAttempts: 2, minTimeoutInMs: 2_000, maxTimeoutInMs: 30_000, factor: 2, randomize: true },
  },
  build: {
    extensions: [ffmpeg()],
    external: ["fluent-ffmpeg", "sharp"],
  },
});
