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
import { AppBreadcrumb, AppNav } from "./app-nav";
import { unreadNotificationCount } from "@/lib/services/notifications";

export const dynamic = "force-dynamic";

const NAV: { href: string; label: string; resource: string }[] = [
  { href: "/app", label: "Dashboard", resource: "organizations" },
  { href: "/app/inbox", label: "Inbox", resource: "tasks" },
  { href: "/app/clinics", label: "Clinic Operations", resource: "referrals" },
  { href: "/app/residents", label: "Residents", resource: "residents" },
  { href: "/app/appointments", label: "Booking diary", resource: "referrals" },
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
    <div className="hos-app-surface min-h-screen">
      <div className="hos-glass-header sticky top-0 z-20 border-b border-border"><div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-2 px-4 py-3 sm:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <Link href="/app" className="shrink-0 text-lg font-bold text-navy hover:no-underline">
              Health<span className="text-accent">OS</span>
            </Link>
            <span title={org?.name ?? "HealthOS"} className="hidden max-w-[30vw] truncate text-sm text-ink-2 min-[600px]:inline min-[840px]:max-w-none">
              {org?.name ?? "HealthOS"}
            </span>
          </div>
          <div className="flex items-center gap-3 text-sm">
            <span title={`${ctx.user.name} · ${ctx.user.roles.join(", ")}`} className="max-w-[42vw] truncate text-ink-2 min-[600px]:max-w-none">
              {ctx.user.roles.join(", ")} · {ctx.user.name}
            </span>
            <SignOutButton />
          </div>
        </div>
      </div>
      <header className="border-b border-border bg-surface">
        <AppNav items={visibleNav} unread={unread} />
        <AppBreadcrumb />
      </header>
      <main className="hos-route mx-auto max-w-7xl px-4 py-6 sm:px-6">
        <DemoBanner />
        {children}
      </main>
    </div>
  );
}
