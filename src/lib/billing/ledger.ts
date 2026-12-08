// Atomic double-entry micro-credit ledger (1 credit = 1,000 micro-credits, BIGINT).
//
// Guarantees (each pinned by tests/ledger*.test.ts):
//  - Atomicity: every operation is one transaction; any failure rolls back every
//    statement (reservation row, account balances and ledger row together).
//  - No overdraft under concurrency: reserve locks the account row
//    (SELECT ... FOR UPDATE) and checks the balance inside the same transaction.
//    The isolation level is pinned to READ COMMITTED so behaviour does not depend
//    on the database default. CHECK constraints (migration 0001) reject a negative
//    balance even if application code is bypassed.
//  - Exactly-once effects: grants and reservations dedupe on idempotency keys;
//    settle/release act only on a HELD reservation, under that row's lock, so
//    duplicate or racing settle/release calls apply once.
//  - Reconciliation: sum(ledger deltas) == account balances, and
//    grants == available + held + sum(settled charges), for every organization.
//  - Lock order is reservation row -> account row (settle/release) or account row
//    only (grant/reserve), so the ledger cannot deadlock against itself;
//    deadlock/serialization failures are still retried (bounded) as insurance.
import { randomUUID } from "node:crypto";
import type pg from "pg";
import { getPool } from "../db/client";

export const MICRO_PER_CREDIT = 1000;
export const toMicro = (credits: number) => Math.round(credits * MICRO_PER_CREDIT);

const RETRYABLE_SQLSTATES = new Set(["40P01", "40001"]); // deadlock_detected, serialization_failure
const MAX_ATTEMPTS = 3;
const DEFAULT_LOCK_TIMEOUT_MS = 5_000;

export class InsufficientCreditsError extends Error {
  constructor(
    public readonly availableMicro: number,
    public readonly requestedMicro: number,
  ) {
    super(`Insufficient credits: need ${requestedMicro} micro, have ${availableMicro}`);
    this.name = "InsufficientCreditsError";
  }
}

/** The same idempotency key was reused with a different amount: a caller bug, never a replay. */
export class IdempotencyConflictError extends Error {
  constructor(
    public readonly idempotencyKey: string,
    public readonly existingMicro: number,
    public readonly requestedMicro: number,
  ) {
    super(`Idempotency key ${idempotencyKey} already reserved ${existingMicro} micro, not ${requestedMicro}`);
    this.name = "IdempotencyConflictError";
  }
}

type Tx = pg.PoolClient;
export type ReservationStatus = "HELD" | "SETTLED" | "RELEASED";

function lockTimeoutMs(): number {
  const raw = Number(process.env.JOCKAI_LEDGER_LOCK_TIMEOUT_MS);
  return Number.isSafeInteger(raw) && raw > 0 ? raw : DEFAULT_LOCK_TIMEOUT_MS;
}

/** BIGINT arrives as a string; refuse values a JS number cannot hold exactly. */
function parseMicro(value: string | number): number {
  const n = Number(value);
  if (!Number.isSafeInteger(n)) throw new Error(`micro-credit value ${value} exceeds Number.MAX_SAFE_INTEGER`);
  return n;
}

function assertMicro(name: string, value: number, { allowZero }: { allowZero: boolean }) {
  if (!Number.isSafeInteger(value) || value < 0 || (!allowZero && value === 0)) {
    throw new Error(`${name} must be a ${allowZero ? "non-negative" : "positive"} safe integer, got ${value}`);
  }
}

async function withTx<T>(pool: pg.Pool, fn: (tx: Tx) => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    const client = await pool.connect();
    let broken: Error | undefined;
    try {
      await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
      await client.query(`SET LOCAL lock_timeout = '${lockTimeoutMs()}ms'`);
      const out = await fn(client);
      await client.query("COMMIT");
      return out;
    } catch (err) {
      try {
        await client.query("ROLLBACK");
      } catch (rollbackErr) {
        broken = rollbackErr as Error; // connection is unusable: destroy it instead of pooling it
      }
      const code = (err as { code?: string }).code;
      if (code && RETRYABLE_SQLSTATES.has(code) && attempt < MAX_ATTEMPTS && !broken) {
        await new Promise((r) => setTimeout(r, 15 * attempt + Math.floor(Math.random() * 25)));
        continue;
      }
      throw err;
    } finally {
      client.release(broken);
    }
  }
}

async function ensureAccount(tx: Tx, orgId: string) {
  await tx.query(
    `INSERT INTO credit_accounts (organization_id) VALUES ($1) ON CONFLICT (organization_id) DO NOTHING`,
    [orgId],
  );
}

async function lockAccount(tx: Tx, orgId: string) {
  const { rows } = await tx.query<{ available: string; held: string }>(
    `SELECT available_micro_credits AS available, held_micro_credits AS held
       FROM credit_accounts WHERE organization_id = $1 FOR UPDATE`,
    [orgId],
  );
  if (!rows[0]) throw new Error(`No credit account for ${orgId}`);
  return { available: parseMicro(rows[0].available), held: parseMicro(rows[0].held) };
}

async function ledgerKeyExists(tx: Tx, key: string) {
  const { rowCount } = await tx.query(`SELECT 1 FROM credit_ledger_entries WHERE idempotency_key = $1`, [key]);
  return (rowCount ?? 0) > 0;
}

async function writeEntry(
  tx: Tx,
  e: {
    orgId: string;
    type: "GRANT" | "RESERVE" | "SETTLE" | "RELEASE" | "REFUND" | "EXPIRE";
    availableDelta: number;
    heldDelta: number;
    referenceId: string;
    idempotencyKey: string;
    metadata?: Record<string, unknown>;
  },
) {
  await tx.query(
    `INSERT INTO credit_ledger_entries
       (id, organization_id, entry_type, available_delta, held_delta, reference_id, idempotency_key, metadata)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [
      randomUUID(),
      e.orgId,
      e.type,
      e.availableDelta,
      e.heldDelta,
      e.referenceId,
      e.idempotencyKey,
      e.metadata ? JSON.stringify(e.metadata) : null,
    ],
  );
  await tx.query(
    `UPDATE credit_accounts
        SET available_micro_credits = available_micro_credits + $2,
            held_micro_credits = held_micro_credits + $3,
            updated_at = NOW()
      WHERE organization_id = $1`,
    [e.orgId, e.availableDelta, e.heldDelta],
  );
}

/** Grant credits (subscription renewal, top-up). Idempotent per (org, idempotencyKey). */
export async function grantCredits(
  orgId: string,
  microCredits: number,
  idempotencyKey: string,
  metadata?: Record<string, unknown>,
  pool: pg.Pool = getPool(),
): Promise<{ applied: boolean }> {
  assertMicro("grant", microCredits, { allowZero: false });
  return withTx(pool, async (tx) => {
    await ensureAccount(tx, orgId);
    await lockAccount(tx, orgId);
    const key = `grant:${orgId}:${idempotencyKey}`;
    if (await ledgerKeyExists(tx, key)) return { applied: false };
    await writeEntry(tx, {
      orgId,
      type: "GRANT",
      availableDelta: microCredits,
      heldDelta: 0,
      referenceId: idempotencyKey,
      idempotencyKey: key,
      metadata,
    });
    return { applied: true };
  });
}

/**
 * Move worst-case credits from available to held. A replay with the same key and
 * amount returns the original reservation (whatever its status); the same key with
 * a different amount throws IdempotencyConflictError.
 */
export async function reserveCredits(
  orgId: string,
  worstCaseMicroCredits: number,
  idempotencyKey: string,
  pool: pg.Pool = getPool(),
): Promise<{ reservationId: string; replayed: boolean; status: ReservationStatus }> {
  assertMicro("reservation", worstCaseMicroCredits, { allowZero: false });
  return withTx(pool, async (tx) => {
    await ensureAccount(tx, orgId);
    const acct = await lockAccount(tx, orgId);
    const existing = await tx.query<{ id: string; reserved: string; status: ReservationStatus }>(
      `SELECT id, reserved_micro_credits AS reserved, status
         FROM credit_reservations WHERE organization_id = $1 AND idempotency_key = $2`,
      [orgId, idempotencyKey],
    );
    const prior = existing.rows[0];
    if (prior) {
      const priorMicro = parseMicro(prior.reserved);
      if (priorMicro !== worstCaseMicroCredits) {
        throw new IdempotencyConflictError(idempotencyKey, priorMicro, worstCaseMicroCredits);
      }
      return { reservationId: prior.id, replayed: true, status: prior.status };
    }
    if (acct.available < worstCaseMicroCredits) {
      throw new InsufficientCreditsError(acct.available, worstCaseMicroCredits);
    }
    const reservationId = randomUUID();
    await tx.query(
      `INSERT INTO credit_reservations (id, organization_id, idempotency_key, reserved_micro_credits)
       VALUES ($1,$2,$3,$4)`,
      [reservationId, orgId, idempotencyKey, worstCaseMicroCredits],
    );
    await writeEntry(tx, {
      orgId,
      type: "RESERVE",
      availableDelta: -worstCaseMicroCredits,
      heldDelta: worstCaseMicroCredits,
      referenceId: reservationId,
      idempotencyKey: `reserve:${reservationId}`,
    });
    return { reservationId, replayed: false, status: "HELD" as const };
  });
}

async function lockReservation(tx: Tx, reservationId: string) {
  const { rows } = await tx.query<{ org: string; reserved: string; status: ReservationStatus }>(
    `SELECT organization_id AS org, reserved_micro_credits AS reserved, status
       FROM credit_reservations WHERE id = $1 FOR UPDATE`,
    [reservationId],
  );
  if (!rows[0]) throw new Error(`Unknown reservation ${reservationId}`);
  return { orgId: rows[0].org, reserved: parseMicro(rows[0].reserved), status: rows[0].status };
}

/**
 * Settle actual consumption: held -= reserved, available += (reserved - charged),
 * where charged = min(actual, reserved): the reservation is the hard ceiling.
 * No-op (applied=false) unless the reservation is still HELD.
 */
export async function settleReservation(
  reservationId: string,
  actualMicroCredits: number,
  pool: pg.Pool = getPool(),
): Promise<{ applied: boolean; chargedMicro: number }> {
  assertMicro("actual", actualMicroCredits, { allowZero: true });
  return withTx(pool, async (tx) => {
    const r = await lockReservation(tx, reservationId);
    if (r.status !== "HELD") return { applied: false, chargedMicro: 0 };
    await lockAccount(tx, r.orgId);
    const charged = Math.min(actualMicroCredits, r.reserved);
    await tx.query(
      `UPDATE credit_reservations SET status='SETTLED', settled_micro_credits=$2, settled_at=NOW() WHERE id=$1`,
      [reservationId, charged],
    );
    await writeEntry(tx, {
      orgId: r.orgId,
      type: "SETTLE",
      availableDelta: r.reserved - charged,
      heldDelta: -r.reserved,
      referenceId: reservationId,
      idempotencyKey: `settle:${reservationId}`,
      metadata: { chargedMicro: charged, requestedMicro: actualMicroCredits },
    });
    return { applied: true, chargedMicro: charged };
  });
}

/** Return 100% of the held amount (provider failure, moderation block, cancel before spend). */
export async function releaseReservation(
  reservationId: string,
  pool: pg.Pool = getPool(),
): Promise<{ applied: boolean }> {
  return withTx(pool, async (tx) => {
    const r = await lockReservation(tx, reservationId);
    if (r.status !== "HELD") return { applied: false };
    await lockAccount(tx, r.orgId);
    await tx.query(`UPDATE credit_reservations SET status='RELEASED', settled_at=NOW() WHERE id=$1`, [reservationId]);
    await writeEntry(tx, {
      orgId: r.orgId,
      type: "RELEASE",
      availableDelta: r.reserved,
      heldDelta: -r.reserved,
      referenceId: reservationId,
      idempotencyKey: `release:${reservationId}`,
    });
    return { applied: true };
  });
}

export async function getBalance(orgId: string, pool: pg.Pool = getPool()) {
  const { rows } = await pool.query<{ available: string; held: string }>(
    `SELECT available_micro_credits AS available, held_micro_credits AS held FROM credit_accounts WHERE organization_id=$1`,
    [orgId],
  );
  return {
    availableMicro: rows[0] ? parseMicro(rows[0].available) : 0,
    heldMicro: rows[0] ? parseMicro(rows[0].held) : 0,
  };
}
