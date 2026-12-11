"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AuthButton, AuthError, AuthField, AuthShell, inputCls } from "../ui";

export default function SignInPage() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError("");
    setBusy(true);
    try {
      const res = await fetch("/api/auth/signin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error || "Sign-in failed. Try again.");
        return;
      }
      router.push(data.needsMfa ? "/auth/mfa" : "/app");
      router.refresh();
    } catch {
      setError("Could not reach the server. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthShell title="Sign in" sub="One operations system for clinics and care homes">
      <p className="mb-4 text-sm text-ink-2">
        Organisation users sign in with MFA. Your session is verified on the server — never in the browser.
      </p>
      <form onSubmit={onSubmit} noValidate>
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
        </AuthField>
        <AuthField label="Password" htmlFor="password">
          <input
            id="password"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className={inputCls}
            required
          />
        </AuthField>
        <AuthError message={error} />
        <AuthButton busy={busy} busyLabel="Signing in…">
          Sign in
        </AuthButton>
      </form>
      <p className="mt-4 text-sm text-ink-2">
        Don&apos;t have an account? <Link href="/auth/register">Create one</Link> — an Organization Admin
        reviews it before you can sign in.
      </p>
      <p className="mt-4 text-sm text-ink-2">
        Demo tenant: any <span className="font-mono">@maple-grove.demo</span> user — for example{" "}
        <span className="font-mono">admin@maple-grove.demo</span> — with the demo password. You will be asked to
        set up MFA on first sign-in.
      </p>
    </AuthShell>
  );
}
