// Wiring shared by the wrapper tasks: storage, progress, cancellation, settlement.
import { logger } from "@trigger.dev/sdk";
import { releaseReservation, settleReservation } from "../src/lib/billing/ledger";
import { mediaKey, putMedia } from "../src/lib/storage/r2";
import { wrapperControlInput, wrapperProgressStream, type WrapperProgress } from "../src/lib/wrapper/streams";
import type { LoopResult, Media } from "../src/lib/wrapper/loops";

export interface WrapperJobPayload {
  jobId: string;
  orgId: string;
  reservationId: string;
  /** Held micro-credits for this job (the hard ceiling). */
  budgetMicro: number;
  prompt: string;
  polish: "fast_draft" | "perfection_loop" | "max_studio";
}

const EXT: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "video/mp4": "mp4" };

export function storeFor(p: WrapperJobPayload) {
  return (media: Media, name: string) =>
    putMedia(mediaKey(p.orgId, p.jobId, `${name}.${EXT[media.mimeType] ?? "bin"}`), media.bytes, media.mimeType);
}

export async function emit(part: WrapperProgress) {
  await wrapperProgressStream.append(part);
}

export function isCancelled(): boolean {
  return wrapperControlInput.peek()?.action === "stop";
}

/** Settles what was consumed (capped at the hold) or releases everything on failure. */
export async function settle(p: WrapperJobPayload, result: LoopResult | null, error?: unknown) {
  if (result) {
    const charged = Math.min(Math.max(result.spentMicroCredits, 0), p.budgetMicro);
    if (charged > 0) await settleReservation(p.reservationId, charged);
    else await releaseReservation(p.reservationId);
    return;
  }
  logger.error("wrapper failed; releasing reservation", { jobId: p.jobId, error: String(error) });
  await releaseReservation(p.reservationId);
  await emit({ type: "failed", error: "Generation failed. Your credits were not charged." });
}

export async function fetchBytes(url: string): Promise<Media> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Download failed: HTTP ${res.status}`);
  return { bytes: new Uint8Array(await res.arrayBuffer()), mimeType: res.headers.get("content-type") ?? "application/octet-stream" };
}
