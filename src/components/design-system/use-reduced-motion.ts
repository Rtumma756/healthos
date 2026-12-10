// Reduced-motion detection.
// Two sources, in priority order:
//   1. The user's manual setting: localStorage "indiainvest-reduce-motion"
//      ("on" | "off" | absent = auto). The pilot app exposes it as a
//      "Reduce motion" toggle in the top bar; other apps reuse the same key
//      name pattern "<app>-reduce-motion" — the key is namespaced per app.
//   2. prefers-reduced-motion (OS / browser setting).
// Deliberately NOT a source: device heuristics (core count, device
// memory, Save-Data). Those classified ordinary 4-core desktops, cloud
// browsers and most phones as "low-end" and silently replaced the 3D
// character with the static SVG tier (AURI Phase 2 fix round, Dec 9,
// 2026: the live Preview showed no canvas at all because the gate fired
// on hardwareConcurrency <= 4 with no user preference set). Capability
// is handled where it belongs: WebGL availability / context loss falls
// back to the SVG tier, and DPR caps + pause-offscreen keep the canvas
// cheap. The hook re-renders when any source changes (media-query change,
// storage event, or the "ds:motion" custom event the toggle dispatches).
"use client";

import { useEffect, useState } from "react";

export const MOTION_STORAGE_KEY = "indiainvest-reduce-motion";

/** Kept for compatibility (exported by components/design-system/index.ts).
 *  No longer consulted by getReducedMotion: core/memory heuristics
 *  misclassified ordinary devices and silently disabled the 3D tier
 *  (AURI Phase 2 fix round, Dec 9, 2026). Do not reintroduce as a
 *  reduced-motion source without a user-facing override that defaults
 *  the character ON. */
export function isLowEndDevice(): boolean {
  if (typeof navigator === "undefined") return false;
  const cores = typeof navigator.hardwareConcurrency === "number" ? navigator.hardwareConcurrency : 8;
  const mem = typeof (navigator as Navigator & { deviceMemory?: number }).deviceMemory === "number"
    ? (navigator as Navigator & { deviceMemory?: number }).deviceMemory!
    : 8;
  const saveData = Boolean(
    (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData,
  );
  return cores <= 4 || mem <= 4 || saveData;
}

function readStored(): "on" | "off" | null {
  try {
    const v = localStorage.getItem(MOTION_STORAGE_KEY);
    return v === "on" || v === "off" ? v : null;
  } catch {
    return null;
  }
}

/** True when the reduced-motion path must be used. Safe on the server (false).
 *  Sources: the user's manual setting, then the OS media query. Nothing else. */
export function getReducedMotion(): boolean {
  if (typeof window === "undefined") return false;
  const stored = readStored();
  if (stored === "on") return true;
  if (stored === "off") return false;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** Apply the current preference to <html> as data-reduce-motion (CSS hook). */
export function applyMotionPreference(): boolean {
  const reduced = getReducedMotion();
  if (typeof document !== "undefined") {
    document.documentElement.setAttribute("data-reduce-motion", reduced ? "true" : "false");
  }
  return reduced;
}

/** Set the manual preference ("on" | "off" | "auto") and broadcast it. */
export function setMotionPreference(v: "on" | "off" | "auto"): void {
  try {
    if (v === "auto") localStorage.removeItem(MOTION_STORAGE_KEY);
    else localStorage.setItem(MOTION_STORAGE_KEY, v);
  } catch {
    /* storage unavailable — the media-query / low-end path still applies */
  }
  applyMotionPreference();
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("ds:motion"));
}

export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState<boolean>(() => getReducedMotion());
  useEffect(() => {
    const sync = () => setReduced(applyMotionPreference());
    sync();
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    mq.addEventListener("change", sync);
    window.addEventListener("ds:motion", sync);
    window.addEventListener("storage", sync);
    return () => {
      mq.removeEventListener("change", sync);
      window.removeEventListener("ds:motion", sync);
      window.removeEventListener("storage", sync);
    };
  }, []);
  return reduced;
}
