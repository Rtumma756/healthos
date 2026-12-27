// PHIPA process-gate scaffold (Dec 26, 2026) — flag-off, honest.
//
// PHIPA-GATES.md records four PROCESS gates (PIA, breach process,
// facility agreement, facility approval). No code can close them.
// This module only makes their state machine-readable so a future
// real-PHI path can fail closed on it: every gate defaults to NOT
// done, and only an explicit operator-set env value of exactly
// "done" counts — anything else (unset, typo, "true", "1") is not
// done. Nothing in the app enables real PHI today; realPhiAllowed()
// is wired nowhere that admits data, and setting these env vars
// alone must never be presented as PHIPA compliance.
export const PHIPA_GATES = [
  { id: "pia", env: "HEALTHOS_PHIPA_PIA", label: "Privacy Impact Assessment filed" },
  { id: "breach_process", env: "HEALTHOS_PHIPA_BREACH_PROCESS", label: "Breach-response process written" },
  { id: "facility_agreement", env: "HEALTHOS_PHIPA_FACILITY_AGREEMENT", label: "PHIPA agreement signed with facility" },
  { id: "facility_approval", env: "HEALTHOS_PHIPA_FACILITY_APPROVAL", label: "Facility approval to pilot in writing" },
] as const;

export type PhipaGateId = (typeof PHIPA_GATES)[number]["id"];

export function phipaGateState(
  env: Record<string, string | undefined> = process.env,
): Record<PhipaGateId, boolean> {
  const state = {} as Record<PhipaGateId, boolean>;
  for (const gate of PHIPA_GATES) state[gate.id] = env[gate.env] === "done";
  return state;
}

/** True only when ALL four process gates are explicitly marked done. */
export function realPhiAllowed(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return Object.values(phipaGateState(env)).every(Boolean);
}
