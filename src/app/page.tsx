// HealthOS landing page — W6 (one goal, one page) + P1 (3-step).
// One screen, one purpose: explain what HealthOS does and get the user
// signed in. Synthetic demo data is disclosed on the page itself.
import Link from "next/link";

const STEPS = [
  { n: "1", title: "Sign in", body: "Your organisation account, protected by MFA. One login works for the clinic and the care home." },
  { n: "2", title: "See what needs attention", body: "Tasks, handovers and documents in one place — the most urgent thing first, with its next action attached." },
  { n: "3", title: "Do the work, leave a trail", body: "Every action is recorded with who did it and when. Nothing is auto-filed; a person always confirms." },
];

export default function HomePage() {
  return (
    <div className="min-h-screen bg-page">
      <header className="sticky top-0 z-10 border-b border-border bg-white">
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
          <h1 className="mx-auto max-w-2xl text-display leading-tight">
            One operations system for clinics and care homes.
          </h1>
          <p className="mx-auto mt-3 max-w-xl text-base text-ink-2">
            Tasks, handovers, documents and workflows — shared across Clinic Operations and LTC Operations,
            with real sign-in, real permissions, and an audit trail on everything.
          </p>
          <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
            <Link
              href="/auth/signin"
              className="inline-flex min-h-11 items-center rounded-md bg-accent px-5 py-2.5 text-sm font-semibold text-white hover:bg-accent-dark"
            >
              Sign in
            </Link>
            <Link
              href="/auth/signin"
              className="inline-flex min-h-11 items-center rounded-md border border-border bg-white px-5 py-2.5 text-sm font-semibold text-ink hover:bg-muted-surface"
            >
              Try the demo tenant
            </Link>
          </div>
          <p className="mt-4 text-xs text-ink-3">
            Synthetic demo data — no real patient or resident information. HealthOS is never the authoritative clinical record.
          </p>
        </section>

        <section aria-label="How it works">
          <h2 className="text-center text-h2">How it works — in 3 steps</h2>
          <div className="mt-4 grid gap-4 md:grid-cols-3">
            {STEPS.map((s) => (
              <div key={s.n} className="rounded-lg border border-border bg-white p-4 shadow-card">
                <span className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-accent text-sm font-bold text-white">
                  {s.n}
                </span>
                <h3 className="mt-3">{s.title}</h3>
                <p className="mt-1 text-sm text-ink-2">{s.body}</p>
              </div>
            ))}
          </div>
        </section>

        <section className="mt-10" aria-label="What is built in Phase 1">
          <h2 className="text-center text-h2">What is here now (Phase 1)</h2>
          <div className="mt-4 grid gap-4 md:grid-cols-2">
            <div className="rounded-lg border border-border bg-white p-4 shadow-card">
              <h3>Shared foundation</h3>
              <p className="mt-1 text-sm text-ink-2">
                Organisations, facilities, locations and departments — with tenant isolation proven by tests,
                roles enforced on the server, and a hash-chained audit log.
              </p>
            </div>
            <div className="rounded-lg border border-border bg-white p-4 shadow-card">
              <h3>Coming next (Phase 2)</h3>
              <p className="mt-1 text-sm text-ink-2">
                Unified inbox, document review, the workflow engine, and task management across shifts.
                Clinic and LTC workflows follow in Phases 3 and 4.
              </p>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-border bg-white">
        <div className="mx-auto max-w-5xl px-4 py-4 text-xs text-ink-3">
          HealthOS — Phase 1 shared foundation. Free tier only. PHIPA gates (PIA, breach-response process,
          PHIPA agreement, facility approval) are documented process gates, not done — see PHIPA-GATES.md.
        </div>
      </footer>
    </div>
  );
}
