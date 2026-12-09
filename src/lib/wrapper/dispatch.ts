import "server-only";
import type { JockaiDataParts } from "@/types/chat";

// Starts a durable wrapper run from a chat tool call (spec §2): reserve worst-case credits,
// trigger the Trigger.dev task with a deterministic idempotency key, and hand back the
// `data-job-handle` part the chat streams to the browser. Off until Trigger.dev and the
// database are configured; callers fall back to the inline generator.

export function durableJobsConfigured(): boolean {
  return Boolean(process.env.TRIGGER_SECRET_KEY && process.env.DATABASE_URL);
}

export interface DispatchDeps {
  reserve: (orgId: string, micro: number, idempotencyKey: string) => Promise<{ reservationId: string }>;
  release: (reservationId: string) => Promise<unknown>;
  trigger: (
    taskId: string,
    payload: Record<string, unknown>,
    opts: { idempotencyKey: string; tags: string[] },
  ) => Promise<{ id: string; publicAccessToken: string }>;
}

export async function defaultDispatchDeps(): Promise<DispatchDeps> {
  const [{ reserveCredits, releaseReservation }, { tasks }] = await Promise.all([
    import("@/lib/billing/ledger"),
    import("@trigger.dev/sdk"),
  ]);
  return {
    reserve: (orgId, micro, key) => reserveCredits(orgId, micro, key),
    release: (id) => releaseReservation(id),
    trigger: async (taskId, payload, opts) => {
      const handle = await tasks.trigger(taskId, payload, opts);
      return { id: handle.id, publicAccessToken: handle.publicAccessToken };
    },
  };
}

export interface DispatchInput {
  taskId: "image-perfection-loop" | "video-perfection-loop";
  orgId: string;
  jobId: string;
  assetType: JockaiDataParts["job-handle"]["assetType"];
  estimatedCredits: number;
  worstCaseCredits: number;
  /** Task payload minus the fields dispatch fills in. */
  payload: Record<string, unknown>;
}

export async function dispatchWrapperJob(input: DispatchInput, deps: DispatchDeps): Promise<JockaiDataParts["job-handle"]> {
  const budgetMicro = Math.ceil(input.worstCaseCredits) * 1000;
  const idempotencyKey = `job:${input.jobId}`;
  const { reservationId } = await deps.reserve(input.orgId, budgetMicro, idempotencyKey);
  try {
    const run = await deps.trigger(
      input.taskId,
      { ...input.payload, jobId: input.jobId, orgId: input.orgId, reservationId, budgetMicro },
      { idempotencyKey, tags: [`org:${input.orgId}`, `job:${input.jobId}`, input.assetType] },
    );
    return {
      jobId: input.jobId,
      runId: run.id,
      publicAccessToken: run.publicAccessToken,
      assetType: input.assetType,
      estimatedCredits: input.estimatedCredits,
      reservedCredits: Math.ceil(input.worstCaseCredits),
    };
  } catch (err) {
    // Never leave credits held for a run that didn't start.
    await deps.release(reservationId);
    throw err;
  }
}
