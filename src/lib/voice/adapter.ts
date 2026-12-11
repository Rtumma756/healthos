// Voice provider adapter interface — VOICE-ARCHITECTURE §2.1.
// HealthOS code talks to this interface; the provider is a
// replaceable plug. Layer C (business logic) never calls a vendor
// API, never holds a vendor credential, never opens a socket to a
// phone line — it calls this interface only.
//
// Two implementations exist in this round:
//  - 'simulated' (src/lib/voice/simulated-adapter.ts) — the scripted
//    test harness and the fallback; fully working, $0, no network.
//  - 'twilio' (src/lib/voice/twilio-adapter.ts) — real telephony in
//    sandbox mode: HMAC signature verification, REST dial, webhook
//    normalisation. It is inert without TWILIO_* server env vars and
//    reports honestly as "not configured" until they exist; no card,
//    no paid signup, no spend is involved in wiring it.
//
// Required on every adapter, no exceptions: initiateOutboundCall,
// transferCall, endCall, getCallStatus, healthCheck, handleWebhook
// (with signature verification), classifyError. streamAudio may be
// "not supported" — declared in capabilities; Layer C degrades to
// post-call processing rather than failing. getRecording returns a
// REFERENCE (provider URL or storage path); audio bytes are never
// pulled into the HealthOS database.

export type VoiceProviderId = "simulated" | "twilio";

export interface ProviderCapabilities {
  inbound: boolean;
  outbound: boolean;
  warmTransfer: boolean;
  coldTransfer: boolean;
  liveStreaming: boolean;
  liveTranscription: boolean;
  postCallTranscript: boolean;
  recording: boolean;
  voicemail: boolean;
  dtmf: boolean;
  smsFollowUp: boolean;
  languages: string[];
  maxCallMinutes: number;
}

export interface OutboundCallRequest {
  toNumber: string;
  fromNumber?: string;
  agentId: string;
  /** Closed purpose list — VOICE-ARCHITECTURE §7.5. The agent may
   *  not call outside its declared purpose. */
  purpose?: string;
  /** Client-generated idempotency key (voice_call_id + operation):
   *  a retried dial must never place two calls. */
  idempotencyKey?: string;
}

export interface OutboundCallResult {
  providerCallId: string;
  status: "queued" | "answered" | "no_answer" | "voicemail" | "busy" | "failed";
}

export interface TransferTarget {
  type: "warm" | "cold";
  target: string;
  /** Briefing the human receives (caller, reason, transcript-so-far,
   *  extracted fields, facility). Warm transfer without a briefing
   *  is a defect. */
  briefing?: Record<string, unknown>;
}

export interface TransferResult {
  transferred: boolean;
  transferType: "warm" | "cold";
  target: string;
  at: Date;
}

export interface TranscriptTurn {
  turnIndex: number;
  speaker: "caller" | "agent" | "human";
  text: string;
  language: string;
  confidence: number | null;
  startedAt?: Date | null;
  endedAt?: Date | null;
  providerTurnId?: string | null;
}

export interface RecordingReference {
  /** Provider URL or Supabase Storage path — never the bytes. */
  storageReference: string;
  providerRecordingId?: string | null;
  durationSeconds?: number | null;
  mimeType?: string | null;
}

export type CallStatusValue =
  | "queued"
  | "started"
  | "in_progress"
  | "transferred"
  | "interrupted"
  | "voicemail"
  | "no_answer"
  | "completed"
  | "failed";

export interface ProviderHealth {
  ok: boolean;
  /** Honest state: "up", "not_configured", "degraded", "down". */
  state: "up" | "not_configured" | "degraded" | "down";
  message: string;
  latencyMs?: number | null;
}

export interface ProviderEvent {
  providerEventId: string;
  eventType: string;
  providerCallId?: string | null;
  raw: unknown;
}

export type ProviderErrorKind = "RETRYABLE" | "FATAL" | "RATE_LIMITED" | "AUTH" | "UNSUPPORTED";

export interface ProviderError {
  kind: ProviderErrorKind;
  message: string;
  retryable: boolean;
}

export interface VoiceProviderAdapter {
  providerId: VoiceProviderId;
  capabilities: ProviderCapabilities;

  initiateOutboundCall(req: OutboundCallRequest): Promise<OutboundCallResult>;
  transferCall(callId: string, target: TransferTarget): Promise<TransferResult>;
  endCall(callId: string, reason: string): Promise<void>;

  streamAudio(callId: string): AsyncIterable<Uint8Array>;
  getTranscript(callId: string): Promise<TranscriptTurn[]>;
  getRecording(callId: string): Promise<RecordingReference>;

  getCallStatus(callId: string): Promise<{ providerCallId: string; status: CallStatusValue }>;
  healthCheck(): Promise<ProviderHealth>;

  /** Verify the provider signature, normalise to HealthOS events.
   *  The raw body is stored in voice_provider_events BEFORE
   *  processing (§3); a re-delivered event id is acknowledged and
   *  ignored. An unverifiable event is rejected, never processed. */
  handleWebhook(rawBody: Buffer, signature: string, headers: Headers): Promise<ProviderEvent[]>;

  classifyError(err: unknown): ProviderError;
}

/** Default capability set for an adapter that supports nothing —
 *  each adapter overrides honestly; a capability the provider lacks
 *  is `false`, never faked. */
export const NO_CAPABILITIES: ProviderCapabilities = {
  inbound: false,
  outbound: false,
  warmTransfer: false,
  coldTransfer: false,
  liveStreaming: false,
  liveTranscription: false,
  postCallTranscript: false,
  recording: false,
  voicemail: false,
  dtmf: false,
  smsFollowUp: false,
  languages: [],
  maxCallMinutes: 0,
};

export function classifyErrorCommon(err: unknown): ProviderError {
  const message = err instanceof Error ? err.message : String(err ?? "Unknown provider error");
  const lower = message.toLowerCase();
  if (lower.includes("unauthorized") || lower.includes("authentication") || lower.includes("invalid api key") || lower.includes("auth")) {
    return { kind: "AUTH", message, retryable: false };
  }
  if (lower.includes("rate limit") || lower.includes("429") || lower.includes("too many requests")) {
    return { kind: "RATE_LIMITED", message, retryable: true };
  }
  if (lower.includes("not supported") || lower.includes("not implemented") || lower.includes("unsupported")) {
    return { kind: "UNSUPPORTED", message, retryable: false };
  }
  if (lower.includes("timeout") || lower.includes("timed out") || lower.includes("econnreset") || lower.includes("503") || lower.includes("502") || lower.includes("500")) {
    return { kind: "RETRYABLE", message, retryable: true };
  }
  return { kind: "FATAL", message, retryable: false };
}

/** Adapter registry — modelled on the provider-registry pattern
 *  (§2.2). Registration is by provider id only; credentials live in
 *  server env vars, never in the registry, never in the repo. */
export type AdapterFactory = () => VoiceProviderAdapter;

const registry = new Map<VoiceProviderId, AdapterFactory>();

export function registerVoiceAdapter(providerId: VoiceProviderId, factory: AdapterFactory): void {
  registry.set(providerId, factory);
}

export function getVoiceAdapter(providerId: VoiceProviderId): VoiceProviderAdapter {
  const factory = registry.get(providerId);
  if (!factory) throw new Error(`No voice adapter registered for provider '${providerId}'.`);
  return factory();
}

export function registeredVoiceProviders(): VoiceProviderId[] {
  return [...registry.keys()];
}

/** The simulated adapter is the fallback: when a real provider is
 *  degraded or unconfigured, Layer C falls back to it for demo/test
 *  calls — never silently, and always labelled simulated. */
export const FALLBACK_PROVIDER: VoiceProviderId = "simulated";
