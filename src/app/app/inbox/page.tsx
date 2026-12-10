// Unified inbox — Phase 2, Phase 3 adds the referral kind. An
// AGGREGATION, not a table: communication events, open tasks,
// documents awaiting review, AI jobs needing review, unread
// notifications, referrals needing action (no task yet / SLA breached).
// count inline. Each row opens the linked record or creates a
// follow-up task from the item.
import Link from "next/link";
import { requireSession } from "@/lib/session";
import { getDb } from "@/lib/db";
import { Card, EmptyState, PageHeader } from "@/components/ui";
import { StatusPill } from "@/components/design-system";
import { ListToolbar } from "@/components/list-toolbar";
import { canViewInbox, getInboxItems, type InboxKind, type InboxModule } from "@/lib/services/inbox";
import { createTaskFromInboxAction } from "@/lib/actions";
import { ActionForm } from "@/components/action-form";
import { formatDateTime } from "@/lib/dates";

export const dynamic = "force-dynamic";

const KIND_LABEL: Record<InboxKind, string> = {
  communication: "Message",
  task: "Task",
  document: "Document",
  "ai-job": "AI review",
  notification: "Notification",
  referral: "Referral",
  observation: "Observation",
  handover: "Handover",
  sync: "Sync",
  voice: "Voice",
};

function kindPill(kind: InboxKind) {
  if (kind === "ai-job") return <StatusPill variant="warning">AI review</StatusPill>;
  if (kind === "document") return <StatusPill variant="info">Document</StatusPill>;
  if (kind === "referral") return <StatusPill variant="warning">Referral</StatusPill>;
  if (kind === "observation") return <StatusPill variant="warning">Observation</StatusPill>;
  if (kind === "sync") return <StatusPill variant="danger">Sync failed</StatusPill>;
  if (kind === "voice") return <StatusPill variant="warning">Voice review</StatusPill>;
  if (kind === "handover") return <StatusPill variant="info">Handover</StatusPill>;
  if (kind === "task") return <StatusPill variant="neutral">Task</StatusPill>;
  if (kind === "communication") return <StatusPill variant="neutral">Message</StatusPill>;
  return <StatusPill variant="neutral">Notification</StatusPill>;
}

export default async function InboxPage({
  searchParams,
}: {
  searchParams?: Promise<{ module?: string; kind?: string; q?: string }>;
}) {
  const ctx = await requireSession();
  if (!canViewInbox(ctx)) {
    return <EmptyState title="You cannot view the inbox" body="Your role does not allow reading tasks or documents. Ask your Organization Admin if you need access." />;
  }
  const db = getDb();
  const params = (await searchParams) ?? {};
  const module = (["clinic", "ltc", "all"].includes(params.module ?? "") ? params.module : "all") as InboxModule;
  const kind = params.kind ?? "";
  const q = (params.q ?? "").trim();
  const items = await getInboxItems(db, ctx, { module, kind, q });
  const filtered = module !== "all" || kind !== "" || q !== "";

  return (
    <div>
      <PageHeader
        title="Inbox"
        sub="Everything waiting for attention — messages, tasks, documents to review, AI work that needs a human, referrals that need a task or are overdue, observations that need review, and handovers waiting for a signature — clinic first."
      />
      <ListToolbar
        searchPlaceholder="Search the inbox…"
        searchValue={q}
        filters={[
          {
            name: "module",
            label: "Module",
            value: module,
            options: [
              { value: "all", label: "All modules" },
              { value: "clinic", label: "Clinic Operations" },
              { value: "ltc", label: "LTC Operations" },
            ],
          },
          {
            name: "kind",
            label: "Kind",
            value: kind,
            options: [
              { value: "", label: "All kinds" },
              { value: "communication", label: "Messages" },
              { value: "task", label: "Tasks" },
              { value: "document", label: "Documents" },
              { value: "ai-job", label: "AI review" },
              { value: "referral", label: "Referrals" },
              { value: "observation", label: "Observations" },
              { value: "handover", label: "Handovers" },
              { value: "sync", label: "Sync" },
              { value: "voice", label: "Voice" },
              { value: "notification", label: "Notifications" },
            ],
          },
        ]}
        count={`${items.length} ${items.length === 1 ? "item" : "items"} waiting`}
        clearHref={filtered ? "/app/inbox" : undefined}
      />

      {items.length === 0 ? (
        <EmptyState
          title="Inbox clear"
          body={
            filtered
              ? "Nothing matches this search or filter. Clear it to see everything waiting."
              : "Nothing is waiting for attention. New messages, tasks, documents and review work will land here."
          }
        />
      ) : (
        <Card className="p-4">
          <table className="hos-responsive w-full text-sm">
            <thead>
              <tr className="border-b border-border text-left text-ink-2">
                <th className="py-2 pr-2 font-semibold">What</th>
                <th className="py-2 pr-2 font-semibold">Where</th>
                <th className="py-2 pr-2 font-semibold">When</th>
                <th className="py-2 pr-2 font-semibold">Status</th>
                <th className="py-2 font-semibold">Next step</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.id} className="border-b border-border last:border-0">
                  <td data-label="What" className="py-2 pr-2">
                    <Link href={item.href} className="font-semibold text-ink hover:text-accent">
                      {item.title}
                    </Link>
                    <p className="mt-0.5 text-ink-2">{item.summary}</p>
                    <p className="mt-1">{kindPill(item.kind)}</p>
                  </td>
                  <td data-label="Where" className="py-2 pr-2 text-ink-2">
                    {item.facilityName}
                    <span className="block text-xs">{item.module === "clinic" ? "Clinic" : item.module === "ltc" ? "LTC" : "Shared"}</span>
                  </td>
                  <td data-label="When" className="py-2 pr-2">
                    {formatDateTime(item.at)}
                  </td>
                  <td data-label="Status" className="py-2 pr-2">
                    <StatusPill variant={item.status === "Needs review" ? "warning" : "neutral"}>{item.status}</StatusPill>
                  </td>
                  <td data-label="Next step" className="py-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <Link href={item.href} className="font-semibold text-accent">
                        Open →
                      </Link>
                      <ActionForm action={createTaskFromInboxAction} submitLabel="Create follow-up task" pendingLabel="Creating…">
                        <input type="hidden" name="sourceId" value={item.sourceId} />
                        <input type="hidden" name="sourceType" value={item.sourceType} />
                      </ActionForm>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-3 text-sm text-ink-2">
            Clinic items first, then shared, then LTC. Items here are pointers to records that already exist — the inbox itself stores nothing.
          </p>
        </Card>
      )}
    </div>
  );
}
