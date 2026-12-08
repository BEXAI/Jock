import { Suspense } from "react";
import { Workspace, WorkspaceSkeleton } from "@/components/workspace/workspace";

// The chat landing page at https://jockai.ai. The workspace mints a chat id on the client,
// so it renders inside Suspense; the skeleton is the prerendered first paint.
export default function Home() {
  return (
    <Suspense fallback={<WorkspaceSkeleton />}>
      <Workspace />
    </Suspense>
  );
}
