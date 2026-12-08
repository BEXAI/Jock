// Concurrency and atomicity of the micro-credit ledger, against a real local Postgres.
// "Parallel requests" here are real concurrent Postgres transactions: each pool is an
// independent set of server connections (one simulated serverless instance).
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type pg from "pg";
import {
  grantCredits,
  reserveCredits,
  settleReservation,
  releaseReservation,
  getBalance,
  InsufficientCreditsError,
  IdempotencyConflictError,
} from "../src/lib/billing/ledger";
import { assertLedgerInvariants, makePool, mulberry32, resetLedger, shuffle } from "./helpers/ledger-db";

const pool = makePool(20);
const ORG = "org_conc";

beforeEach(() => resetLedger(pool));
afterAll(() => pool.end());

describe("idempotency races", () => {
  it("50 parallel reserves with one idempotency key create exactly one hold", async () => {
    await grantCredits(ORG, 10_000, "seed", undefined, pool);
    const results = await Promise.all(Array.from({ length: 50 }, () => reserveCredits(ORG, 1_000, "job-dup", pool)));
    expect(new Set(results.map((r) => r.reservationId)).size).toBe(1);
    expect(results.filter((r) => !r.replayed)).toHaveLength(1);
    expect(await getBalance(ORG, pool)).toEqual({ availableMicro: 9_000, heldMicro: 1_000 });
    expect((await assertLedgerInvariants(pool, ORG)).reservations).toBe(1);
  });

  it("30 parallel deliveries of one Stripe event grant once", async () => {
    const results = await Promise.all(
      Array.from({ length: 30 }, () => grantCredits(ORG, 5_000, "evt_dup", undefined, pool)),
    );
    expect(results.filter((r) => r.applied)).toHaveLength(1);
    expect(await getBalance(ORG, pool)).toEqual({ availableMicro: 5_000, heldMicro: 0 });
    await assertLedgerInvariants(pool, ORG);
  });

  it("first-touch race: 50 parallel grants (25 keys, each twice) on a brand-new org create one account", async () => {
    const org = "org_brand_new";
    const keys = Array.from({ length: 25 }, (_, i) => `evt_${i}`);
    const results = await Promise.all([...keys, ...keys].map((k) => grantCredits(org, 1_000, k, undefined, pool)));
    expect(results.filter((r) => r.applied)).toHaveLength(25);
    const { rows } = await pool.query(`SELECT COUNT(*)::int n FROM credit_accounts WHERE organization_id=$1`, [org]);
    expect(rows[0].n).toBe(1);
    expect(await getBalance(org, pool)).toEqual({ availableMicro: 25_000, heldMicro: 0 });
    await assertLedgerInvariants(pool, org);
  });

  it("first-touch race on reserve: 40 parallel reserves on an org with no account fail cleanly", async () => {
    const org = "org_never_funded";
    const results = await Promise.allSettled(
      Array.from({ length: 40 }, (_, i) => reserveCredits(org, 1_000, `job_${i}`, pool)),
    );
    expect(results.every((r) => r.status === "rejected" && r.reason instanceof InsufficientCreditsError)).toBe(true);
    expect(await getBalance(org, pool)).toEqual({ availableMicro: 0, heldMicro: 0 });
    await assertLedgerInvariants(pool, org);
  });
});

describe("settle / release races", () => {
  it("40 racing settle and release calls on one reservation apply exactly once", async () => {
    await grantCredits(ORG, 10_000, "seed", undefined, pool);
    const { reservationId } = await reserveCredits(ORG, 4_000, "job", pool);
    const results = await Promise.all(
      Array.from({ length: 40 }, (_, i) =>
        i % 2 === 0 ? settleReservation(reservationId, 1_500, pool) : releaseReservation(reservationId, pool),
      ),
    );
    expect(results.filter((r) => r.applied)).toHaveLength(1);
    const { rows } = await pool.query(`SELECT status FROM credit_reservations WHERE id=$1`, [reservationId]);
    const expected =
      rows[0].status === "SETTLED" ? { availableMicro: 8_500, heldMicro: 0 } : { availableMicro: 10_000, heldMicro: 0 };
    expect(await getBalance(ORG, pool)).toEqual(expected);
    await assertLedgerInvariants(pool, ORG);
  });

  it("no lost updates: 50 settles and 50 new reserves interleaved on one account", async () => {
    await grantCredits(ORG, 100_000, "seed", undefined, pool);
    const held: string[] = [];
    for (let i = 0; i < 50; i++) held.push((await reserveCredits(ORG, 1_000, `old_${i}`, pool)).reservationId);
    // available 50,000 / held 50,000. Each settle charges 400 and refunds 600; each new reserve holds 1,000.
    const ops = shuffle(
      [
        ...held.map((id) => () => settleReservation(id, 400, pool)),
        ...Array.from({ length: 50 }, (_, i) => () => reserveCredits(ORG, 1_000, `new_${i}`, pool)),
      ],
      mulberry32(42),
    );
    await Promise.all(ops.map((op) => op()));
    expect(await getBalance(ORG, pool)).toEqual({ availableMicro: 30_000, heldMicro: 50_000 });
    expect((await assertLedgerInvariants(pool, ORG)).chargedMicro).toBe(20_000);
  });
});

describe("randomized mixed workload", () => {
  // Three seeds, each: 4 independent pools, 3 orgs, ~600 concurrent grant/reserve/settle/release
  // calls with duplicate keys, duplicate terminal calls and conflicting amounts mixed in.
  it.each([1, 2, 3])("seed %i conserves every micro-credit and matches the returned results", async (seed) => {
    const pools = Array.from({ length: 4 }, () => makePool(8));
    try {
      const rand = mulberry32(seed * 7919);
      const pick = <T>(xs: T[]): T => xs[Math.floor(rand() * xs.length)];
      const orgs = ["org_a", "org_b", "org_c"];
      const grantedByOrg = new Map(orgs.map((o) => [o, 0]));
      const chargedByOrg = new Map(orgs.map((o) => [o, 0]));
      const unexpected: unknown[] = [];
      const allowed = (e: unknown) => e instanceof InsufficientCreditsError || e instanceof IdempotencyConflictError;
      const guard = async <T>(p: Promise<T>): Promise<T | undefined> => {
        try {
          return await p;
        } catch (e) {
          if (!allowed(e)) unexpected.push(e);
          return undefined;
        }
      };

      const grantOp = (org: string, keyIdx: number) => async () => {
        const amount = 1_000 * (1 + (keyIdx % 5)); // same key -> same amount (a redelivered event)
        const r = await guard(grantCredits(org, amount, `evt_${keyIdx}`, undefined, pick(pools)));
        if (r?.applied) grantedByOrg.set(org, grantedByOrg.get(org)! + amount);
      };
      const reservations = new Map<string, { org: string; reserved: number }>();
      const reserveOp = (org: string, keyIdx: number) => async () => {
        let amount = 200 + ((keyIdx * 37) % 2_800);
        if (rand() < 0.05) amount += 1; // conflicting replay of an existing key
        const r = await guard(reserveCredits(org, amount, `job_${keyIdx}`, pick(pools)));
        if (r && !r.replayed) reservations.set(r.reservationId, { org, reserved: amount });
      };
      const settleOp = (id: string, actual: number) => async () => {
        const r = await guard(settleReservation(id, actual, pick(pools)));
        if (r?.applied) {
          const org = reservations.get(id)!.org;
          chargedByOrg.set(org, chargedByOrg.get(org)! + r.chargedMicro);
        }
      };
      const releaseOp = (id: string) => async () => void (await guard(releaseReservation(id, pick(pools))));

      for (const org of orgs) await grantCredits(org, 30_000, "seed", undefined, pools[0]);
      for (const org of orgs) grantedByOrg.set(org, 30_000);

      // Wave 1: 200 reserves (~20% duplicate keys) + 40 grants (~25% redeliveries).
      const wave1 = [
        ...Array.from({ length: 200 }, () => reserveOp(pick(orgs), Math.floor(rand() * 160))),
        ...Array.from({ length: 40 }, () => grantOp(pick(orgs), Math.floor(rand() * 30))),
      ];
      await Promise.all(shuffle(wave1, rand).map((op) => op()));

      // Wave 2: settle / release each hold 1-3 times (or leave it HELD), interleaved with new reserves and grants.
      const wave2: Array<() => Promise<void>> = [];
      for (const [id, { reserved }] of reservations) {
        const roll = rand();
        const copies = 1 + Math.floor(rand() * 3);
        for (let c = 0; c < copies; c++) {
          if (roll < 0.45) wave2.push(settleOp(id, Math.floor(rand() * reserved * 1.3)));
          else if (roll < 0.8) wave2.push(releaseOp(id));
        }
        if (roll < 0.45 && rand() < 0.3) wave2.push(releaseOp(id)); // a racing release against the settle
      }
      wave2.push(...Array.from({ length: 100 }, () => reserveOp(pick(orgs), 1_000 + Math.floor(rand() * 80))));
      wave2.push(...Array.from({ length: 20 }, () => grantOp(pick(orgs), 100 + Math.floor(rand() * 15))));
      await Promise.all(shuffle(wave2, rand).map((op) => op()));

      expect(unexpected, "only InsufficientCredits / IdempotencyConflict errors are acceptable").toEqual([]);
      for (const org of orgs) {
        const snap = await assertLedgerInvariants(pool, org);
        expect(snap.grantedMicro, `${org} grants in DB == grants reported applied`).toBe(grantedByOrg.get(org));
        expect(snap.chargedMicro, `${org} charges in DB == charges reported applied`).toBe(chargedByOrg.get(org));
      }
    } finally {
      await Promise.all(pools.map((p) => p.end()));
    }
  });
});

describe("atomicity under injected faults", () => {
  // A test-only trigger fails the ledger INSERT, the last write of each transaction, for keys
  // marked "inject-<entrytype>-..." or metadata {injectFault:true}. Every earlier statement in that
  // transaction (account creation, reservation row, status change) must roll back with it.
  const INSTALL = `
    CREATE OR REPLACE FUNCTION jockai_test_inject_fault() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF NEW.metadata ->> 'injectFault' = 'true' THEN
        RAISE EXCEPTION 'injected fault (%)', NEW.entry_type;
      END IF;
      IF EXISTS (SELECT 1 FROM credit_reservations r
                  WHERE r.id = NEW.reference_id
                    AND r.idempotency_key LIKE 'inject-' || lower(NEW.entry_type) || '-%') THEN
        RAISE EXCEPTION 'injected fault (%)', NEW.entry_type;
      END IF;
      RETURN NEW;
    END $$;
    DROP TRIGGER IF EXISTS jockai_test_inject_fault ON credit_ledger_entries;
    CREATE TRIGGER jockai_test_inject_fault BEFORE INSERT ON credit_ledger_entries
      FOR EACH ROW EXECUTE FUNCTION jockai_test_inject_fault();`;
  const UNINSTALL = `
    DROP TRIGGER IF EXISTS jockai_test_inject_fault ON credit_ledger_entries;
    DROP FUNCTION IF EXISTS jockai_test_inject_fault();`;

  beforeAll(async () => void (await pool.query(INSTALL)));
  afterAll(async () => void (await pool.query(UNINSTALL)));

  it("a failed reserve leaves no reservation row and no balance change", async () => {
    await grantCredits(ORG, 10_000, "seed", undefined, pool);
    await expect(reserveCredits(ORG, 3_000, "inject-reserve-1", pool)).rejects.toThrow(/injected fault/);
    const { rows } = await pool.query(`SELECT COUNT(*)::int n FROM credit_reservations`);
    expect(rows[0].n).toBe(0);
    expect(await getBalance(ORG, pool)).toEqual({ availableMicro: 10_000, heldMicro: 0 });
    await assertLedgerInvariants(pool, ORG);
  });

  it("a failed settle keeps the reservation HELD with the balance unchanged, and a retry succeeds", async () => {
    await grantCredits(ORG, 10_000, "seed", undefined, pool);
    const { reservationId } = await reserveCredits(ORG, 3_000, "inject-settle-1", pool);
    const failures = await Promise.allSettled(
      Array.from({ length: 10 }, () => settleReservation(reservationId, 1_000, pool)),
    );
    expect(failures.every((f) => f.status === "rejected")).toBe(true);
    const { rows } = await pool.query(
      `SELECT status, settled_micro_credits, settled_at FROM credit_reservations WHERE id=$1`,
      [reservationId],
    );
    expect(rows[0]).toEqual({ status: "HELD", settled_micro_credits: null, settled_at: null });
    expect(await getBalance(ORG, pool)).toEqual({ availableMicro: 7_000, heldMicro: 3_000 });
    await assertLedgerInvariants(pool, ORG);

    await pool.query(`UPDATE credit_reservations SET idempotency_key='healed' WHERE id=$1`, [reservationId]);
    expect((await settleReservation(reservationId, 1_000, pool)).applied).toBe(true);
    expect(await getBalance(ORG, pool)).toEqual({ availableMicro: 9_000, heldMicro: 0 });
    await assertLedgerInvariants(pool, ORG);
  });

  it("a failed release keeps the hold", async () => {
    await grantCredits(ORG, 10_000, "seed", undefined, pool);
    const { reservationId } = await reserveCredits(ORG, 2_500, "inject-release-1", pool);
    await expect(releaseReservation(reservationId, pool)).rejects.toThrow(/injected fault/);
    expect(await getBalance(ORG, pool)).toEqual({ availableMicro: 7_500, heldMicro: 2_500 });
    await assertLedgerInvariants(pool, ORG);
  });

  it("a failed first grant does not even leave the account row behind", async () => {
    const org = "org_fault_new";
    await expect(grantCredits(org, 5_000, "evt", { injectFault: true }, pool)).rejects.toThrow(/injected fault/);
    const { rows } = await pool.query(`SELECT COUNT(*)::int n FROM credit_accounts WHERE organization_id=$1`, [org]);
    expect(rows[0].n).toBe(0);
  });

  it("40 parallel reserves, half poisoned: exactly the healthy half lands", async () => {
    await grantCredits(ORG, 100_000, "seed", undefined, pool);
    const results = await Promise.allSettled(
      Array.from({ length: 40 }, (_, i) =>
        reserveCredits(ORG, 1_000, i % 2 ? `ok-${i}` : `inject-reserve-${i}`, pool),
      ),
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(20);
    expect(await getBalance(ORG, pool)).toEqual({ availableMicro: 80_000, heldMicro: 20_000 });
    expect((await assertLedgerInvariants(pool, ORG)).reservations).toBe(20);
  });
});

describe("isolation and liveness", () => {
  it("stays exact when the database default isolation is SERIALIZABLE (isolation is pinned)", async () => {
    const serial = makePool(20, "-c default_transaction_isolation=serializable");
    try {
      await grantCredits(ORG, 30_000, "seed", undefined, serial);
      const results = await Promise.allSettled(
        Array.from({ length: 100 }, (_, i) => reserveCredits(ORG, 1_000, `job_${i}`, serial)),
      );
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(30);
      expect(
        results.every((r) => r.status === "fulfilled" || r.reason instanceof InsufficientCreditsError),
      ).toBe(true);
      await assertLedgerInvariants(serial, ORG);
    } finally {
      await serial.end();
    }
  });

  it("a caller stuck holding the account lock makes others fail fast, with no partial writes", async () => {
    await grantCredits(ORG, 10_000, "seed", undefined, pool);
    const blocker: pg.PoolClient = await pool.connect();
    const prev = process.env.JOCKAI_LEDGER_LOCK_TIMEOUT_MS;
    process.env.JOCKAI_LEDGER_LOCK_TIMEOUT_MS = "300";
    try {
      await blocker.query("BEGIN");
      await blocker.query(`SELECT 1 FROM credit_accounts WHERE organization_id=$1 FOR UPDATE`, [ORG]);
      const started = Date.now();
      await expect(reserveCredits(ORG, 1_000, "job", pool)).rejects.toMatchObject({ code: "55P03" });
      expect(Date.now() - started).toBeLessThan(3_000);
    } finally {
      await blocker.query("ROLLBACK");
      blocker.release();
      if (prev === undefined) delete process.env.JOCKAI_LEDGER_LOCK_TIMEOUT_MS;
      else process.env.JOCKAI_LEDGER_LOCK_TIMEOUT_MS = prev;
    }
    expect(await getBalance(ORG, pool)).toEqual({ availableMicro: 10_000, heldMicro: 0 });
    expect((await reserveCredits(ORG, 1_000, "job", pool)).replayed).toBe(false);
    await assertLedgerInvariants(pool, ORG);
  });

  it("200 concurrent reservations never overdraw, and ledger rows reconcile with balances", async () => {
    await grantCredits(ORG, 50_000, "g", undefined, pool); // room for exactly 50 x 1,000
    const results = await Promise.allSettled(
      Array.from({ length: 200 }, (_, i) => reserveCredits(ORG, 1_000, `job_${i}`, pool)),
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(50);
    expect(
      results.filter((r) => r.status === "rejected" && r.reason instanceof InsufficientCreditsError),
    ).toHaveLength(150);
    expect(await getBalance(ORG, pool)).toEqual({ availableMicro: 0, heldMicro: 50_000 });
    await assertLedgerInvariants(pool, ORG);
  });
});

describe("database-level guardrails", () => {
  it("CHECK constraints reject negative balances and malformed rows even when code is bypassed", async () => {
    await grantCredits(ORG, 1_000, "seed", undefined, pool);
    const violation = { code: "23514" };
    await expect(
      pool.query(`UPDATE credit_accounts SET available_micro_credits = -1 WHERE organization_id=$1`, [ORG]),
    ).rejects.toMatchObject(violation);
    await expect(
      pool.query(`UPDATE credit_accounts SET held_micro_credits = -1 WHERE organization_id=$1`, [ORG]),
    ).rejects.toMatchObject(violation);
    // A SETTLE that refunds more than it releases from held would mint credits.
    await expect(
      pool.query(
        `INSERT INTO credit_ledger_entries (id, organization_id, entry_type, available_delta, held_delta, reference_id, idempotency_key)
         VALUES ('bad-settle', $1, 'SETTLE', 5000, -1000, 'r', 'k-bad-settle')`,
        [ORG],
      ),
    ).rejects.toMatchObject(violation);
    // SETTLED without a settled amount / timestamp is an inconsistent state.
    await expect(
      pool.query(
        `INSERT INTO credit_reservations (id, organization_id, idempotency_key, reserved_micro_credits, status)
         VALUES ('bad-res', $1, 'k-bad-res', 1000, 'SETTLED')`,
        [ORG],
      ),
    ).rejects.toMatchObject(violation);
  });
});
