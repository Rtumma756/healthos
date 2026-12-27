import type { NextConfig } from "next";

// Audit fix round, Dec 21, 2026: security response headers.
// Production previously served only Vercel's HSTS. The CSP below is
// deliberately honest about Next.js: the framework's inline bootstrap /
// RSC payload scripts and inline styles require 'unsafe-inline' for
// script-src and style-src unless a per-request nonce pipeline is built
// (recorded as a residual in QA-REPORT-2026-12-21-audit.md). Everything
// else is locked down: no framing, no plugins/objects, no foreign form
// posts, no base-tag hijack, same-origin connections only (all browser
// fetches in this app are same-origin; Groq/Twilio/Supabase calls are
// server-side). img/media allow data:/blob: for the MFA QR code, the
// generated avatar SVG, and in-browser voice-note playback.
const isDev = process.env.NODE_ENV === "development";

const contentSecurityPolicy = [
  "default-src 'self'",
  // 'unsafe-eval' is development-only (React Refresh / HMR); production
  // Next.js does not need it.
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "media-src 'self' blob: data:",
  "worker-src 'self' blob:",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "object-src 'none'",
  "form-action 'self'",
].join("; ");

const securityHeaders = [
  { key: "Content-Security-Policy", value: contentSecurityPolicy },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  {
    key: "Permissions-Policy",
    // Voice notes need the microphone on this origin only. No camera,
    // geolocation, payment, or USB anywhere in HealthOS.
    value: "camera=(), microphone=(self), geolocation=(), payment=(), usb=()",
  },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  { key: "Cross-Origin-Resource-Policy", value: "same-origin" },
  { key: "X-DNS-Prefetch-Control", value: "off" },
];

const nextConfig: NextConfig = {
  // No build-time database access: pages that need the DB are dynamic and
  // render a plain "database not connected" state when DATABASE_URL is
  // absent (see src/lib/db.ts). Nothing in the build calls getDb().
  reactStrictMode: true,
  poweredByHeader: false,
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default nextConfig;
