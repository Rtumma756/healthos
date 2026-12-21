// Signed-in app navigation — Stage B redesign.
// Client component so the active section, the active module and the
// breadcrumb follow the real route (usePathname). Every nav item,
// route and permission is exactly as the server layout passes it in —
// this component only styles, never filters. Status is never colour
// alone: the active item carries an aria-current label and a visible
// tint + underline, and the unread badge is a number, not a dot.
"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";

export type NavItem = { href: string; label: string };

const CRUMB_LABELS: Record<string, string> = {
  inbox: "Inbox",
  clinics: "Clinic Operations",
  appointments: "Booking diary",
  referrals: "Referral",
  residents: "Residents",
  reports: "Reports",
  documents: "Documents",
  integrations: "Integrations",
  jobs: "Sync job",
  voice: "Voice",
  calls: "Call",
  workflows: "Workflows",
  tasks: "Tasks",
  notifications: "Notifications",
  organizations: "Organisation",
  facilities: "Facilities",
  locations: "Locations",
  departments: "Departments",
  audit: "Audit log",
  settings: "Settings",
  ltc: "LTC Operations",
  observations: "Observations",
  handovers: "Handovers",
  new: "New",
};

function crumbLabel(segment: string): string {
  if (CRUMB_LABELS[segment]) return CRUMB_LABELS[segment];
  // Dynamic ids (uuids) never name a person or record in the crumb.
  return "Detail";
}

// BUG-M1: some intermediate segments have no list page of their own — the
// collection lives on the parent route. A crumb built from raw URL segments
// would link to a route that does not exist (and Next prefetches it, firing a
// 404 RSC request on every detail-page visit). Map those prefixes to the real
// parent route instead. Never invent a route: anything not listed here keeps
// its segment-built href, which is a real page.
const CRUMB_HREF_OVERRIDES: Record<string, string> = {
  "/app/clinics/referrals": "/app/clinics",
  "/app/voice/calls": "/app/voice",
  "/app/ltc/observations": "/app/ltc",
};

function crumbHref(href: string): string {
  if (CRUMB_HREF_OVERRIDES[href]) return CRUMB_HREF_OVERRIDES[href];
  // /app/integrations/[id]/jobs has no jobs list page; the parent is the
  // integration detail page itself.
  const jobs = href.match(/^(\/app\/integrations\/[^/]+)\/jobs$/);
  if (jobs) return jobs[1];
  return href;
}

export function AppBreadcrumb() {
  const pathname = usePathname() ?? "/app";
  const segments = pathname.split("/").filter((s) => s !== "" && s !== "app");
  const crumbs: { label: string; href: string | null }[] = [{ label: "Dashboard", href: "/app" }];
  let href = "/app";
  segments.forEach((seg, i) => {
    href += `/${seg}`;
    crumbs.push({ label: crumbLabel(seg), href: i === segments.length - 1 ? null : crumbHref(href) });
  });
  return (
    <nav aria-label="Breadcrumb" className="border-t border-border bg-surface">
      <ol className="mx-auto flex max-w-7xl flex-wrap items-center gap-1 px-4 text-sm sm:px-6">
        {crumbs.map((c, i) => (
          <li key={`${c.label}-${i}`} className="flex items-center gap-1">
            {i > 0 ? (
              <span aria-hidden="true" className="text-ink-3">
                /
              </span>
            ) : null}
            {c.href ? (
              <Link href={c.href} className="inline-flex min-h-11 items-center px-1 font-semibold text-accent">
                {c.label}
              </Link>
            ) : (
              <span aria-current="page" className="font-semibold text-ink">
                {c.label}
              </span>
            )}
          </li>
        ))}
      </ol>
    </nav>
  );
}

export function AppNav({ items, unread }: { items: NavItem[]; unread: number }) {
  const pathname = usePathname() ?? "/app";
  const navRef = useRef<HTMLElement>(null);
  useEffect(() => {
    navRef.current
      ?.querySelector('[aria-current="page"]')
      ?.scrollIntoView({ block: "nearest", inline: "center" });
  }, [pathname]);
  const isActive = (href: string) =>
    href === "/app" ? pathname === "/app" : pathname === href || pathname.startsWith(`${href}/`);
  const clinicActive = pathname.startsWith("/app/clinics");
  const ltcActive = pathname.startsWith("/app/ltc");

  const moduleCls = (active: boolean) =>
    active
      ? "inline-flex min-h-12 items-center rounded-full border border-accent bg-accent px-3 py-1.5 text-sm font-semibold text-white"
      : "inline-flex min-h-12 items-center rounded-full border border-border bg-surface px-3 py-1.5 text-sm font-semibold text-ink hover:bg-muted-surface";

  return (
    <>
      <div className="mx-auto max-w-7xl px-4 pb-3 sm:px-6">
        <div className="flex gap-2" role="tablist" aria-label="Modules">
          <Link
            href="/app/clinics"
            role="tab"
            aria-selected={clinicActive}
            className={moduleCls(clinicActive)}
          >
            Clinic Operations
          </Link>
          <Link href="/app/ltc" role="tab" aria-selected={ltcActive} className={moduleCls(ltcActive)}>
            LTC Operations
          </Link>
        </div>
      </div>
      <nav ref={navRef} className="hos-nav-scroll mx-auto max-w-7xl px-4 pb-2 sm:px-6" aria-label="Sections">
        <ul className="flex w-max gap-1 min-[1024px]:w-auto min-[1024px]:flex-wrap">
          {items.map((n) => {
            const active = isActive(n.href);
            return (
              <li key={n.href}>
                <Link
                  href={n.href}
                  aria-current={active ? "page" : undefined}
                  className={
                    active
                      ? "inline-flex min-h-12 shrink-0 items-center whitespace-nowrap rounded-full bg-accent-tint px-3 py-2 text-sm font-semibold text-accent underline decoration-accent decoration-2 underline-offset-4"
                      : "inline-flex min-h-12 shrink-0 items-center whitespace-nowrap rounded-full px-3 py-2 text-sm font-semibold text-ink-2 hover:bg-muted-surface hover:text-ink"
                  }
                >
                  {n.label}
                  {n.href === "/app/notifications" && unread > 0 ? (
                    <span className="ml-1 inline-flex min-w-5 items-center justify-center rounded-full bg-accent px-1.5 py-0.5 text-xs font-bold text-white">
                      {unread}
                    </span>
                  ) : null}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>
    </>
  );
}
