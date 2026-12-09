import type { Metadata } from "next";
import { connection } from "next/server";
import { CalendarBoard } from "@/components/calendar/calendar-board";

export const metadata: Metadata = { title: "Monthly Schedule · Jockai" };

// Rendered per request so the CSP nonce reaches its scripts (see src/proxy.ts).
export default async function CalendarPage() {
  await connection();
  return <CalendarBoard />;
}
