// Database clients.
// - `db`: node-postgres Pool (transactions, row locks). Used by the ledger, the
//   sweeper and Trigger.dev workers. Works against Neon's pooled URL and local PG.
// - `dbHttp`: Neon serverless HTTP driver for stateless reads from Next.js; only
//   when DATABASE_URL points at Neon, otherwise it falls back to `db`.
import { drizzle as drizzlePg, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { drizzle as drizzleNeon } from "drizzle-orm/neon-http";
import { neon } from "@neondatabase/serverless";
import pg from "pg";
import * as schema from "./schema";
import { normalizePostgresUrl } from "./url";

export type Db = NodePgDatabase<typeof schema>;

const globalForDb = globalThis as unknown as { __jockaiPool?: pg.Pool };

function databaseUrl(): string {
  return normalizePostgresUrl(process.env.DATABASE_URL, "DATABASE_URL");
}

export function getPool(): pg.Pool {
  if (!globalForDb.__jockaiPool) {
    globalForDb.__jockaiPool = new pg.Pool({ connectionString: databaseUrl(), max: 10 });
  }
  return globalForDb.__jockaiPool;
}

export function createDb(pool: pg.Pool = getPool()): Db {
  return drizzlePg(pool, { schema });
}

let _db: Db | undefined;
export function getDb(): Db {
  return (_db ??= createDb());
}

export function getHttpDb() {
  const url = databaseUrl();
  if (url.includes("neon.tech")) return drizzleNeon(neon(url), { schema });
  return getDb();
}
