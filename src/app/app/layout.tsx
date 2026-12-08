// Signed-in app shell — shared navigation (TEMPLATES.md W1/P3).
// Top bar: product + organisation + who is signed in. Module switcher:
// Clinic Operations / LTC Operations (shell only in Phase 1 — the
// workflows inside land in Phases 3/4). Nav: every section the user's
// role may open; sections the role cannot read are hidden (UX hint only
// — the server enforces on every route).
import Link from "next/link";
import { requireSession } from "@/lib/session";
import { getDb, isDatabaseConfigured } from "@/lib/db";
import { hasPermission } from "@/lib/permissions";
import { DemoBanner, DbNotConnected } from "@/components/ui";
import { SignOutButton } from "./signout-button";
import { unreadNotificationCount } from "@/lib/services/notifications";

export const dynamic = "force-dynamic";

const NAV: { href: string; label: string; resource: string }[] = [
  { href: "/app", label: "Dashboard", resource: "organizations" },
  { href: "/app/inbox", label: "Inbox", resource: "tasks" },
  { href: "/app/clinics", label: "Clinic Operations", resource: "referrals" },
  { href: "/app/reports", label: "Reports", resource: "referrals" },
  { href: "/app/documents", label: "Documents", resource: "documents" },
  { href: "/app/integrations", label: "Integrations", resource: "integrations" },
  { href: "/app/voice", label: "Voice", resource: "voice" },
  { href: "/app/workflows", label: "Workflows", resource: "workflows" },
  { href: "/app/tasks", label: "Tasks", resource: "tasks" },
  { href: "/app/notifications", label: "Notifications", resource: "notifications" },
  { href: "/app/organizations", label: "Organisation", resource: "organizations" },
  { href: "/app/facilities", label: "Facilities", resource: "facilities" },
  { href: "/app/locations", label: "Locations", resource: "locations" },
  { href: "/app/departments", label: "Departments", resource: "departments" },
  { href: "/app/audit", label: "Audit log", resource: "audit" },
  { href: "/app/settings", label: "Settings", resource: "roles" },
];

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  if (!isDatabaseConfigured()) {
    return (
      <div className="mx-auto max-w-5xl px-4 py-8">
        <DbNotConnected />
      </div>
    );
  }
  // requireSession() redirects itself: no session → /auth/signin,
  // MFA-pending → /auth/mfa, unenrolled org user → /auth/mfa/setup.
  // Do NOT wrap it in try/catch — catching the redirect would swallow
  // the MFA redirects (OneDocket 4a lesson: the app layout must not
  // swallow MFA redirects).
  const ctx = await requireSession();
  const db = getDb();
  const org = await db.organization.findUnique({ where: { id: ctx.user.organizationId } });
  const visibleNav = NAV.filter((n) => hasPermission(ctx.user.roles, n.resource, "read"));
  const unread = hasPermission(ctx.user.roles, "notifications", "read")
    ? await unreadNotificationCount(db, ctx).catch(() => 0)
    : 0;

  return (
    <div className="min-h-screen bg-page">
      <header className="border-b border-border bg-white">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-2 px-4 py-3">
          <div className="flex min-w-0 items-center gap-3">
            <Link href="/app" className="shrink-0 text-lg font-bold text-ink hover:no-underline">
              Health<span className="text-accent">OS</span>
            </Link>
            <span className="hidden truncate text-sm text-ink-2 min-[840px]:inline">
              {org?.name ?? "HealthOS"}
            </span>
          </div>
          <div className="flex items-center gap-3 text-sm">
            <span className="hidden truncate text-ink-2 min-[600px]:inline">
              {ctx.user.name} · {ctx.user.roles.join(", ")}
            </span>
            <SignOutButton />
          </div>
        </div>
        <div className="mx-auto max-w-6xl px-4 pb-3">
          <div className="flex gap-2" role="tablist" aria-label="Modules">
            <Link
              href="/app/clinics"
              className="rounded-full border border-accent bg-accent-tint px-3 py-1.5 text-sm font-semibold text-accent"
            >
              Clinic Operations
            </Link>
            <Link
              href="/app/ltc"
              className="rounded-full border border-border bg-white px-3 py-1.5 text-sm font-semibold text-ink"
            >
              LTC Operations
            </Link>
          </div>
        </div>
        <nav className="mx-auto max-w-6xl overflow-x-auto px-4 pb-2" aria-label="Sections">
          <ul className="flex gap-1 whitespace-nowrap">
            {visibleNav.map((n) => (
              <li key={n.href}>
                <Link
                  href={n.href}
                  className="inline-block rounded-md px-3 py-2 text-sm font-semibold text-ink-2 hover:bg-muted-surface hover:text-ink"
                >
                  {n.label}
                  {n.href === "/app/notifications" && unread > 0 ? (
                    <span className="ml-1 inline-flex min-w-5 items-center justify-center rounded-full bg-accent px-1.5 py-0.5 text-xs font-bold text-white">
                      {unread}
                    </span>
                  ) : null}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
      </header>
      <main className="mx-auto max-w-6xl px-4 py-6">
        <DemoBanner />
        {children}
      </main>
    </div>
  );
}
