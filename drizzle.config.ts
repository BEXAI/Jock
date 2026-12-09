import { defineConfig } from "drizzle-kit";
import { normalizePostgresUrl } from "./src/lib/db/url";

const rawUrl = process.env.DIRECT_URL || process.env.DATABASE_URL;

// Migrations always target the UNPOOLED connection (Neon DIRECT_URL).
export default defineConfig({
  schema: "./src/lib/db/schema.ts",
  out: "./drizzle",
  dialect: "postgresql",
  dbCredentials: {
    url: rawUrl ? normalizePostgresUrl(rawUrl, process.env.DIRECT_URL ? "DIRECT_URL" : "DATABASE_URL") : "",
  },
  strict: true,
});
