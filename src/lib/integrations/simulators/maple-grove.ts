// Maple Grove Care Records (simulated) — the LTC system simulator
// (Phase 5 Track A). Server-side scripted REST JSON payloads only.
// No HTTP call leaves the app. All people are fictional demo personas.
//
// Payload set (6 records — the seeded happy-path sync counts 6
// processed): 4 Resident references, 1 ShiftSummary document, 1
// carried-over task. The shift summary deliberately carries no
// referral keywords, so the local engine scores it below 0.70 and it
// lands in needs-review by design (spec §2.1) — a human files it.
import type { AdapterPage, IntegrationAdapter, SendUpdateResult, SimulatorRecord } from "../adapter";

export const MGCR_SYSTEM_NAME = "Maple Grove Care Records (simulated)";

export const MGCR_SHIFT_SUMMARY_TEXT = `Shift summary — Dec 7, 2026 (simulated LTC system)
Maple Grove LTC — day shift, Dec 7, 2026.
Observations recorded: 3. Escalations: 1. Carried-over tasks: 3.
Summary only — no referral keywords. A person files this, not the system.`;

const BASE_RECORDS: SimulatorRecord[] = [
  { entityType: "resident-reference", externalId: "MG-R-301", version: 1, payload: { id: "MG-R-301", name: "Harold Bennett", room: "Room 214", ageYears: 84 } },
  { entityType: "resident-reference", externalId: "MG-R-302", version: 1, payload: { id: "MG-R-302", name: "Margaret Ellis", room: "Room 108", ageYears: 78 } },
  { entityType: "resident-reference", externalId: "MG-R-303", version: 1, payload: { id: "MG-R-303", name: "Susan Okafor", room: "Room 312", ageYears: 81 } },
  { entityType: "resident-reference", externalId: "MG-R-304", version: 1, payload: { id: "MG-R-304", name: "James Whitfield", room: "Room 205", ageYears: 76 } },
  {
    entityType: "document", externalId: "MG-S-20261207", version: 1,
    payload: {
      id: "MG-S-20261207", date: "2026-12-07", shift: "day",
      observationsCount: 3, escalationsCount: 1, carriedOverTasks: 3,
      title: "Shift summary — Dec 7, 2026 (simulated LTC system)",
      text: MGCR_SHIFT_SUMMARY_TEXT,
    },
  },
  {
    entityType: "task", externalId: "MG-T-401", version: 1,
    payload: {
      id: "MG-T-401", title: "Check Harold Bennett every 2 hours (carried over from Maple Grove Care Records)",
      priority: "urgent", module: "ltc", dueDate: "2026-12-07",
    },
  },
];

let records: SimulatorRecord[] = BASE_RECORDS.map((r) => ({ ...r, payload: { ...r.payload } }));
const seenEventIds = new Set<string>();

export function bumpMgcrRecordVersion(externalId: string, patch: Record<string, unknown>): void {
  records = records.map((r) =>
    r.externalId === externalId ? { ...r, version: r.version + 1, payload: { ...r.payload, ...patch } } : r,
  );
}

/** The scripted payload page (deep copy) — the seed uses this so
 *  seeded ledger hashes match the live simulator exactly. */
export function mgcrPayloads(): SimulatorRecord[] {
  return BASE_RECORDS.map((r) => ({ ...r, payload: { ...r.payload } }));
}

export function resetMgcrSimulator(): void {
  records = BASE_RECORDS.map((r) => ({ ...r, payload: { ...r.payload } }));
  seenEventIds.clear();
}

/** The record the malformed-payload failure corrupts (deterministic). */
export const MGCR_MALFORMED_EXTERNAL_ID = "MG-R-304";

export const mgcrAdapter: IntegrationAdapter = {
  systemKind: "ltc",
  systemName: MGCR_SYSTEM_NAME,
  async authenticate() {
    return true;
  },
  async testConnection() {
    return { ok: true, message: "Maple Grove Care Records (simulated) answered the health check." };
  },
  async readData(): Promise<AdapterPage> {
    return { records: records.map((r) => ({ ...r, payload: { ...r.payload } })), malformedExternalId: MGCR_MALFORMED_EXTERNAL_ID };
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
    return `Maple Grove Care Records (simulated) — ${error.message}`;
  },
};
