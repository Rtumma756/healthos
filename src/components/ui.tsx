// HealthOS UI primitives — small, plain, shared by every screen.
// Patterns: TEMPLATES.md P3 (dashboard), P5 (list), P6 (detail),
// W4 (forms/wizards), P10 (empty + error states). Status is never
// colour alone — every status carries readable text.
import type { ReactNode } from "react";

export function Callout({ tone, children }: { tone: "info" | "warn" | "bad" | "good" | "green"; children: ReactNode }) {
  const styles: Record<string, string> = {
    info: "border-info bg-info-bg text-info",
    warn: "border-warn bg-warn-bg text-warn",
    bad: "border-bad bg-bad-bg text-bad",
    good: "border-good bg-good-bg text-good",
    green: "border-good bg-good-bg text-good",
  };
  return (
    <div className={`rounded-lg border px-3 py-2 text-sm ${styles[tone]}`} role="status">
      {children}
    </div>
  );
}

export function Card({ children, className = "", id }: { children: ReactNode; className?: string; id?: string }) {
  return <div id={id} className={`hos-card border border-border bg-surface shadow-card ${className}`}>{children}</div>;
}

export function PageHeader({ title, sub, action }: { title: string; sub?: string; action?: ReactNode }) {
  return (
    <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0">
        <h1 className="text-navy">{title}</h1>
        {sub ? <p className="mt-1 text-sm text-ink-2">{sub}</p> : null}
      </div>
      {action}
    </div>
  );
}

export function EmptyState({ title, body, action }: { title: string; body: string; action?: ReactNode }) {
  return (
    <Card className="px-4 py-8 text-center">
      <h2 className="text-h2">{title}</h2>
      <p className="mx-auto mt-1 max-w-md text-sm text-ink-2">{body}</p>
      {action ? <div className="mt-4">{action}</div> : null}
    </Card>
  );
}

export function PrimaryButton({
  children,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="submit"
      className="inline-flex min-h-12 cursor-pointer items-center justify-center rounded-md bg-accent px-4 py-2 text-sm font-semibold text-white hover:bg-accent-dark disabled:cursor-not-allowed disabled:opacity-50"
      {...props}
    >
      {children}
    </button>
  );
}

export function SecondaryButton({
  children,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="submit"
      className="inline-flex min-h-12 cursor-pointer items-center justify-center rounded-md border border-border bg-white px-4 py-2 text-sm font-semibold text-ink hover:bg-muted-surface disabled:cursor-not-allowed disabled:opacity-50"
      {...props}
    >
      {children}
    </button>
  );
}

export function TextLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} className="inline-flex min-h-11 items-center font-semibold text-accent hover:underline">
      {children}
    </a>
  );
}

/** 3-step indicator (W4): current step named, one step per screen. */
export function Stepper({ steps, current }: { steps: string[]; current: number }) {
  return (
    <ol className="mb-4 flex items-center gap-2" aria-label="Progress">
      {steps.map((label, i) => {
        const n = i + 1;
        const done = n < current;
        const active = n === current;
        return (
          <li key={label} className="flex min-w-0 flex-1 items-center gap-2">
            <span
              className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-bold ${
                active ? "bg-accent text-white" : done ? "bg-good text-white" : "border border-border bg-white text-ink-2"
              }`}
              aria-current={active ? "step" : undefined}
            >
              {done ? "✓" : n}
            </span>
            <span className={`truncate text-xs font-semibold ${active ? "text-ink" : "text-ink-2"}`}>{label}</span>
            {i < steps.length - 1 ? <span className="h-px flex-1 bg-border" aria-hidden="true" /> : null}
          </li>
        );
      })}
    </ol>
  );
}

/** Synthetic-data banner — on every signed-in screen (PHIPA discipline). */
export function DemoBanner() {
  return (
    <div className="mb-4 rounded-2xl border border-warn bg-warn-bg px-4 py-3 text-sm text-warn shadow-card">
      Beta demo — synthetic data only. No real patient or resident information, and nothing here is a clinical record. PHIPA process gates are documented, not done (see PHIPA-GATES.md).
    </div>
  );
}

/** "Database not connected" state — shown when no DATABASE_URL is set.
    Never fake data. */
export function DbNotConnected() {
  return (
    <EmptyState
      title="No database connected yet"
      body="HealthOS needs its hosted database before it can sign anyone in or show organisation data. The database step is a one-time setup — see HOSTED-DB-WIRING.md in the repo."
      action={<TextLink href="/">Back to the home page</TextLink>}
    />
  );
}
