import { defineConfig } from "drizzle-kit";

// Migrations always target the UNPOOLED connection (Neon DIRECT_URL).
export default defineConfig({
  schema: "./src/lib/db/schema.ts",
  out: "./drizzle",
  dialect: "postgresql",
  dbCredentials: { url: process.env.DIRECT_URL ?? process.env.DATABASE_URL! },
  strict: true,
});
