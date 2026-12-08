// Functional behaviour of the micro-credit ledger, against a real local Postgres.
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import {
  grantCredits,
  reserveCredits,
  settleReservation,
  releaseReservation,
  getBalance,
  InsufficientCreditsError,
  IdempotencyConflictError,
} from "../src/lib/billing/ledger";
import { assertLedgerInvariants, makePool, resetLedger } from "./helpers/ledger-db";

const pool = makePool(20);
const ORG = "org_test";

beforeEach(() => resetLedger(pool));
afterAll(() => pool.end());

describe("micro-credit ledger", () => {
  it("grant is idempotent (duplicate Stripe webhook is a no-op)", async () => {
    expect((await grantCredits(ORG, 25_000, "evt_1", undefined, pool)).applied).toBe(true);
    expect((await grantCredits(ORG, 25_000, "evt_1", undefined, pool)).applied).toBe(false);
    expect(await getBalance(ORG, pool)).toEqual({ availableMicro: 25_000, heldMicro: 0 });
  });

  it("grant idempotency is scoped per organization", async () => {
    expect((await grantCredits("org_a", 1_000, "evt_shared", undefined, pool)).applied).toBe(true);
    expect((await grantCredits("org_b", 1_000, "evt_shared", undefined, pool)).applied).toBe(true);
    expect((await getBalance("org_b", pool)).availableMicro).toBe(1_000);
  });

  it("reserve -> settle refunds the unused part; replays are no-ops", async () => {
    await grantCredits(ORG, 100_000, "g", undefined, pool);
    const { reservationId } = await reserveCredits(ORG, 40_000, "job_1", pool);
    expect((await reserveCredits(ORG, 40_000, "job_1", pool)).replayed).toBe(true);
    expect(await getBalance(ORG, pool)).toEqual({ availableMicro: 60_000, heldMicro: 40_000 });
    expect((await settleReservation(reservationId, 15_500, pool)).chargedMicro).toBe(15_500);
    expect((await settleReservation(reservationId, 15_500, pool)).applied).toBe(false);
    expect(await getBalance(ORG, pool)).toEqual({ availableMicro: 84_500, heldMicro: 0 });
    await assertLedgerInvariants(pool, ORG);
  });

  it("replaying a settled reservation's key reports SETTLED and moves no credits", async () => {
    await grantCredits(ORG, 10_000, "g", undefined, pool);
    const first = await reserveCredits(ORG, 4_000, "job", pool);
    await settleReservation(first.reservationId, 1_000, pool);
    const replay = await reserveCredits(ORG, 4_000, "job", pool);
    expect(replay).toEqual({ reservationId: first.reservationId, replayed: true, status: "SETTLED" });
    expect(await getBalance(ORG, pool)).toEqual({ availableMicro: 9_000, heldMicro: 0 });
  });

  it("rejects reusing an idempotency key with a different amount", async () => {
    await grantCredits(ORG, 10_000, "g", undefined, pool);
    await reserveCredits(ORG, 1_000, "job", pool);
    await expect(reserveCredits(ORG, 2_000, "job", pool)).rejects.toBeInstanceOf(IdempotencyConflictError);
    expect(await getBalance(ORG, pool)).toEqual({ availableMicro: 9_000, heldMicro: 1_000 });
  });

  it("settle is capped at the reservation ceiling and records the requested amount", async () => {
    await grantCredits(ORG, 10_000, "g", undefined, pool);
    const { reservationId } = await reserveCredits(ORG, 5_000, "job", pool);
    expect((await settleReservation(reservationId, 9_999, pool)).chargedMicro).toBe(5_000);
    expect(await getBalance(ORG, pool)).toEqual({ availableMicro: 5_000, heldMicro: 0 });
    const { rows } = await pool.query(`SELECT metadata FROM credit_ledger_entries WHERE entry_type='SETTLE'`);
    expect(rows[0].metadata).toEqual({ chargedMicro: 5_000, requestedMicro: 9_999 });
  });

  it("release restores 100% and cannot be followed by settle", async () => {
    await grantCredits(ORG, 10_000, "g", undefined, pool);
    const { reservationId } = await reserveCredits(ORG, 7_000, "job", pool);
    await releaseReservation(reservationId, pool);
    expect((await settleReservation(reservationId, 7_000, pool)).applied).toBe(false);
    expect(await getBalance(ORG, pool)).toEqual({ availableMicro: 10_000, heldMicro: 0 });
    await assertLedgerInvariants(pool, ORG);
  });

  it("rejects reservations beyond the balance", async () => {
    await grantCredits(ORG, 1_000, "g", undefined, pool);
    await expect(reserveCredits(ORG, 1_001, "job", pool)).rejects.toBeInstanceOf(InsufficientCreditsError);
    expect(await getBalance(ORG, pool)).toEqual({ availableMicro: 1_000, heldMicro: 0 });
  });

  it("rejects zero, negative, fractional, NaN and unsafe amounts before touching the database", async () => {
    for (const bad of [0, -1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1]) {
      await expect(reserveCredits(ORG, bad, `k${bad}`, pool)).rejects.toThrow(/safe integer/);
      await expect(grantCredits(ORG, bad, `g${bad}`, undefined, pool)).rejects.toThrow(/safe integer/);
    }
    await expect(settleReservation("any", -1, pool)).rejects.toThrow(/safe integer/);
    const { rows } = await pool.query(`SELECT COUNT(*)::int n FROM credit_ledger_entries`);
    expect(rows[0].n).toBe(0);
  });

  it("settling or releasing an unknown reservation throws", async () => {
    await expect(settleReservation("missing", 1, pool)).rejects.toThrow(/Unknown reservation/);
    await expect(releaseReservation("missing", pool)).rejects.toThrow(/Unknown reservation/);
  });
});
