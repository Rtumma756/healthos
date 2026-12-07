"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { AuthButton, AuthError, AuthField, AuthShell, inputCls } from "../ui";

export default function MfaPage() {
  const router = useRouter();
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError("");
    setBusy(true);
    try {
      const res = await fetch("/api/auth/mfa/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error || "That code did not match. Try again.");
        return;
      }
      router.push("/app");
      router.refresh();
    } catch {
      setError("Could not reach the server. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthShell title="Two-factor check" sub="One operations system for clinics and care homes">
      <p className="mb-4 text-sm text-ink-2">
        Enter the 6-digit code from your authenticator app. A backup code works too — each one can be used once.
      </p>
      <form onSubmit={onSubmit} noValidate>
        <AuthField label="Code" htmlFor="code">
          <input
            id="code"
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            placeholder="123 456"
            className={inputCls}
            required
          />
        </AuthField>
        <AuthError message={error} />
        <AuthButton busy={busy} busyLabel="Checking…">
          Verify and continue
        </AuthButton>
      </form>
      <p className="mt-4 text-sm text-ink-2">
        Lost your authenticator? Ask your Organization Admin to reset your MFA — there is no self-service bypass.
      </p>
    </AuthShell>
  );
}
