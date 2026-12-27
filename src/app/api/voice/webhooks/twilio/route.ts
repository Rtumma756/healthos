// POST /api/voice/webhooks/twilio — Twilio status-callback webhook.
// Signature verification FIRST (HMAC-SHA1, Twilio's documented
// algorithm), before any DB lookup: an unverifiable event is
// rejected with 401 and never processed or looked up. A verified
// event for a known call is stored raw in voice_provider_events
// BEFORE processing (§3) via ingestRawProviderEvent (which
// re-verifies); a re-delivered event id is acknowledged as a
// duplicate and ignored.
//
// A verified event for an UNKNOWN call cannot be stored unlinked
// (voice_provider_events requires organisation/facility), so it is
// acknowledged 202 with stored:false / processed:false — honestly
// dropped, never claimed stored. Storing unlinked events for a
// reconciler needs a schema decision + migration approval.
// No Twilio account is configured yet, so this route answers 503
// "not configured" until TWILIO_* server env vars exist.
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { twilioConfigFromEnv, verifiedTwilioWebhookParams } from "@/lib/voice/twilio-adapter";
import { ingestRawProviderEvent } from "@/lib/services/voice";
import { readRawBody } from "@/lib/http-guard";

// Twilio status callbacks are small form posts; cap well above any
// real callback so an oversized body is refused before DB/signature work.
const MAX_WEBHOOK_BYTES = 64 * 1024;

export async function POST(req: Request) {
  const config = twilioConfigFromEnv();
  if (!config) {
    return NextResponse.json(
      { error: "Twilio is not configured — no TWILIO_ACCOUNT_SID / TWILIO_AUTH_TOKEN / TWILIO_PHONE_NUMBER in server env." },
      { status: 503 },
    );
  }
  const signature = req.headers.get("X-Twilio-Signature") ?? "";
  const read = await readRawBody(req, MAX_WEBHOOK_BYTES);
  if (!read.ok) return NextResponse.json({ error: read.error }, { status: read.status });
  const rawBody = read.body;
  // Twilio signs the PUBLIC URL it called. Behind a proxy that is
  // APP_BASE_URL + path, not the internal request URL — so prefer
  // the configured public base URL when it exists.
  const publicBase = process.env.APP_BASE_URL?.replace(/\/$/, "");
  const callbackUrl = publicBase ? `${publicBase}/api/voice/webhooks/twilio` : req.url;
  const params = verifiedTwilioWebhookParams(config.authToken, callbackUrl, rawBody, signature);
  if (!params) {
    return NextResponse.json(
      { error: "Twilio webhook signature verification failed — event ignored." },
      { status: 401 },
    );
  }
  const db = getDb();
  const providerCallId = params.CallSid || null;
  const call = providerCallId
    ? await db.voiceCall.findUnique({ where: { providerCallId }, select: { organizationId: true, facilityId: true } })
    : null;
  if (!call) {
    return NextResponse.json(
      {
        received: true,
        stored: false,
        processed: false,
        error: "No HealthOS call matches this event — not stored, not processed.",
      },
      { status: 202 },
    );
  }
  const headers = new Headers();
  headers.set("x-twilio-callback-url", callbackUrl);
  try {
    const result = await ingestRawProviderEvent(db, {
      providerId: "twilio",
      rawBody,
      signature,
      headers,
      facilityId: call.facilityId,
      organizationId: call.organizationId,
    });
    return NextResponse.json({ received: true, stored: true, duplicate: result.duplicate, eventType: result.eventType });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Webhook verification failed.";
    return NextResponse.json({ error: message }, { status: 401 });
  }
}
