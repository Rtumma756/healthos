// Stage C: route-level error state for every /app/* screen.
// Inline, token-styled, with a retry (reset) and a way back —
// no raw stack trace, no dead end.
"use client";

import Link from "next/link";
import { Callout, Card } from "@/components/ui";

export default function AppError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <div>
      <h1 className="text-navy">Something went wrong</h1>
      <p className="mt-1 text-sm text-ink-2">
        This screen could not load. Nothing was saved or changed — try again, or go back to the dashboard.
      </p>
      <Card className="mt-4 max-w-2xl p-4">
        <Callout tone="bad">
          {error.message ? `Error: ${error.message}` : "The page failed to load."}
          {error.digest ? ` (ref ${error.digest})` : ""}
        </Callout>
        <div className="mt-4 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={reset}
            className="inline-flex min-h-12 cursor-pointer items-center justify-center rounded-md bg-accent px-4 py-2 text-sm font-semibold text-white hover:bg-accent-dark"
          >
            Try again
          </button>
          <Link
            href="/app"
            className="inline-flex min-h-12 items-center justify-center rounded-md border border-border bg-surface px-4 py-2 text-sm font-semibold text-ink hover:bg-muted-surface hover:no-underline"
          >
            Back to the dashboard
          </Link>
        </div>
      </Card>
    </div>
  );
}
