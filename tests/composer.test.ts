// Composer rules (spec §4): schema shape, cross-field constraints and the credit estimator.
import { describe, expect, it } from "vitest";
import {
  ChatRequestExtrasSchema,
  ComposerControlStateSchema,
  DEFAULT_COMPOSER_STATE,
  type ComposerControlState,
} from "../src/lib/composer/schema";
import {
  applyComposerPatch,
  hasBlockingIssue,
  resolveComposer,
  validateComposer,
} from "../src/lib/composer/constraints";
import { estimateCredits } from "../src/lib/composer/estimate";
import { PLATFORM_FORMATS, PLATFORM_SPECS } from "../src/lib/composer/options";

const s = (patch: Partial<ComposerControlState>): ComposerControlState => ({ ...DEFAULT_COMPOSER_STATE, ...patch });
const ids = (state: ComposerControlState) => validateComposer(state).map((i) => i.id);
const issue = (state: ComposerControlState, id: string) => validateComposer(state).find((i) => i.id === id);

describe("ComposerControlStateSchema", () => {
  it("accepts the defaults and they raise no blocking issue", () => {
    expect(ComposerControlStateSchema.parse(DEFAULT_COMPOSER_STATE)).toEqual(DEFAULT_COMPOSER_STATE);
    expect(hasBlockingIssue(validateComposer(DEFAULT_COMPOSER_STATE))).toBe(false);
  });

  it("rejects unknown enum values, off-menu durations, bad slide counts and extra shapes", () => {
    for (const bad of [
      { platform: "myspace" },
      { durationSec: 20 },
      { slideCount: 0 },
      { slideCount: 36 },
      { slideCount: 2.5 },
      { aspect: "2:3" },
      { brandKitId: "" },
    ]) {
      expect(ComposerControlStateSchema.safeParse({ ...DEFAULT_COMPOSER_STATE, ...bad }).success, JSON.stringify(bad)).toBe(false);
    }
    expect(ChatRequestExtrasSchema.safeParse({}).success).toBe(false);
  });

  it("every platform's default aspect is one of its allowed aspects", () => {
    for (const p of PLATFORM_FORMATS) expect(PLATFORM_SPECS[p].allowedAspects).toContain(PLATFORM_SPECS[p].defaultAspect);
  });
});

describe("Meta Error 36003 (3:4 on Instagram API)", () => {
  it("IG Carousel + 3:4 warns immediately even while saving a draft (phase 2 gate)", () => {
    const i = issue(s({ platform: "ig_carousel_api", aspect: "3:4" }), "ig-3x4-error-36003");
    expect(i?.severity).toBe("warning");
    expect(i?.message).toMatch(/36003/);
    expect(i?.fixes.map((f) => f.label)).toEqual(["Use 4:5 (1080×1350)", "Manual Mobile Export Kit"]);
  });

  it("blocks 3:4 for every API publish action on IG API formats", () => {
    for (const publish of ["auto_slot", "exact_time", "fill_monthly", "publish_now"] as const) {
      for (const platform of ["ig_feed_post", "ig_carousel_api"] as const) {
        expect(issue(s({ platform, aspect: "3:4", publish }), "ig-3x4-error-36003")?.severity).toBe("error");
      }
    }
  });

  it("does not flag 3:4 on the manual Export Kit, and the fixes clear the error", () => {
    expect(ids(s({ platform: "ig_carousel_export", slideCount: 12, aspect: "3:4" }))).not.toContain("ig-3x4-error-36003");
    const bad = s({ platform: "ig_carousel_api", aspect: "3:4", publish: "auto_slot" });
    for (const fix of issue(bad, "ig-3x4-error-36003")!.fixes) {
      const fixed = applyComposerPatch(bad, fix.patch);
      expect(hasBlockingIssue(validateComposer(fixed)), fix.label).toBe(false);
    }
  });

  it("the Export Kit fix keeps the 3:4 ratio the user chose", () => {
    const bad = s({ platform: "ig_carousel_api", aspect: "3:4", publish: "auto_slot" });
    const kit = issue(bad, "ig-3x4-error-36003")!.fixes.find((f) => f.label === "Manual Mobile Export Kit")!;
    expect(applyComposerPatch(bad, kit.patch)).toMatchObject({ platform: "ig_carousel_export", aspect: "3:4", publish: "save_draft" });
  });
});

describe("cross-field constraints", () => {
  it("blocks image models on video formats and video models on still formats", () => {
    expect(issue(s({ platform: "ig_reel", model: "nb3_image" }), "model-image-for-video")?.severity).toBe("error");
    expect(issue(s({ platform: "ig_carousel_api", model: "happywan_standard" }), "model-video-for-still")?.severity).toBe("error");
    expect(ids(s({ platform: "ig_reel", model: "keyframe_to_video" }))).toEqual([]);
  });

  it("blocks unsupported aspect ratios per platform", () => {
    expect(issue(s({ platform: "ig_reel", aspect: "16:9" }), "aspect-not-allowed")?.fixes[0].patch).toEqual({ aspect: "9:16" });
    expect(ids(s({ platform: "x_post", aspect: "16:9" }))).toEqual([]);
  });

  it("caps API carousels at 10 slides and offers the Export Kit for 11–20", () => {
    const i = issue(s({ platform: "ig_carousel_api", slideCount: 14 }), "slide-count-range");
    expect(i?.message).toMatch(/2207028/);
    expect(i?.fixes[0].patch).toEqual({ platform: "ig_carousel_export", publish: "save_draft" });
    expect(ids(s({ platform: "tiktok_photo_carousel", slideCount: 35 }))).not.toContain("slide-count-range");
  });

  it("the Export Kit cannot be scheduled through the API", () => {
    expect(issue(s({ platform: "ig_carousel_export", slideCount: 15, publish: "publish_now" }), "export-kit-manual-only")?.severity).toBe("error");
    expect(ids(s({ platform: "ig_carousel_export", slideCount: 15, publish: "save_draft" }))).toEqual([]);
  });

  it("no menu duration exceeds any video platform's ceiling (the ceiling rule guards future options)", () => {
    for (const p of PLATFORM_FORMATS) {
      for (const durationSec of [-1, 5, 10, 15, 30, 45] as const) {
        expect(ids(s({ platform: p, model: "happywan_standard", durationSec }))).not.toContain("duration-over-platform-max");
      }
    }
    expect(PLATFORM_SPECS.youtube_short.maxDurationSec).toBe(180);
  });

  it("raises only non-blocking advice for 8K on Instagram, cutouts on Instagram, batch video and disclosure off", () => {
    const advice = validateComposer(s({ platform: "ig_feed_post", imageResolution: "8K", model: "nb3_cutout", aiDisclosure: false }));
    expect(advice.map((i) => i.id).sort()).toEqual(["ai-disclosure-off", "ig-alpha-flattened", "ig-resolution-waste"]);
    expect(hasBlockingIssue(advice)).toBe(false);
    expect(issue(s({ platform: "ig_reel", publish: "fill_monthly" }), "batch-discount-images-only")?.severity).toBe("info");
  });
});

describe("applyComposerPatch", () => {
  it("picking a platform re-locks aspect to Auto and clamps slides into range", () => {
    const next = applyComposerPatch(s({ aspect: "16:9", slideCount: 7 }), { platform: "ig_carousel_export" });
    expect(next).toMatchObject({ aspect: "auto", slideCount: 11 });
    expect(applyComposerPatch(next, { platform: "ig_carousel_api" }).slideCount).toBe(10);
  });

  it("leaves aspect and slides alone when the platform does not change", () => {
    const st = s({ platform: "ig_carousel_api", aspect: "1:1" });
    expect(applyComposerPatch(st, { hook: "contrarian" })).toEqual({ ...st, hook: "contrarian" });
  });
});

describe("resolveComposer", () => {
  it("routes Auto: stills to NB3, video to keyframe-first, pack to both", () => {
    expect(resolveComposer(s({ platform: "ig_feed_post" }))).toMatchObject({ kind: "image", pipeline: "nb3_image", aspect: "4:5" });
    expect(resolveComposer(s({ platform: "ig_reel" }))).toMatchObject({ kind: "video", pipeline: "keyframe_to_video", aspect: "9:16" });
    expect(resolveComposer(s({ platform: "multi_platform_pack" }))).toMatchObject({ kind: "pack", pipeline: "auto_pack" });
    expect(resolveComposer(DEFAULT_COMPOSER_STATE).kindInferred).toBe(true);
  });
});

describe("estimateCredits (calibrated to spec §4 anchors)", () => {
  it("reproduces ~9 cr 2K image, ~61 cr 7-slide carousel, ~288 cr 15 s 1080p Reel", () => {
    expect(estimateCredits(s({ platform: "ig_feed_post" })).expected).toBe(9);
    expect(estimateCredits(s({ platform: "ig_carousel_api", slideCount: 7 })).expected).toBe(61);
    expect(estimateCredits(s({ platform: "ig_reel", durationSec: 15 })).expected).toBe(288);
  });

  it("worst case is never below expected, and Perfection reserves more than it expects", () => {
    for (const platform of PLATFORM_FORMATS) {
      for (const polish of ["fast_draft", "perfection_loop", "max_studio"] as const) {
        const e = estimateCredits(s({ platform, polish, durationSec: -1 }));
        expect(e.worstCase).toBeGreaterThanOrEqual(e.expected);
        expect(e.expected).toBeGreaterThan(0);
      }
    }
    const e = estimateCredits(s({ platform: "ig_reel" }));
    expect(e.worstCase).toBeGreaterThan(e.expected);
  });

  it("is monotonic in resolution, slides, duration and polish", () => {
    const img = (["1K", "2K", "4K", "8K"] as const).map((imageResolution) => estimateCredits(s({ platform: "ig_feed_post", imageResolution })).expected);
    expect(img).toEqual([...img].sort((a, b) => a - b));
    expect(estimateCredits(s({ platform: "ig_carousel_api", slideCount: 10 })).expected).toBeGreaterThan(61);
    const vid = ([5, 10, 15, 30, 45] as const).map((durationSec) => estimateCredits(s({ platform: "tiktok_video", durationSec })).expected);
    expect(vid).toEqual([...vid].sort((a, b) => a - b));
    const pol = (["fast_draft", "perfection_loop", "max_studio"] as const).map((polish) => estimateCredits(s({ platform: "ig_feed_post", polish })).expected);
    expect(pol[0]).toBeLessThan(pol[1]);
    expect(pol[1]).toBeLessThan(pol[2]);
  });

  it("halves image decks under Fill Monthly Campaign but not video", () => {
    const deck = estimateCredits(s({ platform: "ig_carousel_api", publish: "fill_monthly" }));
    expect(deck.batchDiscount).toBe(true);
    expect(deck.expected).toBe(31);
    const reel = estimateCredits(s({ platform: "ig_reel", publish: "fill_monthly" }));
    expect(reel).toMatchObject({ batchDiscount: false, expected: 288 });
  });

  it("Auto duration reserves for the longest allowed clip and flags guesses as approximate", () => {
    const auto = estimateCredits(s({ platform: "ig_reel", durationSec: -1 }));
    expect(auto.expected).toBe(288);
    expect(auto.worstCase).toBe(Math.ceil(45 * (288 / 15) * 1.6));
    expect(estimateCredits(DEFAULT_COMPOSER_STATE).approximate).toBe(true);
    expect(estimateCredits(s({ platform: "ig_feed_post" })).approximate).toBe(false);
  });
});

describe("meterLevel", () => {
  it("alerts at 50, 80 and 100 % depletion", async () => {
    const { meterLevel } = await import("../src/lib/composer/meter");
    expect(meterLevel(100, 100)).toBe("ok");
    expect(meterLevel(51, 100)).toBe("ok");
    expect(meterLevel(50, 100)).toBe("half");
    expect(meterLevel(20, 100)).toBe("low");
    expect(meterLevel(0, 100)).toBe("empty");
    expect(meterLevel(-5, 0)).toBe("empty");
    expect(meterLevel(500, 100)).toBe("ok"); // top-ups can exceed the monthly allowance
  });
});
