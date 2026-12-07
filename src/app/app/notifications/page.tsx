// Notifications — in-app only (always-free rule: no email/SMS).
// Text is a pointer to a record, never health details. List, mark
// read, mark all read. Single toolbar row (ADO pattern).
import Link from "next/link";
import { requireSession } from "@/lib/session";
import { getDb } from "@/lib/db";
import { hasPermission } from "@/lib/permissions";
import { Card, EmptyState, PageHeader } from "@/components/ui";
import { StatusPill } from "@/components/design-system";
import { ListToolbar } from "@/components/list-toolbar";
import { ActionForm } from "@/components/action-form";
import { formatDateTime } from "@/lib/dates";
import { markAllNotificationsReadAction, markNotificationReadAction } from "@/lib/actions";

export const dynamic = "force-dynamic";

export default async function NotificationsPage({
  searchParams,
}: {
  searchParams?: Promise<{ show?: string; q?: string }>;
}) {
  const ctx = await requireSession();
  if (!hasPermission(ctx.user.roles, "notifications", "read")) {
    return <EmptyState title="You cannot view notifications" body="Your role does not allow reading notifications. Ask your Organization Admin if you need access." />;
  }
  const db = getDb();
  const params = (await searchParams) ?? {};
  const show = params.show === "all" ? "all" : "unread";
  const q = (params.q ?? "").trim();
  const notifications = await db.notification.findMany({
    where: {
      organizationId: ctx.user.organizationId,
      userId: ctx.user.id,
      ...(show === "unread" ? { read: false } : {}),
      ...(q ? { text: { contains: q, mode: "insensitive" } } : {}),
    },
    orderBy: { createdAt: "desc" },
    take: 100,
  });
  const unreadCount = await db.notification.count({
    where: { organizationId: ctx.user.organizationId, userId: ctx.user.id, read: false },
  });

  return (
    <div>
      <PageHeader
        title="Notifications"
        sub="In-app only — a pointer to the record, never health details. Nothing is sent by email or text message."
      />
      <ListToolbar
        searchPlaceholder="Search notifications…"
        searchValue={q}
        filters={[
          {
            name: "show",
            label: "Show",
            value: show,
            options: [
              { value: "unread", label: `Unread (${unreadCount})` },
              { value: "all", label: "All" },
            ],
          },
        ]}
        count={`${notifications.length} ${notifications.length === 1 ? "notification" : "notifications"}`}
        action={
          unreadCount > 0 ? (
            <ActionForm action={markAllNotificationsReadAction} submitLabel="Mark all as read" pendingLabel="Marking…">
              <></>
            </ActionForm>
          ) : undefined
        }
        clearHref={q ? "/app/notifications" : undefined}
      />
      {notifications.length === 0 ? (
        <EmptyState
          title={show === "unread" ? "Nothing unread" : "No notifications"}
          body={
            show === "unread"
              ? "You are caught up. New task assignments, escalations, review work and workflow steps will appear here."
              : "No notifications yet. New task assignments, escalations, review work and workflow steps will appear here."
          }
        />
      ) : (
        <Card className="p-4">
          <ul className="space-y-3">
            {notifications.map((n) => (
              <li key={n.id} className="flex flex-wrap items-start justify-between gap-2 border-b border-border pb-3 text-sm last:border-0 last:pb-0">
                <div className="min-w-0">
                  <p className={n.read ? "text-ink-2" : "font-semibold"}>
                    {n.read ? null : <StatusPill variant="info">Unread</StatusPill>}{" "}
                    {n.text}
                  </p>
                  <p className="mt-1 text-xs text-ink-2">
                    {formatDateTime(n.createdAt)} · {n.kind}
                    {n.targetScreen ? (
                      <>
                        {" · "}
                        <Link href={n.targetScreen} className="font-semibold text-accent">Open →</Link>
                      </>
                    ) : null}
                  </p>
                </div>
                {!n.read ? (
                  <ActionForm action={markNotificationReadAction} submitLabel="Mark as read" pendingLabel="Marking…">
                    <input type="hidden" name="id" value={n.id} />
                  </ActionForm>
                ) : null}
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}
