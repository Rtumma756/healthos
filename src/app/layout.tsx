import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "HealthOS (Beta demo) — clinical operations, simplified",
  description:
    "Beta demo with synthetic data only — not for real patient or resident data. PHIPA process gates (PIA, breach-response process, PHIPA agreement, facility approval) are documented, not done. One flow from referral to follow-up for family clinics and long-term care homes.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
