import { Suspense } from "react";
import { connection } from "next/server";
import { Workspace, WorkspaceSkeleton } from "@/components/workspace/workspace";

// The chat landing page at https://jockai.ai.
// Rendered per request: src/proxy.ts sets a fresh CSP nonce on every page request, and Next.js
// can only stamp that nonce onto its scripts when the page is rendered at request time.
// (A prerendered shell would ship un-nonced scripts that the strict CSP blocks.)
export default async function Home() {
  await connection();
  return (
    <Suspense fallback={<WorkspaceSkeleton />}>
      <Workspace />
    </Suspense>
  );
}
