// HealthOS auth shell — P2 login pattern: logo, two fields, one heavy
// CTA, nothing else competing. Inline errors beside the problem.
"use client";

import Link from "next/link";
import type { ReactNode } from "react";

export function AuthShell({ title, sub, children }: { title: string; sub: string; children: ReactNode }) {
  return (
    <div className="flex min-h-screen items-center justify-center bg-page px-4 py-8">
      <div className="w-full max-w-[420px]">
        <div className="mb-6 text-center">
          <Link href="/" className="text-xl font-bold text-ink hover:no-underline">
            Health<span className="text-accent">OS</span>
          </Link>
          <p className="mt-1 text-sm text-ink-2">{sub}</p>
        </div>
        <div className="rounded-lg border border-border bg-white p-5 shadow-card">
          <h1 className="text-h1">{title}</h1>
          {children}
        </div>
        <p className="mt-4 text-center text-sm text-ink-2">
          <Link href="/">← Back to the homepage</Link>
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
  "w-full rounded-md border border-border bg-white px-3 py-2 text-sm text-ink placeholder:text-ink-3 focus:border-accent focus:outline-none";

export function AuthButton({ busy, busyLabel, children }: { busy: boolean; busyLabel: string; children: ReactNode }) {
  return (
    <button
      type="submit"
      disabled={busy}
      className="inline-flex min-h-11 w-full cursor-pointer items-center justify-center rounded-md bg-accent px-4 py-2.5 text-sm font-semibold text-white hover:bg-accent-dark disabled:cursor-not-allowed disabled:opacity-50"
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
