"use client";

import { useRouter } from "next/navigation";

export function SignOutButton() {
  const router = useRouter();
  return (
    <button
      type="button"
      onClick={async () => {
        await fetch("/api/auth/signout", { method: "POST" }).catch(() => undefined);
        router.push("/auth/signin");
        router.refresh();
      }}
      className="inline-flex min-h-12 cursor-pointer items-center rounded-md border border-border bg-white px-3 py-1.5 text-sm font-semibold text-ink hover:bg-muted-surface"
    >
      Sign out
    </button>
  );
}
