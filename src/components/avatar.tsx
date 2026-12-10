// Person avatar — fully LOCAL deterministic avatar, no network fetch.
// The avatar is an SVG generated from the name seed: a stable tinted
// background (from the redesign token palette) + bold initials, in the
// same visual language as before (tinted circular background, bold
// initials, same sizes). A default ALWAYS renders: the initials are
// baked into the SVG itself, so there is no loading state, no error
// state and no missing-URL path. Empty name → "?" — never a blank
// circle on any path. No photos of real people; real photos replace
// the seed later.
"use client";

// Redesign tokens (Dec 10, 2026): blue #0068F5, navy #0B2348,
// ice #EFF7FF, mint #DCFCE7, border #DCE7F2. Every tint pair below
// is built from those tokens only.
const PALETTE: ReadonlyArray<{ bg: string; fg: string }> = [
  { bg: "#EFF7FF", fg: "#0068F5" }, // ice / blue
  { bg: "#DCFCE7", fg: "#0B2348" }, // mint / navy
  { bg: "#DCE7F2", fg: "#0B2348" }, // border tint / navy
  { bg: "#0068F5", fg: "#FFFFFF" }, // blue / white
  { bg: "#0B2348", fg: "#FFFFFF" }, // navy / white
];

export function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  const first = parts[0][0] ?? "?";
  const last = parts.length > 1 ? (parts[parts.length - 1][0] ?? "") : "";
  return (first + last).toUpperCase();
}

// FNV-1a hash — deterministic across runs, no dependency.
function hashOf(seed: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function paletteOf(name: string): { bg: string; fg: string } {
  return PALETTE[hashOf(name.trim().toLowerCase()) % PALETTE.length];
}

function escapeXml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** Deterministic local SVG for a name — no network, no external URL. */
export function avatarSvg(name: string, size = 64): string {
  const { bg, fg } = paletteOf(name);
  const initials = escapeXml(initialsOf(name));
  const fontSize = Math.max(10, Math.round(size * 0.36));
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" ` +
    `viewBox="0 0 ${size} ${size}" role="img" aria-label="${escapeXml(name.trim() || "?")}">` +
    `<rect width="${size}" height="${size}" fill="${bg}"/>` +
    `<text x="50%" y="50%" dy="0.35em" text-anchor="middle" ` +
    `font-family="system-ui, -apple-system, 'Segoe UI', sans-serif" ` +
    `font-size="${fontSize}" font-weight="700" fill="${fg}">${initials}</text></svg>`
  );
}

/**
 * Local data-URI for a name's avatar. Kept for API compatibility with
 * the previous remote-URL helper — callers that embed the URL now get
 * an inline SVG instead of a remote image. Contains no network URL.
 */
export function avatarUrl(name: string): string {
  return `data:image/svg+xml;utf8,${encodeURIComponent(avatarSvg(name, 64))}`;
}

export function Avatar({ name, size = 32, className = "" }: { name: string; size?: number; className?: string }) {
  const px = { width: size, height: size };
  return (
    <span
      aria-hidden="true"
      className={`relative inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-accent-tint font-bold text-accent ${className}`}
      style={{ ...px, fontSize: Math.max(10, Math.round(size * 0.36)) }}
    >
      <span>{initialsOf(name)}</span>
      {/* The local SVG is the only layer: it renders synchronously, so
          the initials can never be hidden behind a slow or failed load.
          The span above is the base layer and stays visible regardless. */}
      <span
        className="absolute inset-0 h-full w-full rounded-full [&>svg]:block [&>svg]:h-full [&>svg]:w-full"
        dangerouslySetInnerHTML={{ __html: avatarSvg(name, size) }}
      />
    </span>
  );
}

/** A person shown as one inline unit: avatar + name. */
export function PersonCell({ name, size = 28 }: { name: string; size?: number }) {
  return (
    <span className="inline-flex items-center gap-2">
      <Avatar name={name} size={size} />
      <span>{name}</span>
    </span>
  );
}
