// Upstream cost -> micro-credits (1 credit ~ $0.045, 1 credit = 1,000 micro), spec §6 and §8.
// Used to meter what a wrapper run actually consumed before settling its reservation.

export const USD_PER_CREDIT = 0.045;
const toMicro = (usd: number) => Math.ceil((usd / USD_PER_CREDIT) * 1000);

/** Nano Banana 3, Google Standard list price per image. */
export const NB3_USD = { "1K": 0.0336, "2K": 0.0504, "4K": 0.1134, "8K": 0.3402 } as const;
/** HappyWan Standard per output second. */
export const HAPPYWAN_USD_PER_SEC = { "480p": 0.05, "720p": 0.1, "1080p": 0.2 } as const;
/** Gemini 4 critique of one image / one 15 s video at list price. */
export const CRITIC_USD = {
  "gemini-4-hydrogen": { image: 0.00825, video15s: 0.018 },
  "gemini-4-neon": { image: 0.0165, video15s: 0.036 },
} as const;

export function nb3Micro(size: string): number {
  return toMicro(NB3_USD[size as keyof typeof NB3_USD] ?? NB3_USD["8K"]);
}

export function happyWanMicro(resolution: string, billableSeconds: number): number {
  const rate = HAPPYWAN_USD_PER_SEC[resolution as keyof typeof HAPPYWAN_USD_PER_SEC] ?? HAPPYWAN_USD_PER_SEC["1080p"];
  return toMicro(rate * Math.max(0, billableSeconds));
}

export function criticMicro(model: keyof typeof CRITIC_USD, kind: "image" | "video", videoSec = 15): number {
  const c = CRITIC_USD[model];
  return toMicro(kind === "image" ? c.image : (c.video15s * videoSec) / 15);
}
