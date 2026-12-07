// Reduced-motion detection (proposal §5.3).
// Three sources, in priority order:
//   1. The user's manual setting: localStorage "indiainvest-reduce-motion"
//      ("on" | "off" | absent = auto). The pilot app exposes it as a
//      "Reduce motion" toggle in the top bar; other apps reuse the same key
//      name pattern "<app>-reduce-motion" — the key is namespaced per app.
//   2. prefers-reduced-motion (OS / browser setting).
//   3. Low-end device detection: <= 4 logical cores, <= 4 GB device
//      memory, or Save-Data on -> the reduced-motion path is the DEFAULT.
//      The user can override it back on with the manual setting ("off").
// The hook re-renders when any source changes (media-query change,
// storage event, or the "ds:motion" custom event the toggle dispatches).
"use client";

import { useEffect, useState } from "react";

export const MOTION_STORAGE_KEY = "indiainvest-reduce-motion";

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

/** True when the reduced-motion path must be used. Safe on the server (false). */
export function getReducedMotion(): boolean {
  if (typeof window === "undefined") return false;
  const stored = readStored();
  if (stored === "on") return true;
  if (stored === "off") return false;
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return true;
  return isLowEndDevice();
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
