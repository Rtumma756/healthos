// Person avatar — DiceBear illustrated avatar (free, no key), deterministic
// per name, as the default for everyone. A default ALWAYS renders: the
// initials are the base layer and stay visible while the image is
// loading (the img is transparent until loaded); on error the img is
// removed and the initials remain. Empty name → "?" — never a blank
// circle on any path (loading, error, missing URL, empty name).
// No photos of real people; real photos replace the seed later.
"use client";

import { useState } from "react";

export function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  const first = parts[0][0] ?? "?";
  const last = parts.length > 1 ? (parts[parts.length - 1][0] ?? "") : "";
  return (first + last).toUpperCase();
}

export function avatarUrl(name: string): string {
  return `https://api.dicebear.com/9.x/avataaars/svg?seed=${encodeURIComponent(name)}`;
}

export function Avatar({ name, size = 32, className = "" }: { name: string; size?: number; className?: string }) {
  const [failed, setFailed] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const px = { width: size, height: size };
  return (
    <span
      aria-hidden="true"
      className={`relative inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-accent-tint font-bold text-accent ${className}`}
      style={{ ...px, fontSize: Math.max(10, Math.round(size * 0.36)) }}
    >
      <span>{initialsOf(name)}</span>
      {!failed && (
        <img
          src={avatarUrl(name)}
          alt=""
          width={size}
          height={size}
          onLoad={() => setLoaded(true)}
          onError={() => setFailed(true)}
          // Transparent until the image has actually loaded, so the
          // initials underneath stay visible during a slow load; once
          // loaded the tinted background + illustration cover them.
          className={`absolute inset-0 h-full w-full rounded-full object-cover ${loaded ? "bg-accent-tint" : "bg-transparent"}`}
        />
      )}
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
