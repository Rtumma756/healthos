// Stage C: route-level loading state for every /app/* screen.
// Skeleton blocks preserve the page layout (header + cards) while
// the server component loads; never looks like a control.
import { Skeleton } from "@/components/design-system";

export default function AppLoading() {
  return (
    <div aria-busy="true">
      <div className="mb-4">
        <Skeleton className="h-7 w-56" label="Loading page title" />
        <Skeleton className="mt-2 h-4 w-96 max-w-full" label="Loading page subtitle" />
      </div>
      <div className="mb-4 flex flex-wrap gap-2">
        <Skeleton className="h-11 flex-1 basis-44" label="Loading search" />
        <Skeleton className="h-11 w-32" label="Loading filter" />
        <Skeleton className="h-11 w-32" label="Loading filter" />
      </div>
      <div className="rounded-lg border border-border bg-white p-4 shadow-card">
        <Skeleton className="h-5 w-48" label="Loading content" />
        <Skeleton className="mt-3 h-4 w-full" label="Loading row" />
        <Skeleton className="mt-2 h-4 w-full" label="Loading row" />
        <Skeleton className="mt-2 h-4 w-3/4" label="Loading row" />
      </div>
    </div>
  );
}
