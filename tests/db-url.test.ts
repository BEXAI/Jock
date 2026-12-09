import { describe, expect, it } from "vitest";
import { normalizePostgresUrl } from "@/lib/db/url";

const VALID = "postgresql://neondb_owner:secret@ep-cool-123.us-east-2.aws.neon.tech/neondb?sslmode=require";

describe("normalizePostgresUrl", () => {
  it("passes clean postgresql:// URLs through unchanged", () => {
    expect(normalizePostgresUrl(VALID)).toBe(VALID);
  });

  it("strips Neon psql wrapper, KEY= prefix, and surrounding quotes", () => {
    expect(normalizePostgresUrl(`psql '${VALID}'`)).toBe(VALID);
    expect(normalizePostgresUrl(`DATABASE_URL='${VALID}'`)).toBe(VALID);
    expect(normalizePostgresUrl(`DIRECT_URL="${VALID}"`)).toBe(VALID);
    expect(normalizePostgresUrl(`  "${VALID}"  `)).toBe(VALID);
  });

  it("throws a clear error instead of letting pg resolve host 'base'", () => {
    expect(() => normalizePostgresUrl("not-a-url", "DIRECT_URL")).toThrow(/DIRECT_URL must start with postgresql:\/\//);
    expect(() => normalizePostgresUrl("", "DIRECT_URL")).toThrow(/DIRECT_URL is not set/);
  });
});
