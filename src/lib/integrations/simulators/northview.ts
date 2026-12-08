// Northview EMR (simulated) — the clinic EMR simulator (Phase 5 Track A).
// Server-side scripted payloads only: FHIR-ish JSON (FHIR R4 shapes,
// simplified, not schema-validated against a FHIR server — spec §9 Q2
// default: the simplified shape is the adapter contract). No HTTP call
// leaves the app. All people are fictional demo personas.
//
// Payload set (12 records — the seeded happy-path sync counts 12
// processed): 6 Patient references, 4 ReferralRequest letters, 2
// Appointment references. The referral letters reuse the Phase 2
// local-engine keywords so they classify as `referral` and flow
// through the unchanged Phase 2 pipeline.
//
// Versioning: every record starts at version 1. Tests (and a future
// demo control) bump a version with bumpRecordVersion() to simulate
// the source system changing a record — the next sync then reports
// that record `updated` in place, never a second row.
import type { AdapterPage, IntegrationAdapter, SendUpdateResult, SimulatorRecord } from "../adapter";

export const NORTHVIEW_SYSTEM_NAME = "Northview EMR (simulated)";

const LETTER = (reference: string, patient: string, referredTo: string, reason: string, referring: string, date: string) =>
  `Referral letter — ${referredTo.split("—")[1]?.trim() ?? referredTo}\nPatient: ${patient}\nReferred to: ${referredTo}\nReason: ${reason}, please see within 2 weeks.\nReferring physician: ${referring}\nDate: ${date}\nReference: ${reference}`;

const BASE_RECORDS: SimulatorRecord[] = [
  { entityType: "patient-reference", externalId: "NV-P-101", version: 1, payload: { resourceType: "Patient", id: "NV-P-101", name: "Margaret Ellis", ageYears: 78 } },
  { entityType: "patient-reference", externalId: "NV-P-102", version: 1, payload: { resourceType: "Patient", id: "NV-P-102", name: "Samuel Okafor" } },
  { entityType: "patient-reference", externalId: "NV-P-103", version: 1, payload: { resourceType: "Patient", id: "NV-P-103", name: "Harold Bennett" } },
  { entityType: "patient-reference", externalId: "NV-P-104", version: 1, payload: { resourceType: "Patient", id: "NV-P-104", name: "Edith Marsh" } },
  { entityType: "patient-reference", externalId: "NV-P-105", version: 1, payload: { resourceType: "Patient", id: "NV-P-105", name: "George Aldis" } },
  { entityType: "patient-reference", externalId: "NV-P-106", version: 1, payload: { resourceType: "Patient", id: "NV-P-106", name: "Priya Raman", ageYears: 66 } },
  {
    entityType: "document", externalId: "NV-REF-1042", version: 1,
    payload: {
      resourceType: "ReferralRequest", id: "NV-REF-1042", reference: "REF-1042", patientExternalId: "NV-P-101",
      referredTo: "Dr. R. Patel — Cardiology", reason: "Chest pain on exertion", referringPhysician: "Dr. A. Chen",
      date: "2026-12-05", urgency: "routine",
      title: "Referral letter — cardiology (Northview EMR, simulated)",
      text: LETTER("REF-1042", "Margaret Ellis", "Dr. R. Patel — Cardiology", "chest pain on exertion", "Dr. A. Chen", "Dec 5, 2026"),
    },
  },
  {
    entityType: "document", externalId: "NV-REF-1048", version: 1,
    payload: {
      resourceType: "ReferralRequest", id: "NV-REF-1048", reference: "REF-1048", patientExternalId: "NV-P-102",
      referredTo: "Dr. L. Nguyen — Orthopaedics", reason: "Knee pain", referringPhysician: "Dr. A. Chen",
      date: "2026-12-06", urgency: "routine",
      title: "Referral letter — orthopaedics (Northview EMR, simulated)",
      text: LETTER("REF-1048", "Samuel Okafor", "Dr. L. Nguyen — Orthopaedics", "knee pain", "Dr. A. Chen", "Dec 6, 2026"),
    },
  },
  {
    entityType: "document", externalId: "NV-REF-1049", version: 1,
    payload: {
      resourceType: "ReferralRequest", id: "NV-REF-1049", reference: "REF-1049", patientExternalId: "NV-P-104",
      referredTo: "Dr. K. Singh — Gastroenterology", reason: "Persistent stomach pain", referringPhysician: "Dr. A. Chen",
      date: "2026-12-06", urgency: "routine",
      title: "Referral letter — gastroenterology (Northview EMR, simulated)",
      text: LETTER("REF-1049", "Edith Marsh", "Dr. K. Singh — Gastroenterology", "persistent stomach pain", "Dr. A. Chen", "Dec 6, 2026"),
    },
  },
  {
    entityType: "document", externalId: "NV-REF-1050", version: 1,
    payload: {
      resourceType: "ReferralRequest", id: "NV-REF-1050", reference: "REF-1050", patientExternalId: "NV-P-105",
      referredTo: "Dr. M. Ferreira — Ophthalmology", reason: "Blurred vision", referringPhysician: "Dr. A. Chen",
      date: "2026-12-06", urgency: "routine",
      title: "Referral letter — ophthalmology (Northview EMR, simulated)",
      text: LETTER("REF-1050", "George Aldis", "Dr. M. Ferreira — Ophthalmology", "blurred vision", "Dr. A. Chen", "Dec 6, 2026"),
    },
  },
  {
    entityType: "appointment-reference", externalId: "NV-A-201", version: 1,
    payload: {
      resourceType: "Appointment", id: "NV-A-201", referenceNo: "REF-1042",
      specialist: "Dr. R. Patel — Cardiology", scheduledAt: "2026-12-16T10:30:00-05:00", location: "Riverside Clinic — Cardiology", status: "booked",
    },
  },
  {
    entityType: "appointment-reference", externalId: "NV-A-202", version: 1,
    payload: {
      resourceType: "Appointment", id: "NV-A-202", referenceNo: "REF-1044",
      specialist: "Dr. L. Nguyen — Orthopaedics", scheduledAt: "2026-12-18T14:00:00-05:00", location: "Riverside Clinic — Orthopaedics", status: "booked",
    },
  },
];

/** Mutable only in-process (tests bump versions to simulate a source
 *  change). The service never mutates the simulator's payloads. */
let records: SimulatorRecord[] = BASE_RECORDS.map((r) => ({ ...r, payload: { ...r.payload } }));
const seenEventIds = new Set<string>();

export function bumpRecordVersion(externalId: string, patch: Record<string, unknown>): void {
  records = records.map((r) =>
    r.externalId === externalId ? { ...r, version: r.version + 1, payload: { ...r.payload, ...patch } } : r,
  );
}

/** The scripted payload page (deep copy) — the seed uses this so
 *  seeded ledger hashes match the live simulator exactly. */
export function northviewPayloads(): SimulatorRecord[] {
  return BASE_RECORDS.map((r) => ({ ...r, payload: { ...r.payload } }));
}

export function resetNorthviewSimulator(): void {
  records = BASE_RECORDS.map((r) => ({ ...r, payload: { ...r.payload } }));
  seenEventIds.clear();
}

/** The record the malformed-payload failure corrupts (deterministic,
 *  so a retry applies only that record — spec scenario F3). */
export const NORTHVIEW_MALFORMED_EXTERNAL_ID = "NV-P-106";

export const northviewAdapter: IntegrationAdapter = {
  systemKind: "emr",
  systemName: NORTHVIEW_SYSTEM_NAME,
  async authenticate() {
    return true;
  },
  async testConnection() {
    return { ok: true, message: "Northview EMR (simulated) answered the health check." };
  },
  async readData() {
    return { records: records.map((r) => ({ ...r, payload: { ...r.payload } })), malformedExternalId: NORTHVIEW_MALFORMED_EXTERNAL_ID };
  },
  async receiveEvents(eventId: string) {
    if (seenEventIds.has(eventId)) return { duplicate: true };
    seenEventIds.add(eventId);
    return { duplicate: false };
  },
  async sendApprovedUpdate(): Promise<SendUpdateResult> {
    return { acknowledged: true, ackId: `SIM-ACK-${Math.random().toString(16).slice(2, 6).toUpperCase()}` };
  },
  async syncStatus() {
    return { status: "connected", lastSyncAt: null };
  },
  handleError(error: Error): string {
    return `Northview EMR (simulated) — ${error.message}`;
  },
};
