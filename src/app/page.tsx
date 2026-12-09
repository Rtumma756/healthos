// HealthOS landing page — clinical-operations hero (Phase 6 app).
// One screen, one purpose: show the clinic flow as one clean visual
// story and get the user signed in. The app itself stays behind
// sign-in, unchanged. Every figure on this page is a canonical-seed
// count verified in prisma/seed.ts (expected, line ~1829); nothing
// here is invented, and no patient or resident is named.
// Synthetic demo data is disclosed on the page itself.
import Link from "next/link";

const FLOW = [
  {
    n: "1",
    title: "Referrals in",
    body: "Letters arrive, are classified, and a person verifies every field.",
    where: "Documents · Inbox",
  },
  {
    n: "2",
    title: "Triage & intake",
    body: "A referral record opens. The SLA clock starts.",
    where: "Clinic Operations",
  },
  {
    n: "3",
    title: "Schedule",
    body: "The appointment is booked and recorded — never booked into another system.",
    where: "Clinic Operations",
  },
  {
    n: "4",
    title: "Coordinate care",
    body: "Tasks, calls and handovers in one place, with the next action attached.",
    where: "Tasks · Voice · LTC Operations",
  },
  {
    n: "5",
    title: "Follow up",
    body: "Follow-ups recorded, referral closed, the whole trail kept.",
    where: "Reports · Audit log",
  },
];

const MODULES = [
  {
    title: "Clinic Operations",
    body: "Referrals, SLA, follow-ups and appointments — one record, one trail.",
  },
  {
    title: "LTC Operations",
    body: "Observations and shift handovers, signed by both shifts and locked.",
  },
  {
    title: "Inbox",
    body: "Everything needing attention, most urgent first, with its next action.",
  },
  {
    title: "Voice",
    body: "Calls and messages drafted by the system, reviewed by a person — nothing auto-filed.",
  },
  {
    title: "Integrations",
    body: "Simulated EMR and care-records sync, every record in a ledger.",
  },
  {
    title: "Reports",
    body: "Figures that link back to the lists they came from. No number without its source.",
  },
];

export default function HomePage() {
  return (
    <div className="hos-hero min-h-screen bg-page">
      <header className="sticky top-0 z-10 border-b border-border bg-surface">
        <div className="mx-auto flex max-w-5xl items-center justify-between px-4 py-3">
          <a href="/" className="text-lg font-bold text-ink">
            Health<span className="text-accent">OS</span>
          </a>
          <nav className="flex items-center gap-4 text-sm">
            <Link href="/auth/signin" className="font-semibold text-accent">
              Sign in
            </Link>
          </nav>
        </div>
      </header>

      <main className="mx-auto max-w-5xl px-4 pb-16">
        <section className="py-10 text-center md:py-16">
          <p className="text-xs font-bold tracking-widest text-accent uppercase">
            Clinical Operations
          </p>
          <h1 className="mx-auto mt-2 max-w-2xl text-display leading-tight">
            Clinical operations, simplified.
          </h1>
          <p className="mx-auto mt-3 max-w-xl text-base text-ink-2">
            One flow from referral to follow-up — for family clinics and
            long-term care homes. Nothing hidden, nothing auto-filed, a
            person always confirms.
          </p>
          <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
            <Link
              href="/auth/signin"
              className="inline-flex min-h-11 items-center rounded-md bg-accent px-5 py-2.5 text-sm font-semibold text-on-accent hover:bg-accent-dark"
            >
              Sign in
            </Link>
            <Link
              href="/auth/signin"
              className="inline-flex min-h-11 items-center rounded-md border border-border bg-surface px-5 py-2.5 text-sm font-semibold text-ink hover:bg-muted-surface"
            >
              Try the demo tenant
            </Link>
          </div>
          <p className="mt-4 text-xs text-ink-3">
            Synthetic demo data — no real patient or resident information.
            HealthOS is never the authoritative clinical record.
          </p>
        </section>

        <section aria-label="The clinic flow">
          <h2 className="text-center text-h2">One flow, referral to follow-up</h2>
          <ol className="mt-4 flex flex-col items-stretch md:flex-row md:items-stretch">
            {FLOW.map((s, i) => (
              <li key={s.n} className="contents">
                <div className="flex-1 rounded-lg border border-border bg-surface p-4 shadow-card md:min-w-0">
                  <span className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-accent-tint text-sm font-bold text-accent">
                    {s.n}
                  </span>
                  <h3 className="mt-3">{s.title}</h3>
                  <p className="mt-1 text-sm text-ink-2">{s.body}</p>
                  <p className="mt-2 text-micro text-ink-3">{s.where}</p>
                </div>
                {i < FLOW.length - 1 ? (
                  <span
                    aria-hidden="true"
                    className="flex items-center justify-center py-1 text-lg text-ink-3 md:w-7 md:shrink-0 md:py-0"
                  >
                    <span className="md:hidden">↓</span>
                    <span className="hidden md:inline">→</span>
                  </span>
                ) : null}
              </li>
            ))}
          </ol>
          <p className="mt-3 text-center text-xs text-ink-3 md:hidden">
            Referrals in → Triage &amp; intake → Schedule → Coordinate care → Follow up
          </p>
        </section>

        <section className="mt-10" aria-label="Inside HealthOS">
          <h2 className="text-center text-h2">What&apos;s inside</h2>
          <div className="mt-4 grid gap-4 md:grid-cols-3">
            {MODULES.map((m) => (
              <div key={m.title} className="rounded-lg border border-border bg-surface p-4 shadow-card">
                <h3>{m.title}</h3>
                <p className="mt-1 text-sm text-ink-2">{m.body}</p>
              </div>
            ))}
          </div>
          <p className="mt-4 text-center text-xs text-ink-3">
            In the demo tenant: 5 referrals · 7 voice calls · 2 facilities · 6
            observations · 3 handovers — synthetic data, audited end to end.
          </p>
        </section>
      </main>

      <footer className="border-t border-border bg-surface">
        <div className="mx-auto max-w-5xl px-4 py-4 text-xs text-ink-3">
          HealthOS — free tier only. PHIPA gates (PIA, breach-response process,
          PHIPA agreement, facility approval) are documented process gates, not
          done — see PHIPA-GATES.md.
        </div>
      </footer>
    </div>
  );
}
