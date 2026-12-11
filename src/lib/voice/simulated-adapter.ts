// Simulated voice provider adapter — VOICE-ARCHITECTURE §2.1 + §6.
// One adapter, providerId 'simulated', implementing the provider
// interface with scripted behaviour instead of a network call. No
// credentials exist, no real number is dialled, no audio is stored:
// getRecording returns a simulated:// reference that resolves to a
// short generated tone in the demo — never real audio.
//
// This is the test harness AND the fallback: every phase's
// duplicate-webhook, retry, outage, and consent-refusal tests run
// against it before they are ever run against a real provider. It
// stays fully working in the real-voice round — nothing here is
// degraded by adding the Twilio adapter.
//
// Webhook signature verification (simulated): an inbound event is
// accepted only when it carries a provider_event_id and a known
// event_type; anything else is rejected as unverifiable. A real
// adapter verifies an HMAC signature here instead (see
// twilio-adapter.ts).
import {
  classifyErrorCommon,
  NO_CAPABILITIES,
  type CallStatusValue,
  type OutboundCallRequest,
  type OutboundCallResult,
  type ProviderCapabilities,
  type ProviderError,
  type ProviderEvent,
  type ProviderHealth,
  type RecordingReference,
  type TranscriptTurn,
  type TransferResult,
  type TransferTarget,
  type VoiceProviderAdapter,
} from "./adapter";

export type VoiceProviderErrorKind =
  | "timeout"
  | "transcription_failure"
  | "duplicate_delivery"
  | "interrupted"
  | "consent_refused"
  | "unknown";

export const SIMULATED_CAPABILITIES: ProviderCapabilities = {
  ...NO_CAPABILITIES,
  inbound: true,
  outbound: true,
  warmTransfer: true,
  coldTransfer: true,
  liveStreaming: false, // Scripted turns are delivered post-call, not streamed.
  liveTranscription: false,
  postCallTranscript: true,
  recording: true, // Simulated tone reference only.
  voicemail: true,
  dtmf: true,
  smsFollowUp: false,
  languages: ["en"],
  maxCallMinutes: 60,
};

let callSeq = 0;

export function simulatedProviderCallId(): string {
  callSeq += 1;
  return `SIM-CALL-${Date.now().toString(36).toUpperCase()}-${callSeq}`;
}

/** Legacy failure-kind mapping (kept for the scripted failure
 *  scenarios); the interface classifyError returns ProviderError. */
export function classifySimulatedErrorKind(error: Error): VoiceProviderErrorKind {
  const msg = error.message.toLowerCase();
  if (msg.includes("timeout") || msg.includes("timed out")) return "timeout";
  if (msg.includes("transcri")) return "transcription_failure";
  if (msg.includes("interrupt")) return "interrupted";
  if (msg.includes("consent")) return "consent_refused";
  return "unknown";
}

export const simulatedVoiceAdapter: VoiceProviderAdapter & {
  verifyWebhook(event: { provider_event_id?: unknown; event_type?: unknown }): { verified: boolean; reason?: string };
  recordingReference(providerCallId: string): string;
} = {
  providerId: "simulated",
  capabilities: SIMULATED_CAPABILITIES,

  async initiateOutboundCall(req: OutboundCallRequest): Promise<OutboundCallResult> {
    // Scripted outcomes are chosen by Layer C (the scenario), not
    // by the adapter — the adapter just returns a provider call id
    // and a queued status; the scenario drives the outcome.
    void req;
    return { providerCallId: simulatedProviderCallId(), status: "queued" };
  },

  async transferCall(callId: string, target: TransferTarget): Promise<TransferResult> {
    void callId;
    return { transferred: true, transferType: target.type, target: target.target, at: new Date() };
  },

  async endCall(_callId: string, _reason: string): Promise<void> {
    return;
  },

  async *streamAudio(_callId: string): AsyncIterable<Uint8Array> {
    // No live stream on the simulator — scripted turns are
    // delivered as post-call transcript rows by Layer C.
    yield* [];
  },

  async getTranscript(_callId: string): Promise<TranscriptTurn[]> {
    // The simulator holds no transcript server-side: scripted turns
    // live in src/lib/voice/scenarios.ts and Layer C writes them to
    // voice_transcripts. Return empty honestly — never invent turns.
    return [];
  },

  async getRecording(callId: string): Promise<RecordingReference> {
    return {
      storageReference: `simulated://tone/${callId}`,
      providerRecordingId: callId,
      durationSeconds: null,
      mimeType: "audio/x-simulated-tone",
    };
  },

  async getCallStatus(providerCallId: string): Promise<{ providerCallId: string; status: CallStatusValue }> {
    return { providerCallId, status: "completed" };
  },

  async healthCheck(): Promise<ProviderHealth> {
    return { ok: true, state: "up", message: "Simulated voice provider is up (scripted)." };
  },

  /** Verify an inbound provider event before processing. Returns
   *  { verified: false } when the event cannot be authenticated —
   *  the caller must then ignore it, never process it. */
  verifyWebhook(event: { provider_event_id?: unknown; event_type?: unknown }): { verified: boolean; reason?: string } {
    if (typeof event.provider_event_id !== "string" || event.provider_event_id.length === 0) {
      return { verified: false, reason: "Missing provider_event_id — the event cannot be authenticated." };
    }
    if (typeof event.event_type !== "string" || event.event_type.length === 0) {
      return { verified: false, reason: "Missing event_type — the event cannot be authenticated." };
    }
    return { verified: true };
  },

  async handleWebhook(rawBody: Buffer, _signature: string, _headers: Headers): Promise<ProviderEvent[]> {
    let parsed: { provider_event_id?: unknown; event_type?: unknown; provider_call_id?: unknown };
    try {
      parsed = JSON.parse(rawBody.toString("utf8")) as typeof parsed;
    } catch {
      throw new Error("Simulated webhook body is not valid JSON — event ignored.");
    }
    const check = this.verifyWebhook(parsed);
    if (!check.verified) throw new Error(check.reason ?? "Simulated webhook could not be authenticated — ignored.");
    return [
      {
        providerEventId: parsed.provider_event_id as string,
        eventType: parsed.event_type as string,
        providerCallId: (parsed.provider_call_id as string | undefined) ?? null,
        raw: parsed,
      },
    ];
  },

  classifyError(error: unknown): ProviderError {
    return classifyErrorCommon(error);
  },

  /** A recording reference — simulated tone only, never real audio. */
  recordingReference(providerCallId: string): string {
    return `simulated://tone/${providerCallId}`;
  },
};
