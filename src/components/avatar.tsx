// Person avatar — DiceBear illustrated avatar (free, no key), deterministic
// per name, with an initials fallback when the image cannot load.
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
  const px = { width: size, height: size };
  if (failed) {
    return (
      <span
        aria-hidden="true"
        className={`inline-flex shrink-0 items-center justify-center rounded-full bg-accent-tint font-bold text-accent ${className}`}
        style={{ ...px, fontSize: Math.max(10, Math.round(size * 0.36)) }}
      >
        {initialsOf(name)}
      </span>
    );
  }
  return (
    <img
      src={avatarUrl(name)}
      alt=""
      width={size}
      height={size}
      loading="lazy"
      onError={() => setFailed(true)}
      className={`shrink-0 rounded-full bg-accent-tint object-cover ${className}`}
      style={px}
    />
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
