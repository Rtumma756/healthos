// HealthOS landing page — clinical-operations hero (Stage B redesign).
// Visual direction follows reference-hero.jpg: two-column hero, left
// copy + right photographic scene with a dashboard mockup built from
// REAL application components. The photo is a crop of the supplied
// reference (public/hero-clinic.jpg — clinician, plant, laptop; the
// reference's own mockup screen is cropped out). Every figure on this
// page is a canonical-seed count verified in prisma/seed.ts (expected,
// line ~1829): 5 referrals · 7 voice calls · 2 facilities · 6
// observations · 3 handovers. The reference image's numbers
// (Referrals 12, In Triage 6, Scheduled 8, Follow-up 5, RFL-1042/1043/
// 1044) are INVENTED and are never used here — the mockup queue shows
// real seeded referrals (REF-1045 open/urgent, REF-1042 open,
// REF-1046 completed) with their real statuses.
// Synthetic demo data is disclosed on the page itself.
import Link from "next/link";
import { StatusPill } from "@/components/design-system";

const FLOW = [
  {
    n: "1",
    title: "Referral",
    body: "Letters arrive, are classified, and a person verifies every field.",
    where: "Documents · Inbox",
    icon: "M9 12h6M9 16h6M13 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V9zM13 3v6h6",
  },
  {
    n: "2",
    title: "Intake & Triage",
    body: "A referral record opens. The SLA clock starts.",
    where: "Clinic Operations",
    icon: "M17 21v-2a4 4 0 0 0-4-4H7a4 4 0 0 0-4 4v2M10 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM23 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75",
  },
  {
    n: "3",
    title: "Schedule",
    body: "The appointment is booked and recorded — never booked into another system.",
    where: "Clinic Operations",
    icon: "M3 5h18M8 3v4M16 3v4M3 10h18M5 5v16h14V5",
  },
  {
    n: "4",
    title: "Coordinate Care",
    body: "Tasks, calls and handovers in one place, with the next action attached.",
    where: "Tasks · Voice · LTC Operations",
    icon: "M17 21v-2a4 4 0 0 0-4-4H7a4 4 0 0 0-4 4v2M10 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM21 11a4 4 0 1 0-4-4M21 15v4M17 19h8",
  },
  {
    n: "5",
    title: "Follow-up",
    body: "Follow-ups recorded, referral closed, the whole trail kept.",
    where: "Reports · Audit log",
    icon: "M9 11l3 3L22 4M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11",
  },
];

const MODULES = [
  {
    title: "Clinic Operations",
    icon: "M3 12a9 9 0 1 0 3-6.7M3 4v5h5M12 7v5l3 2",
    body: "Referrals, SLA, follow-ups and appointments — one record, one trail.",
  },
  {
    title: "LTC Operations",
    icon: "M12 21s-7-4.6-9.5-9A5.5 5.5 0 0 1 12 6a5.5 5.5 0 0 1 9.5 6C19 16.4 12 21 12 21z",
    body: "Observations and shift handovers, signed by both shifts and locked.",
  },
  {
    title: "Inbox",
    icon: "M4 6h16M4 12h16M4 18h10",
    body: "Everything needing attention, most urgent first, with its next action.",
  },
  {
    title: "Voice",
    icon: "M12 3a3 3 0 0 1 3 3v5a3 3 0 0 1-6 0V6a3 3 0 0 1 3-3zM5 11a7 7 0 0 0 14 0M12 18v3",
    body: "Calls and messages drafted by the system, reviewed by a person — nothing auto-filed.",
  },
  {
    title: "Integrations",
    icon: "M8 7h13M8 12h13M8 17h13M3.5 7h.01M3.5 12h.01M3.5 17h.01",
    body: "Simulated EMR and care-records sync, every record in a ledger.",
  },
  {
    title: "Reports",
    icon: "M4 20V10M10 20V4M16 20v-7M22 20H2",
    body: "Figures that link back to the lists they came from. No number without its source.",
  },
];

// Mockup stat cards — canonical demo-tenant counts only (seed.ts ~1829).
const MOCKUP_STATS = [
  { label: "Referrals", value: "5" },
  { label: "Voice calls", value: "7" },
  { label: "Observations", value: "6" },
  { label: "Handovers", value: "3" },
];

// Mockup queue — real seeded referrals with their real seed status.
const MOCKUP_QUEUE = [
  { ref: "REF-1045", where: "Neurology", pill: "Urgent", variant: "danger" as const },
  { ref: "REF-1042", where: "Cardiology", pill: "Open", variant: "info" as const },
  { ref: "REF-1046", where: "Gastroenterology", pill: "Completed", variant: "success" as const },
];

const MOCKUP_NAV = ["Home", "Referrals", "Intake & Triage", "Scheduling", "Care Coordination", "Follow-up"];

function StepIcon({ d }: { d: string }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="h-6 w-6"
    >
      <path d={d} />
    </svg>
  );
}

export default function HomePage() {
  return (
    <div className="hos-hero min-h-screen bg-page">
      <header className="hos-glass-header sticky top-0 z-20 border-b border-border">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <Link href="/" className="inline-flex min-h-11 items-center text-lg font-bold text-navy">
            Health<span className="text-accent">OS</span>
          </Link>
          <nav className="flex items-center gap-4 text-sm" aria-label="Product">
            <Link href="/auth/signin" className="hidden min-h-11 items-center font-semibold text-ink-2 hover:text-accent min-[600px]:inline-flex">
              Clinic Operations
            </Link>
            <Link href="/auth/signin" className="hidden min-h-11 items-center font-semibold text-ink-2 hover:text-accent min-[600px]:inline-flex">
              Long-Term Care
            </Link>
            <Link href="#how-it-works" className="inline-flex min-h-11 items-center font-semibold text-ink-2 hover:text-accent">
              How It Works
            </Link>
            <Link
              href="/auth/signin"
              className="inline-flex min-h-12 items-center rounded-full border border-accent bg-surface px-4 py-2 text-sm font-semibold text-accent hover:bg-muted-surface"
            >
              Sign In
            </Link>
          </nav>
        </div>
      </header>

      <main className="mx-auto max-w-7xl px-4 pb-16 sm:px-6">
        <section className="hos-hero-wash -mx-4 px-4 pt-12 pb-14 sm:-mx-6 sm:px-6 md:pt-20 md:pb-20">
          <div className="mx-auto grid max-w-7xl items-center gap-12 lg:grid-cols-[1.05fr_1fr]">
            <div>
              <p className="inline-flex rounded-full bg-accent-tint px-3 py-1 text-xs font-bold text-accent">
                Clinical Operations Platform · Beta demo
              </p>
              <h1 className="mt-4 text-[40px] leading-[1.05] font-bold tracking-tight text-navy md:text-[64px]">
                Less administration.
                <br />
                <span className="text-accent">
                  More time for{" "}
                  <span className="underline decoration-teal decoration-[3px] underline-offset-4">care.</span>
                </span>
              </h1>
              <p className="mt-5 max-w-xl text-lg text-ink-2">
                Connect referrals, appointments, care coordination and follow-ups in one simple workspace.
              </p>
              <div className="mt-6 flex flex-wrap items-center gap-3">
                <Link
                  href="/auth/signin"
                  className="inline-flex min-h-12 items-center rounded-full bg-accent px-5 py-2.5 text-sm font-semibold text-on-accent hover:bg-accent-dark"
                >
                  Explore Demo →
                </Link>
                <Link
                  href="#how-it-works"
                  className="inline-flex min-h-12 items-center rounded-full border border-border bg-surface px-5 py-2.5 text-sm font-semibold text-ink hover:bg-muted-surface"
                >
                  How It Works
                </Link>
              </div>
              <p className="mt-4 max-w-lg text-sm text-ink-2">
                Demo tenant: sign in with any <span className="font-mono">@maple-grove.demo</span> user — for
                example <span className="font-mono">admin@maple-grove.demo</span> — with the demo password. You
                will be asked to set up MFA on first sign-in.
              </p>
            </div>

            <div aria-label="HealthOS dashboard preview — demo tenant, synthetic data">
              <div className="overflow-hidden rounded-[28px] border border-border shadow-modal">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src="/hero-clinic.jpg"
                  alt="A clinician at a desk with a laptop, reviewing care coordination"
                  className="h-[260px] w-full object-cover object-[50%_18%] sm:h-[320px] lg:h-[340px]"
                />
              </div>
              <div className="hos-card relative z-10 mx-3 -mt-20 rounded-[24px] border border-border bg-surface p-5 shadow-modal sm:mx-6">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-sm font-bold text-navy">
                    Health<span className="text-accent">OS</span>
                    <span className="ml-2 font-semibold text-ink-2">Care Workflow</span>
                  </p>
                  <span className="rounded-full bg-accent-tint px-2 py-0.5 text-xs font-bold text-accent">
                    Demo tenant
                  </span>
                </div>
                <div className="mt-3 flex gap-3">
                  <ul className="hidden w-32 shrink-0 flex-col gap-1 border-r border-border pr-3 text-xs font-semibold text-ink-2 sm:flex" aria-hidden="true">
                    {MOCKUP_NAV.map((item, i) => (
                      <li
                        key={item}
                        className={i === 0 ? "rounded-md bg-accent px-2 py-1.5 text-on-accent" : "px-2 py-1.5"}
                      >
                        {item}
                      </li>
                    ))}
                  </ul>
                  <div className="min-w-0 flex-1">
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                      {MOCKUP_STATS.map((s) => (
                        <div key={s.label} className="rounded-lg bg-muted-surface px-2 py-2">
                          <p className="text-xs font-semibold text-ink-2">{s.label}</p>
                          <p className="text-xl leading-tight font-bold text-navy">{s.value}</p>
                        </div>
                      ))}
                    </div>
                    <p className="mt-3 text-xs font-bold text-ink">My Referral Queue</p>
                    <ul className="mt-1 divide-y divide-border">
                      {MOCKUP_QUEUE.map((q) => (
                        <li key={q.ref} className="flex items-center justify-between gap-2 py-1.5 text-sm">
                          <span>
                            <span className="font-mono font-semibold text-ink">{q.ref}</span>{" "}
                            <span className="text-ink-2">· {q.where}</span>
                          </span>
                          <StatusPill variant={q.variant}>{q.pill}</StatusPill>
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>
                <p className="mt-2 text-xs text-ink-3">
                  Figures are the demo tenant&apos;s seeded counts — synthetic data, audited end to end.
                </p>
              </div>
            </div>
          </div>
        </section>

                <section aria-label="Trust and honesty" className="hos-trust-strip hos-card mt-2 grid gap-3 border border-border p-5 text-center shadow-card sm:grid-cols-3">
          <p className="text-sm font-semibold text-navy">Human review required<span className="block font-normal text-ink-2">Nothing auto-filed, ever.</span></p>
          <p className="text-sm font-semibold text-navy">Every figure has its source<span className="block font-normal text-ink-2">Counts link back to their lists.</span></p>
          <p className="text-sm font-semibold text-navy">Synthetic demo data<span className="block font-normal text-ink-2">No real patient information. PHIPA gates documented, not claimed done.</span></p>
        </section>

<section id="how-it-works" aria-label="How it works" className="scroll-mt-20 pt-4">
          <h2 className="text-center text-h2">One flow, referral to follow-up</h2>
          <ol className="mt-6 flex flex-col items-stretch gap-3 md:flex-row md:items-stretch md:gap-0">
            {FLOW.map((s, i) => (
              <li key={s.n} className="contents">
                <div
                  className="hos-stagger hos-card flex-1 border border-border bg-surface p-5 text-center shadow-card md:min-w-0"
                  style={{ animationDelay: `${i * 90}ms` }}
                >
                  <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-accent-tint text-accent">
                    <StepIcon d={s.icon} />
                  </span>
                  <h3 className="mt-3 text-navy">{s.title}</h3>
                  <p className="mt-1 text-sm text-ink-2">{s.body}</p>
                  <p className="mt-2 text-micro text-ink-3">{s.where}</p>
                </div>
                {i < FLOW.length - 1 ? (
                  <span
                    aria-hidden="true"
                    className="flex items-center justify-center py-1 text-lg font-bold text-accent md:w-7 md:shrink-0 md:py-0"
                  >
                    <span className="md:hidden">↓</span>
                    <span className="hidden md:inline">→</span>
                  </span>
                ) : null}
              </li>
            ))}
          </ol>
          <p className="mt-4 text-center text-xs text-ink-3">
            ⓘ Demo uses synthetic data. Human review required.
          </p>
        </section>

        <section id="whats-inside" className="mt-12 scroll-mt-20" aria-label="Inside HealthOS">
          <h2 className="text-center text-h2">What&apos;s inside</h2>
          <div className="hos-tablet-grid mt-6 grid gap-5 md:grid-cols-3">
            {MODULES.map((m) => (
              <div key={m.title} className="hos-card border border-border bg-surface p-6 shadow-card">
                <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-accent-tint text-accent">
                  <StepIcon d={m.icon} />
                </span>
                <h3 className="mt-4 text-navy">{m.title}</h3>
                <p className="mt-1 text-sm text-ink-2">{m.body}</p>
              </div>
            ))}
          </div>
          <p className="mt-4 text-center text-xs text-ink-3">
            In the demo tenant: 5 referrals · 7 voice calls · 2 facilities · 6
            observations · 3 handovers — synthetic data, audited end to end.
          </p>
          <p className="mt-2 text-center text-xs text-ink-3">
            Synthetic demo data — no real patient or resident information.
            HealthOS is never the authoritative clinical record.
          </p>
        </section>
      </main>

      <footer className="border-t border-border bg-surface">
        <div className="mx-auto max-w-7xl px-4 py-5 text-xs text-ink-3 sm:px-6">
          HealthOS Beta demo — synthetic data only, not for real patient or
          resident data. Free tier only. PHIPA gates (PIA, breach-response process,
          PHIPA agreement, facility approval) are documented process gates, not
          done — see PHIPA-GATES.md.
        </div>
      </footer>
    </div>
  );
}
