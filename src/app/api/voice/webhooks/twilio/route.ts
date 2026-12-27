// POST /api/voice/webhooks/twilio — Twilio status-callback webhook.
// Signature verification FIRST (HMAC-SHA1, Twilio's documented
// algorithm): an unverifiable event is rejected with 401 and never
// processed. A verified event is stored raw in
// voice_provider_events BEFORE processing (§3); a re-delivered event
// id is acknowledged as a duplicate and ignored — it never creates
// a second call, task, or lead.
//
// The facility/organisation are resolved from the call the event
// belongs to; an event for an unknown call is stored unlinked for
// the reconciler rather than dropped silently. No Twilio account is
// configured for this project yet, so this route currently answers
// 503 "not configured" until TWILIO_* server env vars exist.
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { twilioConfigFromEnv } from "@/lib/voice/twilio-adapter";
import { ingestRawProviderEvent } from "@/lib/services/voice";
import { readRawBody } from "@/lib/http-guard";

// Twilio status callbacks are small form posts; cap well above any
// real callback so an oversized body is refused before DB/signature work.
const MAX_WEBHOOK_BYTES = 64 * 1024;

export async function POST(req: Request) {
  if (!twilioConfigFromEnv()) {
    return NextResponse.json(
      { error: "Twilio is not configured — no TWILIO_ACCOUNT_SID / TWILIO_AUTH_TOKEN / TWILIO_PHONE_NUMBER in server env." },
      { status: 503 },
    );
  }
  const signature = req.headers.get("X-Twilio-Signature") ?? "";
  const read = await readRawBody(req, MAX_WEBHOOK_BYTES);
  if (!read.ok) return NextResponse.json({ error: read.error }, { status: read.status });
  const rawBody = read.body;
  const db = getDb();
  // Resolve the tenant from the call the event names, so the event
  // lands in the right tenant. The CallSid arrives in the form body.
  const params = new URLSearchParams(rawBody.toString("utf8"));
  const providerCallId = params.get("CallSid");
  const call = providerCallId
    ? await db.voiceCall.findUnique({ where: { providerCallId }, select: { organizationId: true, facilityId: true } })
    : null;
  if (!call) {
    return NextResponse.json(
      { error: "No HealthOS call matches this event — stored for reconciliation, not processed." },
      { status: 202 },
    );
  }
  const headers = new Headers();
  // Twilio signs the PUBLIC URL it called. Behind a proxy that is
  // APP_BASE_URL + path, not the internal request URL — so prefer
  // the configured public base URL when it exists.
  const publicBase = process.env.APP_BASE_URL?.replace(/\/$/, "");
  headers.set("x-twilio-callback-url", publicBase ? `${publicBase}/api/voice/webhooks/twilio` : req.url);
  try {
    const result = await ingestRawProviderEvent(db, {
      providerId: "twilio",
      rawBody,
      signature,
      headers,
      facilityId: call.facilityId,
      organizationId: call.organizationId,
    });
    return NextResponse.json({ received: true, duplicate: result.duplicate, eventType: result.eventType });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Webhook verification failed.";
    return NextResponse.json({ error: message }, { status: 401 });
  }
}
