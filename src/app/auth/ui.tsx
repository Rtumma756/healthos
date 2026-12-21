// HealthOS auth shell — Stage B redesign (visual only; auth logic,
// MFA flows and routes are unchanged). P2 login pattern: logo, two
// fields, one heavy CTA, nothing else competing. Inline errors beside
// the problem. Divergence from TEMPLATES.md P2, noted: the template
// assumes social login — HealthOS has none. Self-registration landed
// Dec 10, 2026 (/auth/register): new accounts start PENDING until an
// Organization Admin approves them, so the shell's footer can be
// overridden per page; the default still says accounts are reviewed
// by an Organization Admin.
"use client";

import Link from "next/link";
import type { ReactNode } from "react";

export function AuthShell({
  title,
  sub,
  children,
  footer,
}: {
  title: string;
  sub: string;
  children: ReactNode;
  footer?: string;
}) {
  return (
    <div className="hos-hero-wash flex min-h-screen items-center justify-center bg-page px-4 py-8">
      <div className="w-full max-w-[420px]">
        <div className="mb-6 text-center">
          <Link href="/" className="inline-flex min-h-11 items-center gap-2 text-xl font-bold text-navy hover:no-underline">
            <span
              aria-hidden="true"
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-accent text-lg font-bold text-on-accent"
            >
              +
            </span>
            Health<span className="text-accent">OS</span>
          </Link>
          <p className="mt-2 text-sm text-ink-2">{sub}</p>
        </div>
        <div className="rounded-xl border border-border bg-surface p-5 shadow-card sm:p-6">
          <h1 className="text-h1 text-navy">{title}</h1>
          {children}
        </div>
        <p className="mt-4 text-center text-sm text-ink-2">
          {footer ?? "New accounts are reviewed by your Organization Admin before they can sign in."}
        </p>
        <p className="mt-2 text-center text-sm font-semibold text-ink-2">
          Beta demo — synthetic data only. Not for real patient or resident
          data; PHIPA process gates are documented, not done.
        </p>
        <p className="mt-2 text-center text-sm text-ink-2">
          <Link href="/" className="inline-flex min-h-11 items-center">← Back to the homepage</Link>
        </p>
      </div>
    </div>
  );
}

export function AuthField({ label, htmlFor, children }: { label: string; htmlFor: string; children: ReactNode }) {
  return (
    <div className="mb-4">
      <label htmlFor={htmlFor} className="mb-1 block text-sm font-semibold text-ink">
        {label}
      </label>
      {children}
    </div>
  );
}

export const inputCls =
  "hos-field text-ink placeholder:text-ink-3 focus:border-accent focus:outline-none focus-visible:outline-2 focus-visible:outline-accent";

export function AuthButton({ busy, busyLabel, children }: { busy: boolean; busyLabel: string; children: ReactNode }) {
  return (
    <button
      type="submit"
      disabled={busy}
      className="inline-flex min-h-12 w-full cursor-pointer items-center justify-center rounded-md bg-accent px-4 py-2.5 text-sm font-semibold text-white hover:bg-accent-dark disabled:cursor-not-allowed disabled:opacity-50"
    >
      {busy ? busyLabel : children}
    </button>
  );
}

export function AuthError({ message }: { message: string }) {
  if (!message) return null;
  return (
    <p className="mb-4 text-sm font-medium text-bad" role="alert">
      {message}
    </p>
  );
}
