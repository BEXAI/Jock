// Credit Balance Meter alert levels (spec §4): alerts at 50 / 80 / 100 % depletion.
export type MeterLevel = "ok" | "half" | "low" | "empty";

export function meterLevel(availableCredits: number, allowanceCredits: number): MeterLevel {
  if (availableCredits <= 0) return "empty";
  if (allowanceCredits <= 0) return "ok";
  const depleted = 1 - availableCredits / allowanceCredits;
  if (depleted >= 0.8) return "low";
  if (depleted >= 0.5) return "half";
  return "ok";
}
