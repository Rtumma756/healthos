// Stage C: route-level not-found state for /app/* URLs that match
// no route. Plain language, one way back — never a bare 404.
import Link from "next/link";
import { EmptyState } from "@/components/ui";

export default function AppNotFound() {
  return (
    <EmptyState
      title="That page does not exist"
      body="The link may be mistyped, or the record was moved. The dashboard lists everything you can open."
      action={
        <Link href="/app" className="font-semibold text-accent">
          Back to the dashboard →
        </Link>
      }
    />
  );
}
