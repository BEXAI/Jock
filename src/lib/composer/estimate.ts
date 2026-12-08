// Live Credit Estimator for the composer badge (spec §4).
//
// This is a client-side ESTIMATE, not a price. The server computes the real worst-case
// reservation when the job starts; credits are reserved, then settled to actual usage.
//
// Calibration: the coefficients reproduce the three anchors in spec §4 under Perfection Loop:
//   2K image ≈ 9 cr · 7-slide 2K carousel ≈ 61 cr (7 × 8 + 5 deck critique) · 15 s 1080p Reel ≈ 288 cr.
// Resolution ratios follow the spec §7 list prices: NB3 $0.0336 1K / $0.0504 2K / $0.1134 4K
// (8K is unpriced in the spec: extrapolated at 2× 4K), HappyWan $0.05/s 480p vs $0.20/s 1080p
// (720p is unpriced: interpolated at half of 1080p). Polish-mode and worst-case multipliers are
// placeholders until the server's pricing table exists. Keep them in sync with it then.
import { PLATFORM_SPECS, type ImageResolution, type PolishMode, type VideoResolution } from "./options";
import { resolveComposer } from "./constraints";
import type { ComposerControlState } from "./schema";

const IMAGE_RES_RATIO: Record<ImageResolution, number> = { "1K": 0.0336 / 0.0504, "2K": 1, "4K": 0.1134 / 0.0504, "8K": (2 * 0.1134) / 0.0504 };
const VIDEO_RES_RATIO: Record<VideoResolution, number> = { "480p": 0.25, "720p": 0.5, "1080p": 1 };

const IMAGE_2K_CREDITS = 9;
const CAROUSEL_SLIDE_2K_CREDITS = 8;
const CAROUSEL_DECK_OVERHEAD_CREDITS = 5;
const VIDEO_1080P_CREDITS_PER_SEC = 288 / 15;

/** Expected-cost multiplier and reservation (worst-case) multiplier per polish mode. */
const POLISH: Record<PolishMode, { expected: number; worst: number }> = {
  fast_draft: { expected: 0.5, worst: 0.75 },
  perfection_loop: { expected: 1, worst: 1.6 },
  max_studio: { expected: 1.8, worst: 2.5 },
};

const AUTO_DURATION_EXPECTED_SEC = 15;
const AUTO_DURATION_MAX_SEC = 45;

export interface CreditEstimate {
  expected: number;
  worstCase: number;
  /** Short human description of what was priced, e.g. "7 slides · 2K". */
  basis: string;
  /** True when the estimate rests on a guess (Auto platform + Auto model, or a multi-platform pack). */
  approximate: boolean;
  batchDiscount: boolean;
}

function imageCost(res: ImageResolution) {
  return IMAGE_2K_CREDITS * IMAGE_RES_RATIO[res];
}
function carouselCost(slides: number, res: ImageResolution) {
  return slides * CAROUSEL_SLIDE_2K_CREDITS * IMAGE_RES_RATIO[res] + CAROUSEL_DECK_OVERHEAD_CREDITS;
}
function videoCost(seconds: number, res: VideoResolution) {
  return seconds * VIDEO_1080P_CREDITS_PER_SEC * VIDEO_RES_RATIO[res];
}

export function estimateCredits(state: ComposerControlState): CreditEstimate {
  const r = resolveComposer(state);
  const polish = POLISH[state.polish];
  const maxSec = Math.min(AUTO_DURATION_MAX_SEC, PLATFORM_SPECS[state.platform].maxDurationSec ?? AUTO_DURATION_MAX_SEC);
  const expectedSec = state.durationSec === -1 ? Math.min(AUTO_DURATION_EXPECTED_SEC, maxSec) : state.durationSec;
  const worstSec = state.durationSec === -1 ? maxSec : state.durationSec;
  const batch = state.publish === "fill_monthly" && (r.kind === "image" || r.kind === "carousel");
  const batchFactor = batch ? 0.5 : 1;

  let expectedBase: number;
  let worstBase: number;
  let basis: string;
  switch (r.kind) {
    case "image":
      expectedBase = worstBase = imageCost(state.imageResolution);
      basis = `1 image · ${state.imageResolution}`;
      break;
    case "carousel":
      expectedBase = worstBase = carouselCost(r.slides, state.imageResolution);
      basis = `${r.slides} slides · ${state.imageResolution}`;
      break;
    case "video":
      expectedBase = videoCost(expectedSec, state.videoResolution);
      worstBase = videoCost(worstSec, state.videoResolution);
      basis = `${state.durationSec === -1 ? `~${expectedSec}` : expectedSec} s · ${state.videoResolution}`;
      break;
    case "pack":
      expectedBase = imageCost(state.imageResolution) + videoCost(expectedSec, state.videoResolution);
      worstBase = imageCost(state.imageResolution) + videoCost(worstSec, state.videoResolution);
      basis = `image + ${expectedSec} s video`;
      break;
  }

  const expected = Math.ceil(expectedBase * polish.expected * batchFactor - 1e-9);
  const worstCase = Math.max(expected, Math.ceil(worstBase * polish.worst * batchFactor - 1e-9));
  return {
    expected,
    worstCase,
    basis,
    approximate: r.kindInferred || r.kind === "pack",
    batchDiscount: batch,
  };
}
