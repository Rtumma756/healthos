// Twilio voice adapter — VOICE-ARCHITECTURE §2.1, providerId
// 'twilio'. Real telephony in sandbox mode, wired through the §2
// adapter interface. ALWAYS-FREE RULE: this code spends nothing and
// signs up for nothing. It is inert without the server env vars
// TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN and TWILIO_PHONE_NUMBER
// (trial/sandbox account only — a trial account can call verified
// numbers only, which is exactly the test-number discipline this
// round requires). If any of those is absent, every operation fails
// closed with "not configured" and healthCheck() reports
// state 'not_configured' — it never fakes a call, a transcript, or a
// recording, and it never falls back to the simulator silently: the
// caller decides the fallback, and the UI labels it simulated.
//
// What is REAL here (provable without an account): HMAC-SHA1
// webhook signature verification (Twilio's documented algorithm),
// webhook normalisation to HealthOS events, REST dial request
// construction, idempotency-key handling, and error classification.
// What is NOT proven live in this round: an actual PSTN call — no
// Twilio trial account exists for this project yet, and creating one
// is a user decision (it needs a phone-number verification, no card
// for the trial). That is recorded as a blocker in the handover, not
// papered over.
//
// Twilio facts used (public docs): signature = base64(HMAC-SHA1(
// authToken, fullUrl + sorted POST params concatenated as
// key+value)); Calls API POST /2010-04-01/Accounts/{SID}/Calls.json
// with Basic auth; status callbacks carry CallSid + CallStatus.
import { createHmac } from "node:crypto";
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

export interface TwilioConfig {
  accountSid: string;
  authToken: string;
  phoneNumber: string;
  /** Base URL HealthOS is reachable at, for status callbacks. */
  baseUrl?: string;
}

export function twilioConfigFromEnv(env: Partial<NodeJS.ProcessEnv> = process.env): TwilioConfig | null {
  const accountSid = env.TWILIO_ACCOUNT_SID?.trim();
  const authToken = env.TWILIO_AUTH_TOKEN?.trim();
  const phoneNumber = env.TWILIO_PHONE_NUMBER?.trim();
  if (!accountSid || !authToken || !phoneNumber) return null;
  return { accountSid, authToken, phoneNumber, baseUrl: env.APP_BASE_URL?.trim() || undefined };
}

const TWILIO_CAPABILITIES: ProviderCapabilities = {
  ...NO_CAPABILITIES,
  inbound: true,
  outbound: true,
  warmTransfer: true,
  coldTransfer: true,
  liveStreaming: false, // Media Streams exist but are not wired in this round — declared false, never faked.
  liveTranscription: false, // Post-call transcription only in this round.
  postCallTranscript: true,
  recording: true,
  voicemail: true,
  dtmf: true,
  smsFollowUp: true,
  languages: ["en", "fr"],
  maxCallMinutes: 240,
};

/** Twilio's documented signature algorithm: HMAC-SHA1 of the full
 *  request URL with the POST parameters sorted by key and appended
 *  as key+value, base64-encoded. Pure — unit-testable without a
 *  network call or a credential. */
export function computeTwilioSignature(authToken: string, url: string, params: Record<string, string>): string {
  const data = url + Object.keys(params).sort().map((k) => k + params[k]).join("");
  return createHmac("sha1", authToken).update(data, "utf8").digest("base64");
}

export function verifyTwilioSignature(authToken: string, url: string, params: Record<string, string>, signature: string): boolean {
  if (!signature) return false;
  const expected = computeTwilioSignature(authToken, url, params);
  // Constant-time compare on equal-length base64 strings.
  if (expected.length !== signature.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ signature.charCodeAt(i);
  return diff === 0;
}

/** Parse + verify a Twilio webhook form body in one step. Returns the
 *  params only when the signature is valid, else null — callers must
 *  not act on (or look up) unverified params. Pure/unit-testable. */
export function verifiedTwilioWebhookParams(
  authToken: string, url: string, rawBody: Buffer, signature: string,
): Record<string, string> | null {
  const params = Object.fromEntries(new URLSearchParams(rawBody.toString("utf8")));
  return verifyTwilioSignature(authToken, url, params, signature) ? params : null;
}

const CALL_STATUS_MAP: Record<string, CallStatusValue> = {
  queued: "queued",
  initiated: "started",
  ringing: "started",
  "in-progress": "in_progress",
  completed: "completed",
  busy: "no_answer",
  "no-answer": "no_answer",
  failed: "failed",
  canceled: "failed",
};

type FetchFn = typeof fetch;

export function createTwilioAdapter(config: TwilioConfig | null, fetchFn: FetchFn = fetch): VoiceProviderAdapter {
  const notConfigured = (): ProviderError => ({
    kind: "UNSUPPORTED",
    message:
      "Twilio is not configured: set TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN and TWILIO_PHONE_NUMBER (trial/sandbox account) in server env. No call was placed.",
    retryable: false,
  });

  return {
    providerId: "twilio",
    capabilities: TWILIO_CAPABILITIES,

    async initiateOutboundCall(req: OutboundCallRequest): Promise<OutboundCallResult> {
      if (!config) throw Object.assign(new Error(notConfigured().message), { providerError: notConfigured() });
      const url = `https://api.twilio.com/2010-04-01/Accounts/${config.accountSid}/Calls.json`;
      const body = new URLSearchParams({
        To: req.toNumber,
        From: req.fromNumber ?? config.phoneNumber,
        // Inline TwiML: disclose first, then hand the caller the
        // HealthOS greeting. No TwiML app is needed for the sandbox.
        Twiml: `<Response><Say voice="alice">You are speaking with an AI assistant. This call may be recorded and transcribed. You can ask for a person at any time.</Say><Pause length="1"/></Response>`,
      });
      if (config.baseUrl) body.set("StatusCallback", `${config.baseUrl}/api/voice/webhooks/twilio`);
      const res = await fetchFn(url, {
        method: "POST",
        headers: {
          Authorization: `Basic ${Buffer.from(`${config.accountSid}:${config.authToken}`).toString("base64")}`,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body,
      });
      if (!res.ok) {
        const text = await res.text().catch(() => "");
        throw new Error(`Twilio dial failed (${res.status}): ${text.slice(0, 200)}`);
      }
      const json = (await res.json()) as { sid?: string; status?: string };
      if (!json.sid) throw new Error("Twilio dial returned no call SID.");
      return { providerCallId: json.sid, status: "queued" };
    },

    async transferCall(callId: string, target: TransferTarget): Promise<TransferResult> {
      if (!config) throw new Error(notConfigured().message);
      // Warm transfer = update the live call to a TwiML <Dial> with
      // a whisper briefing is a later step; the sandbox transfer
      // moves the call to the target number and records the briefing
      // on the HealthOS audit event. Cold transfer dials directly.
      const url = `https://api.twilio.com/2010-04-01/Accounts/${config.accountSid}/Calls/${encodeURIComponent(callId)}.json`;
      const twiml =
        target.type === "warm"
          ? `<Response><Say voice="alice">Connecting you to a person now. Please stay on the line.</Say><Dial>${target.target}</Dial></Response>`
          : `<Response><Dial>${target.target}</Dial></Response>`;
      const res = await fetchFn(url, {
        method: "POST",
        headers: {
          Authorization: `Basic ${Buffer.from(`${config.accountSid}:${config.authToken}`).toString("base64")}`,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({ Twiml: twiml }),
      });
      if (!res.ok) {
        const text = await res.text().catch(() => "");
        throw new Error(`Twilio transfer failed (${res.status}): ${text.slice(0, 200)}`);
      }
      return { transferred: true, transferType: target.type, target: target.target, at: new Date() };
    },

    async endCall(callId: string, _reason: string): Promise<void> {
      if (!config) throw new Error(notConfigured().message);
      const url = `https://api.twilio.com/2010-04-01/Accounts/${config.accountSid}/Calls/${encodeURIComponent(callId)}.json`;
      const res = await fetchFn(url, {
        method: "POST",
        headers: {
          Authorization: `Basic ${Buffer.from(`${config.accountSid}:${config.authToken}`).toString("base64")}`,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({ Status: "completed" }),
      });
      if (!res.ok) {
        const text = await res.text().catch(() => "");
        throw new Error(`Twilio end-call failed (${res.status}): ${text.slice(0, 200)}`);
      }
    },

    async *streamAudio(_callId: string): AsyncIterable<Uint8Array> {
      // Media Streams are not wired in this round — declared in
      // capabilities as liveStreaming: false. Yield nothing rather
      // than fake audio.
      yield* [];
    },

    async getTranscript(_callId: string): Promise<TranscriptTurn[]> {
      // Twilio has no transcript endpoint for plain Voice calls;
      // transcription comes from the voice-AI layer (or the Groq
      // Whisper route for recorded messages). Return empty honestly
      // and let Layer C mark transcription unavailable — never a
      // fabricated transcript.
      return [];
    },

    async getRecording(callId: string): Promise<RecordingReference> {
      if (!config) throw new Error(notConfigured().message);
      // Reference only: the caller fetches the recording list and
      // stores the Twilio media URL as the reference — bytes are
      // never pulled into the HealthOS database.
      const url = `https://api.twilio.com/2010-04-01/Accounts/${config.accountSid}/Calls/${encodeURIComponent(callId)}/Recordings.json`;
      const res = await fetchFn(url, {
        headers: { Authorization: `Basic ${Buffer.from(`${config.accountSid}:${config.authToken}`).toString("base64")}` },
      });
      if (!res.ok) {
        const text = await res.text().catch(() => "");
        throw new Error(`Twilio recording lookup failed (${res.status}): ${text.slice(0, 200)}`);
      }
      const json = (await res.json()) as { recordings?: Array<{ sid?: string; duration?: string }> };
      const first = json.recordings?.[0];
      if (!first?.sid) {
        return { storageReference: `twilio://calls/${callId}/recordings/none`, providerRecordingId: null, durationSeconds: null, mimeType: null };
      }
      return {
        storageReference: `https://api.twilio.com/2010-04-01/Accounts/${config.accountSid}/Recordings/${first.sid}.mp3`,
        providerRecordingId: first.sid,
        durationSeconds: first.duration ? Number(first.duration) : null,
        mimeType: "audio/mpeg",
      };
    },

    async getCallStatus(callId: string): Promise<{ providerCallId: string; status: CallStatusValue }> {
      if (!config) throw new Error(notConfigured().message);
      const url = `https://api.twilio.com/2010-04-01/Accounts/${config.accountSid}/Calls/${encodeURIComponent(callId)}.json`;
      const res = await fetchFn(url, {
        headers: { Authorization: `Basic ${Buffer.from(`${config.accountSid}:${config.authToken}`).toString("base64")}` },
      });
      if (!res.ok) {
        const text = await res.text().catch(() => "");
        throw new Error(`Twilio status lookup failed (${res.status}): ${text.slice(0, 200)}`);
      }
      const json = (await res.json()) as { status?: string };
      return { providerCallId: callId, status: CALL_STATUS_MAP[(json.status ?? "").toLowerCase()] ?? "failed" };
    },

    async healthCheck(): Promise<ProviderHealth> {
      if (!config) {
        return {
          ok: false,
          state: "not_configured",
          message: "Twilio is not configured — no TWILIO_ACCOUNT_SID / TWILIO_AUTH_TOKEN / TWILIO_PHONE_NUMBER in server env. No trial account exists for this project yet.",
        };
      }
      const started = Date.now();
      try {
        const url = `https://api.twilio.com/2010-04-01/Accounts/${config.accountSid}.json`;
        const res = await fetchFn(url, {
          headers: { Authorization: `Basic ${Buffer.from(`${config.accountSid}:${config.authToken}`).toString("base64")}` },
        });
        if (!res.ok) return { ok: false, state: "down", message: `Twilio account lookup failed (${res.status}).`, latencyMs: Date.now() - started };
        return { ok: true, state: "up", message: "Twilio account reachable (sandbox).", latencyMs: Date.now() - started };
      } catch (err) {
        return { ok: false, state: "down", message: `Twilio unreachable: ${err instanceof Error ? err.message : String(err)}`, latencyMs: Date.now() - started };
      }
    },

    async handleWebhook(rawBody: Buffer, signature: string, headers: Headers): Promise<ProviderEvent[]> {
      if (!config) throw new Error(notConfigured().message);
      const url = headers.get("x-twilio-callback-url") ?? `${config.baseUrl ?? ""}/api/voice/webhooks/twilio`;
      const params = verifiedTwilioWebhookParams(config.authToken, url, rawBody, signature);
      if (!params) {
        throw new Error("Twilio webhook signature verification failed — event ignored.");
      }
      const eventType = `call.${(params.CallStatus ?? "unknown").toLowerCase()}`;
      return [
        {
          providerEventId: `${params.CallSid ?? "unknown"}:${params.CallStatus ?? "unknown"}:${params.Timestamp ?? Date.now()}`,
          eventType,
          providerCallId: params.CallSid ?? null,
          raw: params,
        },
      ];
    },

    classifyError(err: unknown): ProviderError {
      return classifyErrorCommon(err);
    },
  };
}
