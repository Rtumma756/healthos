// HealthOS integration adapter interface — ARCHITECTURE-AND-REUSE-REPORT §4.
// Both Phase 5 simulators implement this interface against scripted
// payloads held in the repo. No HTTP call leaves the app; no credential
// exists. A real adapter replaces a simulator later without touching
// the business logic in src/lib/services/integrations.ts.

export type SyncEntityType =
  | "patient-reference"
  | "resident-reference"
  | "document"
  | "appointment-reference"
  | "handover-summary"
  | "task";

export interface SimulatorRecord {
  entityType: SyncEntityType;
  externalId: string;
  /** Payload version — the simulator's cursor. A bumped version means the record changed. */
  version: number;
  payload: Record<string, unknown>;
}

export type FailureKind = "timeout" | "server-error" | "malformed-payload";

export interface AdapterPage {
  records: SimulatorRecord[];
  /** The external id of the record that is unparseable when the malformed-payload failure is armed, if any. */
  malformedExternalId?: string | null;
}

export interface SendUpdateResult {
  acknowledged: boolean;
  ackId: string;
}

export interface IntegrationAdapter {
  readonly systemKind: "emr" | "ltc";
  readonly systemName: string;
  authenticate(): Promise<boolean>;
  testConnection(): Promise<{ ok: boolean; message: string }>;
  /** The payload page for a sync. `kind` is full or incremental; the
   *  simulator tracks a payload version number as its cursor. An
   *  incremental read still returns the full page — the service
   *  decides applied / updated / duplicate per record — so an
   *  unchanged payload is counted as a duplicate, never re-applied. */
  readData(kind: "full" | "incremental"): Promise<AdapterPage>;
  receiveEvents(eventId: string, payload: unknown): Promise<{ duplicate: boolean }>;
  sendApprovedUpdate(payloadSummary: Record<string, unknown>): Promise<SendUpdateResult>;
  syncStatus(): Promise<{ status: string; lastSyncAt: Date | null }>;
  handleError(error: Error): string;
}
