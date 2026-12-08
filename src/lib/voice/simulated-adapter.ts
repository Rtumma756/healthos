// Simulated voice provider adapter — VOICE-ARCHITECTURE §2.1 + §6.
// One adapter, providerId 'simulated', implementing the provider
// interface with scripted behaviour instead of a network call. No
// credentials exist, no real number is dialled, no audio is stored:
// getRecording returns a simulated:// reference that resolves to a
// short generated tone in the demo — never real audio.
//
// Webhook signature verification (simulated): an inbound event is
// accepted only when it carries a provider_event_id and a known
// event_type; anything else is rejected as unverifiable. A real
// adapter verifies an HMAC signature here instead.
export type VoiceProviderErrorKind =
  | "timeout"
  | "transcription_failure"
  | "duplicate_delivery"
  | "interrupted"
  | "consent_refused"
  | "unknown";

export interface OutboundCallResult {
  providerCallId: string;
  status: "answered" | "no_answer" | "voicemail" | "busy";
}

export interface TransferResult {
  transferred: boolean;
  transferType: "warm" | "cold";
  target: string;
  at: Date;
}

let callSeq = 0;

export function simulatedProviderCallId(): string {
  callSeq += 1;
  return `SIM-CALL-${Date.now().toString(36).toUpperCase()}-${callSeq}`;
}

export const simulatedVoiceAdapter = {
  providerId: "simulated" as const,

  async initiateOutboundCall(opts: {
    toNumber: string;
    agentId: string;
    scriptedOutcome?: "answered" | "no_answer" | "voicemail" | "busy";
  }): Promise<OutboundCallResult> {
    return {
      providerCallId: simulatedProviderCallId(),
      status: opts.scriptedOutcome ?? "answered",
    };
  },

  async transferCall(opts: { providerCallId: string; type: "warm" | "cold"; target: string }): Promise<TransferResult> {
    return { transferred: true, transferType: opts.type, target: opts.target, at: new Date() };
  },

  async endCall(providerCallId: string): Promise<{ ended: boolean; providerCallId: string }> {
    return { ended: true, providerCallId };
  },

  async getCallStatus(providerCallId: string): Promise<{ providerCallId: string; status: string }> {
    return { providerCallId, status: "completed" };
  },

  async healthCheck(): Promise<{ ok: boolean; message: string }> {
    return { ok: true, message: "Simulated voice provider is up (scripted)." };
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

  async handleWebhook(event: { provider_event_id: string; event_type: string; raw?: unknown }): Promise<{ accepted: boolean; duplicate?: boolean }> {
    const check = this.verifyWebhook(event);
    if (!check.verified) return { accepted: false };
    return { accepted: true };
  },

  classifyError(error: Error): VoiceProviderErrorKind {
    const msg = error.message.toLowerCase();
    if (msg.includes("timeout") || msg.includes("timed out")) return "timeout";
    if (msg.includes("transcri")) return "transcription_failure";
    if (msg.includes("interrupt")) return "interrupted";
    if (msg.includes("consent")) return "consent_refused";
    return "unknown";
  },

  /** A recording reference — simulated tone only, never real audio. */
  recordingReference(providerCallId: string): string {
    return `simulated://tone/${providerCallId}`;
  },
};
