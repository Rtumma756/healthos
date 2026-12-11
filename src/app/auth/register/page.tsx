// Sign-up — one screen (TEMPLATES.md P2: keep sign-up to one
// screen, inline validation beside the affected field). Creates a
// PENDING account: an Organization Admin reviews it before it can
// sign in, and the approved account then sets up MFA on first
// sign-in. No patient or resident details are asked for here.
"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import { AuthButton, AuthError, AuthField, AuthShell, inputCls } from "../ui";
import { Callout } from "@/components/ui";
import { MIN_PASSWORD_LENGTH } from "@/lib/auth";

type FieldErrors = Record<string, string>;

export default function RegisterPage() {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [facilityRequest, setFacilityRequest] = useState("");
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError("");
    setFieldErrors({});
    setBusy(true);
    try {
      const res = await fetch("/api/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, email, password, facilityRequest }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (data.fieldErrors) setFieldErrors(data.fieldErrors as FieldErrors);
        setError(data.error || "Could not create the account. Try again.");
        return;
      }
      setDone(true);
    } catch {
      setError("Could not reach the server. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthShell
      title="Create an account"
      sub="One operations system for clinics and care homes"
      footer="An Organization Admin reviews every new account before it can sign in. No patient or resident details are asked for here."
    >
      {done ? (
        <>
          <Callout tone="good">Thanks — your account is waiting for approval.</Callout>
          <p className="mt-3 text-sm text-ink-2">
            An Organization Admin will review your request. Once it is approved you can sign in — and you will
            be asked to set up two-factor sign-in first.
          </p>
          <p className="mt-4 text-sm text-ink-2">
            <Link href="/auth/signin">Back to sign-in</Link>
          </p>
        </>
      ) : (
        <form onSubmit={onSubmit} noValidate>
          <p className="mb-4 text-sm text-ink-2">
            Your account stays waiting for approval until an Organization Admin approves it.
          </p>
          <AuthField label="Full name" htmlFor="name">
            <input
              id="name"
              type="text"
              autoComplete="name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Amara Osei"
              className={inputCls}
              required
            />
            {fieldErrors.name ? (
              <p className="mt-1 text-sm font-medium text-bad" role="alert">{fieldErrors.name}</p>
            ) : null}
          </AuthField>
          <AuthField label="Email" htmlFor="email">
            <input
              id="email"
              type="email"
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@maplegrove.demo"
              className={inputCls}
              required
            />
            {fieldErrors.email ? (
              <p className="mt-1 text-sm font-medium text-bad" role="alert">{fieldErrors.email}</p>
            ) : null}
          </AuthField>
          <AuthField label="Password" htmlFor="password">
            <input
              id="password"
              type="password"
              autoComplete="new-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className={inputCls}
              required
            />
            <p className="mt-1 text-sm text-ink-2">At least {MIN_PASSWORD_LENGTH} characters.</p>
            {fieldErrors.password ? (
              <p className="mt-1 text-sm font-medium text-bad" role="alert">{fieldErrors.password}</p>
            ) : null}
          </AuthField>
          <AuthField label="Clinic or care home you work for" htmlFor="facilityRequest">
            <input
              id="facilityRequest"
              type="text"
              autoComplete="organization"
              value={facilityRequest}
              onChange={(e) => setFacilityRequest(e.target.value)}
              placeholder="Maple Grove LTC"
              className={inputCls}
              required
            />
            {fieldErrors.facilityRequest ? (
              <p className="mt-1 text-sm font-medium text-bad" role="alert">{fieldErrors.facilityRequest}</p>
            ) : null}
          </AuthField>
          <AuthError message={error} />
          <AuthButton busy={busy} busyLabel="Creating your account…">
            Create account
          </AuthButton>
        </form>
      )}
      {!done ? (
        <p className="mt-4 text-sm text-ink-2">
          Already have an account? <Link href="/auth/signin">Sign in</Link>
        </p>
      ) : null}
    </AuthShell>
  );
}
