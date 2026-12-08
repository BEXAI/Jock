// Test helpers for the micro-credit ledger. Every test runs against a real Postgres.
import pg from "pg";
import { expect } from "vitest";

export const TEST_DB_URL = process.env.TEST_DATABASE_URL ?? "postgres://localhost/jockai_test";

/** Each pool is an independent connection set, i.e. one simulated serverless instance. */
export function makePool(max = 20, options?: string): pg.Pool {
  return new pg.Pool({ connectionString: TEST_DB_URL, max, ...(options ? { options } : {}) });
}

export async function resetLedger(pool: pg.Pool) {
  await pool.query(`TRUNCATE credit_ledger_entries, credit_reservations, credit_accounts`);
}

/** Deterministic PRNG so a failing randomized run can be replayed from its seed. */
export function mulberry32(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface LedgerSnapshot {
  availableMicro: number;
  heldMicro: number;
  grantedMicro: number;
  chargedMicro: number;
  reservations: number;
}

/**
 * Asserts every ledger invariant for one organization straight from the tables:
 *  1. balances are non-negative
 *  2. sum(ledger deltas) == account balances
 *  3. held == sum(reserved) over HELD reservations
 *  4. conservation: granted == available + held + charged (settled)
 *  5. every reservation has exactly one RESERVE row; HELD ones no terminal row;
 *     SETTLED/RELEASED ones exactly one SETTLE/RELEASE row whose amounts match
 */
export async function assertLedgerInvariants(pool: pg.Pool, orgId: string): Promise<LedgerSnapshot> {
  const acct = await pool.query<{ a: string; h: string }>(
    `SELECT available_micro_credits a, held_micro_credits h FROM credit_accounts WHERE organization_id=$1`,
    [orgId],
  );
  const availableMicro = Number(acct.rows[0]?.a ?? 0);
  const heldMicro = Number(acct.rows[0]?.h ?? 0);
  expect(availableMicro, `${orgId} available >= 0`).toBeGreaterThanOrEqual(0);
  expect(heldMicro, `${orgId} held >= 0`).toBeGreaterThanOrEqual(0);

  const sums = await pool.query<{ a: string; h: string; g: string }>(
    `SELECT COALESCE(SUM(available_delta),0)::bigint a, COALESCE(SUM(held_delta),0)::bigint h,
            COALESCE(SUM(available_delta) FILTER (WHERE entry_type='GRANT'),0)::bigint g
       FROM credit_ledger_entries WHERE organization_id=$1`,
    [orgId],
  );
  expect({ a: Number(sums.rows[0].a), h: Number(sums.rows[0].h) }, `${orgId} ledger sums == balances`).toEqual({
    a: availableMicro,
    h: heldMicro,
  });
  const grantedMicro = Number(sums.rows[0].g);

  const res = await pool.query<{ held: string; charged: string; n: string }>(
    `SELECT COALESCE(SUM(reserved_micro_credits) FILTER (WHERE status='HELD'),0)::bigint held,
            COALESCE(SUM(settled_micro_credits) FILTER (WHERE status='SETTLED'),0)::bigint charged,
            COUNT(*)::bigint n
       FROM credit_reservations WHERE organization_id=$1`,
    [orgId],
  );
  const chargedMicro = Number(res.rows[0].charged);
  expect(Number(res.rows[0].held), `${orgId} held == sum(HELD reservations)`).toBe(heldMicro);
  expect(grantedMicro, `${orgId} granted == available + held + charged`).toBe(availableMicro + heldMicro + chargedMicro);

  const perRes = await pool.query<{
    id: string;
    status: string;
    reserved: string;
    settled: string | null;
    reserves: string;
    settles: string;
    releases: string;
    settle_avail: string | null;
    terminal_held: string | null;
  }>(
    `SELECT r.id, r.status, r.reserved_micro_credits reserved, r.settled_micro_credits settled,
            COUNT(e.id) FILTER (WHERE e.entry_type='RESERVE') reserves,
            COUNT(e.id) FILTER (WHERE e.entry_type='SETTLE') settles,
            COUNT(e.id) FILTER (WHERE e.entry_type='RELEASE') releases,
            SUM(e.available_delta) FILTER (WHERE e.entry_type='SETTLE') settle_avail,
            SUM(e.held_delta) FILTER (WHERE e.entry_type IN ('SETTLE','RELEASE')) terminal_held
       FROM credit_reservations r
       LEFT JOIN credit_ledger_entries e ON e.reference_id = r.id
      WHERE r.organization_id=$1
      GROUP BY r.id`,
    [orgId],
  );
  for (const r of perRes.rows) {
    const label = `reservation ${r.id} (${r.status})`;
    expect(Number(r.reserves), `${label}: one RESERVE row`).toBe(1);
    const expected = { HELD: [0, 0], SETTLED: [1, 0], RELEASED: [0, 1] }[r.status as "HELD" | "SETTLED" | "RELEASED"];
    expect([Number(r.settles), Number(r.releases)], `${label}: terminal rows`).toEqual(expected);
    if (r.status !== "HELD") expect(Number(r.terminal_held), `${label}: terminal row clears the hold`).toBe(-Number(r.reserved));
    if (r.status === "SETTLED") {
      expect(Number(r.settle_avail), `${label}: refund == reserved - charged`).toBe(Number(r.reserved) - Number(r.settled));
    }
  }

  return { availableMicro, heldMicro, grantedMicro, chargedMicro, reservations: perRes.rows.length };
}

/** Fisher-Yates shuffle driven by a seeded PRNG. */
export function shuffle<T>(items: T[], rand: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}
