import { z } from "zod";

// Flat critique rubric for the Gemini 4 critic (spec §6, stage 3). Kept flat with no numeric
// min/max or array bounds in the JSON Schema sent to Gemini (those trigger 400 grammar errors);
// ranges are enforced here after parsing instead.

const score = z.number();

export const MediaCritiqueSchema = z.object({
  overallScore: score,
  realismScore: score,
  brandFidelityScore: score,
  socialHookScore: score,
  safeZoneScore: score,
  audioSyncScore: score.nullable(),
  criticalDefects: z.array(z.string()),
  verdict: z.enum(["APPROVE", "TARGETED_EDIT", "REGENERATE"]),
  editInstruction: z.string(),
  revisedPrompt: z.string(),
  reasoningSummary: z.string(),
});
export type MediaCritique = z.infer<typeof MediaCritiqueSchema>;

/** JSON Schema handed to Gemini as response_format.schema. */
export const MEDIA_CRITIQUE_JSON_SCHEMA = z.toJSONSchema(MediaCritiqueSchema, { target: "draft-7" });

const clamp = (n: number) => Math.min(100, Math.max(0, Math.round(Number.isFinite(n) ? n : 0)));

/** Pillar weights. Audio only counts for video; its weight moves to realism for stills. */
export const PILLAR_WEIGHTS = { realism: 0.3, brand: 0.2, hook: 0.2, safeZone: 0.15, audio: 0.15 } as const;

/**
 * Recomputes the weighted score from the pillars instead of trusting the critic's own
 * overallScore (VLM judges are poorly calibrated holistically).
 */
export function weightedScore(c: MediaCritique): number {
  const audio = c.audioSyncScore;
  const realismWeight = audio === null ? PILLAR_WEIGHTS.realism + PILLAR_WEIGHTS.audio : PILLAR_WEIGHTS.realism;
  const total =
    clamp(c.realismScore) * realismWeight +
    clamp(c.brandFidelityScore) * PILLAR_WEIGHTS.brand +
    clamp(c.socialHookScore) * PILLAR_WEIGHTS.hook +
    clamp(c.safeZoneScore) * PILLAR_WEIGHTS.safeZone +
    (audio === null ? 0 : clamp(audio) * PILLAR_WEIGHTS.audio);
  return clamp(total);
}

/** Parses and normalizes critic output (clamps scores, de-duplicates defects). */
export function parseCritique(raw: unknown): MediaCritique {
  const c = MediaCritiqueSchema.parse(typeof raw === "string" ? JSON.parse(raw) : raw);
  return {
    ...c,
    overallScore: clamp(c.overallScore),
    realismScore: clamp(c.realismScore),
    brandFidelityScore: clamp(c.brandFidelityScore),
    socialHookScore: clamp(c.socialHookScore),
    safeZoneScore: clamp(c.safeZoneScore),
    audioSyncScore: c.audioSyncScore === null ? null : clamp(c.audioSyncScore),
    criticalDefects: [...new Set(c.criticalDefects.map((d) => d.trim()).filter(Boolean))].slice(0, 20),
  };
}

export interface RubricContext {
  assetKind: "image" | "carousel_slide" | "video";
  platformLabel: string;
  aspectRatio: string;
  brandHexes?: string[];
  /** Ground-truth metrics from sharp/ffprobe, fed in to curb VLM hallucination. */
  telemetry?: Record<string, unknown>;
  userBrief: string;
}

export function buildRubricPrompt(ctx: RubricContext): string {
  const lines = [
    `You are a strict social-media creative QA critic. Grade this ${ctx.assetKind.replace("_", " ")} for ${ctx.platformLabel} (${ctx.aspectRatio}).`,
    `Brief: ${ctx.userBrief}`,
    ctx.brandHexes?.length ? `Brand palette: ${ctx.brandHexes.join(", ")}.` : "No brand palette was given.",
    "Score each pillar 0-100: realismScore (anatomy, lighting, artifacts, temporal stability), brandFidelityScore,",
    "socialHookScore (scroll-stop contrast, hierarchy), safeZoneScore (IG 3:4 grid crop; 9:16 top 14% / bottom 35% UI),",
    ctx.assetKind === "video" ? "audioSyncScore (lip sync, foley timing, beat cuts)." : "audioSyncScore must be null for stills.",
    "List concrete criticalDefects (e.g. garbled_text, anatomy_hand, safe_zone_overlap).",
    "verdict: APPROVE only if there are no critical defects; TARGETED_EDIT for local fixes (give a surgical editInstruction);",
    "REGENERATE for composition-level failures (give a full revisedPrompt). reasoningSummary: 1-2 sentences.",
  ];
  if (ctx.telemetry) lines.push(`Measured facts (trust these over your own estimate): ${JSON.stringify(ctx.telemetry)}`);
  return lines.join("\n");
}
