// Deterministic platform transforms (spec §6 stage 5): FFmpeg args for social-ready MP4 and
// sharp export to sRGB JPEG under a byte budget. Pure argument builders + small sharp helpers.

export interface SocialVideoTarget {
  width: number;
  height: number;
  fps?: number;
  /** Target integrated loudness. Social platforms normalize to about -14 LUFS. */
  lufs?: number;
}

/**
 * H.264 High, yuv420p, closed GOP (2 s), progressive, moov-at-front, AAC-LC 48 kHz,
 * EBU R128 loudnorm. Letterboxes instead of stretching when the source aspect differs.
 */
export function socialMp4Args(input: string, output: string, t: SocialVideoTarget): string[] {
  const fps = t.fps ?? 30;
  const lufs = t.lufs ?? -14;
  const vf = [
    `scale=${t.width}:${t.height}:force_original_aspect_ratio=decrease`,
    `pad=${t.width}:${t.height}:(ow-iw)/2:(oh-ih)/2:color=black`,
    "setsar=1",
    `fps=${fps}`,
    "format=yuv420p",
  ].join(",");
  return [
    "-y",
    "-i", input,
    "-vf", vf,
    "-c:v", "libx264",
    "-profile:v", "high",
    "-preset", "medium",
    "-crf", "20",
    "-g", String(fps * 2),
    "-keyint_min", String(fps * 2),
    "-sc_threshold", "0",
    "-flags", "+cgop",
    "-pix_fmt", "yuv420p",
    "-af", `loudnorm=I=${lufs}:TP=-1.5:LRA=11`,
    "-c:a", "aac",
    "-b:a", "192k",
    "-ar", "48000",
    "-movflags", "+faststart",
    output,
  ];
}

/** ffmpeg concat (stream copy) for HappyWan `extend`, which returns only the new segment. */
export function concatArgs(listFile: string, output: string): string[] {
  return ["-y", "-f", "concat", "-safe", "0", "-i", listFile, "-c", "copy", "-movflags", "+faststart", output];
}

export function concatListFile(paths: string[]): string {
  return paths.map((p) => `file '${p.replace(/'/g, "'\\''")}'`).join("\n") + "\n";
}

export interface ProbeSummary {
  durationSec: number;
  width: number | null;
  height: number | null;
  fps: number | null;
  videoCodec: string | null;
  audioCodec: string | null;
}

/** Summarizes `ffprobe -v error -print_format json -show_streams -show_format` output. */
export function summarizeProbe(json: unknown): ProbeSummary {
  const j = json as {
    format?: { duration?: string };
    streams?: Array<{ codec_type?: string; codec_name?: string; width?: number; height?: number; avg_frame_rate?: string }>;
  };
  const v = j.streams?.find((s) => s.codec_type === "video");
  const a = j.streams?.find((s) => s.codec_type === "audio");
  let fps: number | null = null;
  if (v?.avg_frame_rate && v.avg_frame_rate.includes("/")) {
    const [n, d] = v.avg_frame_rate.split("/").map(Number);
    fps = d ? Math.round((n / d) * 100) / 100 : null;
  }
  return {
    durationSec: Number(j.format?.duration ?? 0) || 0,
    width: v?.width ?? null,
    height: v?.height ?? null,
    fps,
    videoCodec: v?.codec_name ?? null,
    audioCodec: a?.codec_name ?? null,
  };
}

/** IG limit is 8 MB; aim a little under it. */
export const IG_JPEG_MAX_BYTES = 7.5 * 1024 * 1024;

/**
 * Exports an image as a progressive sRGB JPEG at exactly width x height (cover crop), with alpha
 * flattened onto `background`, stepping quality down until it fits under maxBytes.
 */
export async function exportSocialJpeg(
  input: Uint8Array,
  opts: { width: number; height: number; maxBytes?: number; background?: string },
): Promise<{ bytes: Buffer; quality: number }> {
  const sharp = (await import("sharp")).default;
  const maxBytes = opts.maxBytes ?? IG_JPEG_MAX_BYTES;
  for (const quality of [92, 86, 80, 72, 64, 56]) {
    const bytes = await sharp(input)
      .rotate()
      .resize(opts.width, opts.height, { fit: "cover", position: "attention" })
      .flatten({ background: opts.background ?? "#ffffff" })
      .toColorspace("srgb")
      .withMetadata({ icc: "srgb" })
      .jpeg({ quality, progressive: true, mozjpeg: true, chromaSubsampling: "4:2:0" })
      .toBuffer();
    if (bytes.byteLength <= maxBytes) return { bytes, quality };
  }
  throw new Error(`Couldn't fit the image under ${maxBytes} bytes.`);
}

/** Zero-cost telemetry for the critic: dimensions, aspect delta, luminance stats. */
export async function imageTelemetry(input: Uint8Array, targetAspect?: number) {
  const sharp = (await import("sharp")).default;
  const img = sharp(input);
  const meta = await img.metadata();
  const stats = await img.stats();
  const w = meta.width ?? 0;
  const h = meta.height ?? 0;
  const luminance = stats.channels.slice(0, 3).reduce((s, c, i) => s + c.mean * [0.2126, 0.7152, 0.0722][i], 0);
  return {
    width: w,
    height: h,
    format: meta.format ?? null,
    hasAlpha: Boolean(meta.hasAlpha),
    aspectDelta: targetAspect && h ? Math.round(Math.abs(w / h - targetAspect) * 1000) / 1000 : null,
    meanLuminance: Math.round(luminance),
    contrast: Math.round(stats.channels.slice(0, 3).reduce((s, c) => s + c.stdev, 0) / 3),
    bytes: input.byteLength,
  };
}
