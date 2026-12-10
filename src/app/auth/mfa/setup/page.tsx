// MFA setup — 3 steps (W4): 1 scan the code → 2 enter a code to confirm
// → 3 save your backup codes. Forced on first sign-in for every org user.
"use client";

import { useEffect, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { AuthButton, AuthError, AuthField, AuthShell, inputCls } from "../../ui";
import { Callout, Stepper } from "@/components/ui";

function NavButton({ onClick, children }: { onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex min-h-12 w-full cursor-pointer items-center justify-center rounded-md bg-accent px-4 py-2.5 text-sm font-semibold text-white hover:bg-accent-dark"
    >
      {children}
    </button>
  );
}

export default function MfaSetupPage() {
  const router = useRouter();
  const [step, setStep] = useState(1);
  const [secret, setSecret] = useState("");
  const [qrCode, setQrCode] = useState("");
  const [code, setCode] = useState("");
  const [backupCodes, setBackupCodes] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState("");

  useEffect(() => {
    fetch("/api/auth/mfa/setup-begin")
      .then((r) => r.json())
      .then((data) => {
        if (data.error) setLoadError(data.error);
        else {
          setSecret(data.secret);
          setQrCode(data.qrCode);
        }
      })
      .catch(() => setLoadError("Could not reach the server. Try again."));
  }, []);

  async function onVerify(e: FormEvent) {
    e.preventDefault();
    setError("");
    setBusy(true);
    try {
      const res = await fetch("/api/auth/mfa/setup-complete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ secret, code }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error || "That code did not match. Try again.");
        return;
      }
      setBackupCodes(data.backupCodes ?? []);
      setStep(3);
    } catch {
      setError("Could not reach the server. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthShell title="Set up two-factor sign-in" sub="One operations system for clinics and care homes">
      <Stepper steps={["Scan the code", "Confirm a code", "Save backup codes"]} current={step} />
      {loadError ? (
        <Callout tone="bad">{loadError}</Callout>
      ) : step === 1 ? (
        <>
          <p className="mb-3 text-sm text-ink-2">
            Open your authenticator app (Google Authenticator, Microsoft Authenticator, 1Password, or similar)
            and scan this code.
          </p>
          {qrCode ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={qrCode} alt="QR code to add HealthOS to your authenticator app" className="mx-auto mb-3 h-44 w-44" />
          ) : (
            <p className="mb-3 text-sm text-ink-2">Loading your code…</p>
          )}
          <p className="mb-4 text-sm text-ink-2">
            Can’t scan? Enter this key by hand: <span className="font-mono font-semibold text-ink">{secret || "…"}</span>
          </p>
          <NavButton onClick={() => setStep(2)}>I’ve added it — next</NavButton>
        </>
      ) : step === 2 ? (
        <form onSubmit={onVerify} noValidate>
          <p className="mb-3 text-sm text-ink-2">
            Enter the 6-digit code your authenticator app shows for HealthOS. This proves the setup worked.
          </p>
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
            Verify and finish setup
          </AuthButton>
        </form>
      ) : (
        <>
          <Callout tone="good">Two-factor sign-in is on. Keep these backup codes somewhere safe.</Callout>
          <p className="mt-3 text-sm text-ink-2">
            Each code works once, if you lose your authenticator. They are shown only here — save them now.
          </p>
          <ul className="mt-3 grid grid-cols-2 gap-2 font-mono text-sm">
            {backupCodes.map((c) => (
              <li key={c} className="rounded border border-border bg-muted-surface px-2 py-1 text-center">
                {c}
              </li>
            ))}
          </ul>
          <div className="mt-4">
            <NavButton
              onClick={() => {
                router.push("/app");
                router.refresh();
              }}
            >
              I’ve saved them — go to HealthOS
            </NavButton>
          </div>
        </>
      )}
    </AuthShell>
  );
}
