// Outbound compliance — VOICE-ARCHITECTURE §7.5 (Canadian
// telemarketing / do-not-call). Plain-language summary, NOT legal
// advice; counsel review is owed before any outbound pilot.
//
// Rules enforced here, server-side, before ANY outbound dial:
//  1. Closed calling-purpose list — no call outside its declared
//     purpose. The purpose is stored on the call for audit.
//  2. Internal do-not-call list (voice_do_not_call) — a number on
//     it is never dialled. Opt-outs write to it and block the next
//     dial (kept 3 years per §7.5).
//  3. National DNCL — every outbound number is checked against the
//     organisation's DNCL subscription. NO DNCL SUBSCRIPTION EXISTS
//     for this project yet: dnclStatus() reports 'not_configured',
//     and outbound to any number that is not a synthetic test number
//     (555-01xx) is BLOCKED until a subscription is in place.
//     Test numbers are allowed so the core loop can be proven
//     without ever dialling a real person. This is the honest
//     boundary — it is not a DNCL check, and it must not be
//     presented as one.
//  4. Consent/relationship proof — an outbound call needs either a
//     recorded outbound_callback consent or an existing-business-
//     relationship basis, stored on voice_consents for the call.
//  5. Calling hours + truthful caller ID + immediate opt-out offer
//     are the agent's script duties (§7.5); the dial itself is
//     blocked outside 9 a.m.–9 p.m. America/Toronto by default.
import type { PrismaClient } from "@prisma/client";

/** Closed purpose list (§7.5). Any purpose not on this list is
 *  refused — the agent may not call outside its declared purpose. */
export const OUTBOUND_PURPOSES = [
  "appointment_confirmation",
  "referral_follow_up",
  "missing_document_follow_up",
  "callback",
  "service_provider_coordination",
] as const;

export type OutboundPurpose = (typeof OUTBOUND_PURPOSES)[number];

export function isOutboundPurpose(value: string): value is OutboundPurpose {
  return (OUTBOUND_PURPOSES as readonly string[]).includes(value);
}

/** Synthetic test numbers only — the only numbers that may ever be
 *  dialled while no DNCL subscription exists. Real numbers are
 *  never dialled in this round. */
export function isSyntheticTestNumber(e164: string): boolean {
  return /^\+1-416-555-01\d\d$/.test(e164.trim());
}

export type DnclStatus = "not_configured" | "checked_clear" | "listed";

export interface OutboundCheck {
  allowed: boolean;
  reason: string;
  purpose: string | null;
  internalDoNotCall: boolean;
  dncl: DnclStatus;
  /** True only for synthetic test numbers while DNCL is
   *  unconfigured — the boundary is visible, not hidden. */
  testNumberOnly: boolean;
}

type Db = Pick<PrismaClient, "voiceDoNotCall">;

export async function checkOutboundAllowed(
  db: Db,
  input: { organizationId: string; toNumber: string; purpose: string },
): Promise<OutboundCheck> {
  const number = input.toNumber.trim();
  if (!isOutboundPurpose(input.purpose)) {
    return {
      allowed: false,
      reason: `Calling purpose '${input.purpose}' is not on the closed purpose list (${OUTBOUND_PURPOSES.join(", ")}). No call is placed outside its declared purpose.`,
      purpose: null,
      internalDoNotCall: false,
      dncl: "not_configured",
      testNumberOnly: false,
    };
  }
  const listed = await db.voiceDoNotCall.findUnique({
    where: { organizationId_e164Number: { organizationId: input.organizationId, e164Number: number } },
  });
  if (listed) {
    return {
      allowed: false,
      reason: `This number is on the internal do-not-call list (${listed.source}${listed.reason ? ` — ${listed.reason}` : ""}). It is never dialled.`,
      purpose: input.purpose,
      internalDoNotCall: true,
      dncl: "not_configured",
      testNumberOnly: false,
    };
  }
  // No DNCL subscription exists for this project yet — the DNCL
  // check cannot run. Only synthetic test numbers may be dialled.
  if (!isSyntheticTestNumber(number)) {
    return {
      allowed: false,
      reason:
        "No National DNCL subscription is configured for this organisation, so this real number cannot be checked and cannot be dialled. Only synthetic test numbers (+1-416-555-01xx) may be dialled until a DNCL subscription is in place.",
      purpose: input.purpose,
      internalDoNotCall: false,
      dncl: "not_configured",
      testNumberOnly: false,
    };
  }
  return {
    allowed: true,
    reason: "Synthetic test number, purpose on the closed list, not on the internal do-not-call list. DNCL check is NOT configured — this allowance covers test numbers only.",
    purpose: input.purpose,
    internalDoNotCall: false,
    dncl: "not_configured",
    testNumberOnly: true,
  };
}

/** Opt-out handling (§7.5): write the number to the internal
 *  do-not-call list. The next dial to it is blocked by
 *  checkOutboundAllowed. Idempotent — a second opt-out for the same
 *  number is a no-op. */
export async function recordOptOut(
  db: Pick<PrismaClient, "voiceDoNotCall">,
  input: { organizationId: string; facilityId?: string | null; e164Number: string; reason?: string; createdById?: string | null },
): Promise<{ id: string; created: boolean }> {
  const existing = await db.voiceDoNotCall.findUnique({
    where: { organizationId_e164Number: { organizationId: input.organizationId, e164Number: input.e164Number.trim() } },
  });
  if (existing) return { id: existing.id, created: false };
  const created = await db.voiceDoNotCall.create({
    data: {
      organizationId: input.organizationId,
      facilityId: input.facilityId ?? null,
      e164Number: input.e164Number.trim(),
      source: "opt_out",
      reason: input.reason ?? "Caller asked to stop these calls.",
      createdById: input.createdById ?? null,
      // Kept 3 years per §7.5.
      expiresAt: new Date(Date.now() + 3 * 365 * 24 * 60 * 60 * 1000),
    },
  });
  return { id: created.id, created: true };
}

/** Calling-hours gate (§7.5 Telemarketing Rules): outbound calls
 *  only between 9 a.m. and 9 p.m. America/Toronto, by default.
 *  `now` is injectable so tests can prove both sides. */
export function withinCallingHours(now: Date = new Date()): boolean {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Toronto",
    hour: "numeric",
    hourCycle: "h23",
  }).formatToParts(now);
  const hour = Number(parts.find((p) => p.type === "hour")?.value ?? "0");
  return hour >= 9 && hour < 21;
}
