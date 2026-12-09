/**
 * Normalizes a PostgreSQL connection string copied from Neon / hosting dashboards.
 * Strips accidental `psql '...'`, `DATABASE_URL=...` / `DIRECT_URL=...` prefixes,
 * surrounding single/double quotes, and leading/trailing whitespace so `pg` never
 * falls back to relative-URL host `base` (`ENOTFOUND base`).
 */
export function normalizePostgresUrl(raw: string | undefined, varName = "DATABASE_URL"): string {
  if (!raw || !raw.trim()) {
    throw new Error(`${varName} is not set`);
  }

  let s = raw.trim();

  // Strip optional `psql ` wrapper copied from Neon's psql snippet.
  if (/^psql\s+/i.test(s)) {
    s = s.replace(/^psql\s+/i, "").trim();
  }

  // Strip optional `KEY=` prefix copied from Neon's .env snippet.
  if (/^[A-Z0-9_]+=/i.test(s) && !/^postgres(ql)?:\/\//i.test(s)) {
    s = s.replace(/^[A-Z0-9_]+=/i, "").trim();
  }

  // Strip matching or stray surrounding quotes.
  s = s.replace(/^['"]+/, "").replace(/['"]+$/, "").trim();

  if (!/^postgres(ql)?:\/\//i.test(s)) {
    throw new Error(
      `${varName} must start with postgresql:// or postgres:// (got an unrecognized prefix; remove any psql wrapper or quotes).`,
    );
  }

  return s;
}
