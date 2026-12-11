// HealthOS Voice — real path tests (Dec 10, 2026 round).
// Adapter interface conformance (simulated + Twilio), duplicate
// webhook idempotency (no duplicate lead/task), DNCL negative test,
// consent refusal path, emergency detection → transfer attempt →
// audit, cross-tenant negative tests, transcription failure
// degradation, outbound compliance gates (purpose list, calling
// hours, opt-out blocks the next dial), agent-permission rows,
// participants. Runs against TEST_DATABASE_URL with a throwaway org.
// Pure adapter/transcription/compliance checks need no database.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testDb, makeOrg, makeUser, ctxFor, uniq } from "./helpers";
import { simulatedVoiceAdapter } from "../src/lib/voice/simulated-adapter";
import { createTwilioAdapter, computeTwilioSignature, verifyTwilioSignature, twilioConfigFromEnv } from "../src/lib/voice/twilio-adapter";
import { getVoiceAdapter, registerVoiceAdapter } from "../src/lib/voice/adapter";
import { transcribeAudioWithGroq, transcriptionStatus } from "../src/lib/voice/transcription";
import { detectEmergency, runEmergencyProtocol } from "../src/lib/voice/emergency";
import { flagsClinicalContent, VOICE_AGENT_SYSTEM_PROMPT } from "../src/lib/voice/clinical-boundary";
import { checkOutboundAllowed, isOutboundPurpose, recordOptOut, withinCallingHours, OUTBOUND_PURPOSES } from "../src/lib/voice/compliance";
import {
  getVoiceCallDetail,
  getVoiceProviderHealth,
  ingestRawProviderEvent,
  placeOutboundCall,
  recordTranscriptionFailure,
  recordVoiceMessage,
  recordVoiceOptOut,
  reviewVoiceDraft,
  startSimulatedCall,
  transferVoiceCall,
} from "../src/lib/services/voice";
import { verifyAuditChain } from "../src/lib/audit";
import type { PrismaClient } from "@prisma/client";

// Register adapters the way the service module does (the service
// module self-registers on import; this import guarantees it).
import "../src/lib/services/voice";

let db: PrismaClient;
let orgId: string;
let org2Id: string;
let clinicId: string;
let ltcId: string;
let adminCtx: ReturnType<typeof ctxFor>;
let managerCtx: ReturnType<typeof ctxFor>;
let clinicianCtx: ReturnType<typeof ctxFor>;

async function makeAgent(facilityId: string, purpose: string, name: string, e164Number: string): Promise<string> {
  const agent = await db.voiceAgent.create({
    data: { organizationId: orgId, facilityId, name, purpose, status: "active", disclosureScriptVersion: "v1" },
  });
  await db.voicePhoneNumber.create({
    data: { organizationId: orgId, facilityId, voiceAgentId: agent.id, e164Number, status: "active" },
  });
  return agent.id;
}

beforeAll(async () => {
  db = testDb();
  const org = await makeOrg(db);
  orgId = org.id;
  const org2 = await makeOrg(db);
  org2Id = org2.id;
  const clinic = await db.facility.create({ data: { organizationId: orgId, name: "RV Clinic", kind: "clinic" } });
  clinicId = clinic.id;
  const ltc = await db.facility.create({ data: { organizationId: orgId, name: "RV LTC", kind: "ltc" } });
  ltcId = ltc.id;
  const admin = await makeUser(db, orgId, { name: "RV Admin", role: "Organization Admin" });
  const manager = await makeUser(db, orgId, { name: "RV Manager", role: "Facility Manager" });
  const clinician = await makeUser(db, orgId, { name: "RV Clinician", role: "Clinician" });
  for (const u of [manager, clinician]) {
    await db.userFacilityAccess.create({ data: { organizationId: orgId, userId: u.id, facilityId: clinic.id } });
    await db.userFacilityAccess.create({ data: { organizationId: orgId, userId: u.id, facilityId: ltc.id } });
  }
  adminCtx = ctxFor(admin, ["Organization Admin"]);
  managerCtx = ctxFor(manager, ["Facility Manager"]);
  clinicianCtx = ctxFor(clinician, ["Clinician"]);
  await makeAgent(clinicId, "clinic_inbound", "RV Front Desk", "+1-416-555-0101");
  await makeAgent(clinicId, "outbound_qualification", "RV Callback Desk", "+1-416-555-0103");
  await makeAgent(ltcId, "ltc_staff", "RV Care Line", "+1-416-555-0102");
});

afterAll(async () => {
  await db.$disconnect();
});

describe("adapter interface conformance", () => {
  it("simulated adapter implements the §2 interface and reports honest capabilities", async () => {
    const a = simulatedVoiceAdapter;
    expect(a.providerId).toBe("simulated");
    expect(a.capabilities.outbound).toBe(true);
    expect(a.capabilities.liveStreaming).toBe(false);
    expect(a.capabilities.liveTranscription).toBe(false);
    const health = await a.healthCheck();
    expect(health.ok).toBe(true);
    expect(health.state).toBe("up");
    const out = await a.initiateOutboundCall({ toNumber: "+1-416-555-0111", agentId: "agent-1" });
    expect(out.providerCallId).toMatch(/^SIM-CALL-/);
    const transfer = await a.transferCall(out.providerCallId, { type: "warm", target: "Supervisor" });
    expect(transfer.transferred).toBe(true);
    expect(transfer.transferType).toBe("warm");
    await expect(a.endCall(out.providerCallId, "done")).resolves.toBeUndefined();
    const status = await a.getCallStatus(out.providerCallId);
    expect(status.providerCallId).toBe(out.providerCallId);
    const rec = await a.getRecording(out.providerCallId);
    expect(rec.storageReference).toMatch(/^simulated:\/\//);
    // streamAudio yields nothing — no fake audio.
    const chunks: Uint8Array[] = [];
    for await (const c of a.streamAudio(out.providerCallId)) chunks.push(c);
    expect(chunks).toHaveLength(0);
    // getTranscript returns no invented turns.
    expect(await a.getTranscript(out.providerCallId)).toEqual([]);
    const err = a.classifyError(new Error("request timed out"));
    expect(err.kind).toBe("RETRYABLE");
    expect(a.classifyError(new Error("unauthorized")).kind).toBe("AUTH");
  });

  it("twilio adapter without config reports not_configured and fails closed on every operation", async () => {
    expect(twilioConfigFromEnv({})).toBeNull();
    const a = createTwilioAdapter(null);
    expect(a.providerId).toBe("twilio");
    expect(a.capabilities.outbound).toBe(true);
    expect(a.capabilities.liveStreaming).toBe(false);
    const health = await a.healthCheck();
    expect(health.ok).toBe(false);
    expect(health.state).toBe("not_configured");
    await expect(a.initiateOutboundCall({ toNumber: "+1-416-555-0111", agentId: "agent-1" })).rejects.toThrow(/not configured/i);
    await expect(a.transferCall("CA123", { type: "warm", target: "+14165550101" })).rejects.toThrow(/not configured/i);
    await expect(a.endCall("CA123", "done")).rejects.toThrow(/not configured/i);
    await expect(a.getCallStatus("CA123")).rejects.toThrow(/not configured/i);
    await expect(a.handleWebhook(Buffer.from("CallSid=CA123"), "sig", new Headers())).rejects.toThrow(/not configured/i);
    expect(a.classifyError(new Error("429 rate limit")).kind).toBe("RATE_LIMITED");
  });

  it("twilio adapter dials through the REST API with a mock fetch and verifies webhook signatures", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchFn = (async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ sid: "CA MOCK".replace(" ", ""), status: "queued" }), { status: 201 });
    }) as typeof fetch;
    const a = createTwilioAdapter({ accountSid: "ACtest", authToken: "tokentest", phoneNumber: "+14165550100" }, fetchFn);
    const out = await a.initiateOutboundCall({ toNumber: "+1-416-555-0111", agentId: "agent-1", idempotencyKey: "call-1:outbound" });
    expect(out.providerCallId).toBe("CAMOCK");
    expect(calls[0].url).toContain("/Accounts/ACtest/Calls.json");
    expect(String(calls[0].init?.headers ?? "")).not.toContain("tokentest");
    // Signature: HMAC-SHA1 of URL + sorted params, base64.
    const url = "https://healthos.example/api/voice/webhooks/twilio";
    const params = { CallSid: "CA123", CallStatus: "completed" };
    const sig = computeTwilioSignature("tokentest", url, params);
    expect(verifyTwilioSignature("tokentest", url, params, sig)).toBe(true);
    expect(verifyTwilioSignature("tokentest", url, params, "bogus")).toBe(false);
    expect(verifyTwilioSignature("wrongtoken", url, params, sig)).toBe(false);
    const headers = new Headers({ "x-twilio-callback-url": url });
    const body = Buffer.from(new URLSearchParams(params).toString());
    const events = await a.handleWebhook(body, sig, headers);
    expect(events[0].eventType).toBe("call.completed");
    expect(events[0].providerCallId).toBe("CA123");
    await expect(a.handleWebhook(body, "bogus", headers)).rejects.toThrow(/signature verification failed/i);
  });

  it("registry resolves both adapters; provider health lists both honestly", async () => {
    registerVoiceAdapter("simulated", () => simulatedVoiceAdapter);
    expect(getVoiceAdapter("simulated").providerId).toBe("simulated");
    expect(getVoiceAdapter("twilio").providerId).toBe("twilio");
    const health = await getVoiceProviderHealth();
    const sim = health.find((h) => h.providerId === "simulated");
    const tw = health.find((h) => h.providerId === "twilio");
    expect(sim?.state).toBe("up");
    expect(tw?.state).toBe("not_configured");
  });
});

describe("duplicate webhook idempotency (raw ingest)", () => {
  it("a re-delivered simulated event is stored once as duplicate and creates nothing", async () => {
    const eventId = uniq("RV-EVT");
    const raw = Buffer.from(JSON.stringify({ provider_event_id: eventId, event_type: "call.started", provider_call_id: "SIM-X" }));
    const first = await ingestRawProviderEvent(db, { providerId: "simulated", rawBody: raw, signature: "", headers: new Headers(), facilityId: clinicId, organizationId: orgId });
    expect(first.duplicate).toBe(false);
    const second = await ingestRawProviderEvent(db, { providerId: "simulated", rawBody: raw, signature: "", headers: new Headers(), facilityId: clinicId, organizationId: orgId });
    expect(second.duplicate).toBe(true);
    expect(second.eventId).toBe(first.eventId);
    const rows = await db.voiceProviderEvent.findMany({ where: { providerEventId: eventId } });
    expect(rows).toHaveLength(1);
    expect(rows[0].processingStatus).toBe("duplicate");
    const calls = await db.voiceCall.findMany({ where: { providerCallId: "SIM-X" } });
    expect(calls).toHaveLength(0);
  });

  it("an unverifiable event is rejected, never processed", async () => {
    const raw = Buffer.from(JSON.stringify({ event_type: "call.started" }));
    await expect(
      ingestRawProviderEvent(db, { providerId: "simulated", rawBody: raw, signature: "", headers: new Headers(), facilityId: clinicId, organizationId: orgId }),
    ).rejects.toThrow(/cannot be authenticated/i);
  });

  it("a second confirm of a reviewed draft returns the existing task — never a duplicate", async () => {
    const { callId } = await startSimulatedCall(db, adminCtx, { scenarioId: "clinic-inbound-new-patient", facilityId: clinicId });
    const first = await reviewVoiceDraft(db, managerCtx, callId, "confirmed");
    expect(first.taskId).toBeTruthy();
    const second = await reviewVoiceDraft(db, managerCtx, callId, "confirmed");
    expect(second.taskId).toBe(first.taskId);
    const tasks = await db.task.findMany({ where: { relatedEntityType: "voice-call", relatedEntityId: callId } });
    expect(tasks).toHaveLength(1);
    const links = await db.voiceActionLink.findMany({ where: { voiceCallId: callId, actionType: "create_task" } });
    expect(links).toHaveLength(1);
  });
});

describe("outbound compliance (§7.5)", () => {
  it("DNCL negative test: a number on the internal do-not-call list is never dialled", async () => {
    const number = "+1-416-555-0199";
    await recordOptOut(db, { organizationId: orgId, e164Number: number, reason: "test opt-out" });
    const check = await checkOutboundAllowed(db, { organizationId: orgId, toNumber: number, purpose: "appointment_confirmation" });
    expect(check.allowed).toBe(false);
    expect(check.internalDoNotCall).toBe(true);
    await expect(
      placeOutboundCall(db, adminCtx, { facilityId: clinicId, toNumber: number, purpose: "appointment_confirmation", consentBasis: "prior_consent" }),
    ).rejects.toThrow(/do-not-call/i);
    expect(await db.voiceCall.count({ where: { callerNumber: number, direction: "outbound" } })).toBe(0);
  });

  it("a real (non-test) number is blocked while no DNCL subscription exists", async () => {
    const check = await checkOutboundAllowed(db, { organizationId: orgId, toNumber: "+1-416-555-1234", purpose: "callback" });
    expect(check.allowed).toBe(false);
    expect(check.dncl).toBe("not_configured");
    await expect(
      placeOutboundCall(db, adminCtx, { facilityId: clinicId, toNumber: "+1-416-555-1234", purpose: "callback", consentBasis: "existing_relationship" }),
    ).rejects.toThrow(/DNCL/i);
  });

  it("a purpose outside the closed list is refused", async () => {
    expect(isOutboundPurpose("marketing_blast")).toBe(false);
    expect(OUTBOUND_PURPOSES).toContain("appointment_confirmation");
    await expect(
      placeOutboundCall(db, adminCtx, { facilityId: clinicId, toNumber: "+1-416-555-0111", purpose: "marketing_blast", consentBasis: "prior_consent" }),
    ).rejects.toThrow(/closed purpose list/i);
  });

  it("calling-hours gate: 3 a.m. Toronto is outside, 2 p.m. is inside", () => {
    // 03:00 Toronto = 07:00/08:00 UTC depending on DST; use explicit offsets.
    expect(withinCallingHours(new Date("2026-12-10T08:00:00-05:00"))).toBe(false);
    expect(withinCallingHours(new Date("2026-12-10T14:00:00-05:00"))).toBe(true);
    expect(withinCallingHours(new Date("2026-12-10T21:30:00-05:00"))).toBe(false);
  });

  it("opt-out writes to the internal list and blocks the next dial; a second opt-out is a no-op", async () => {
    const number = "+1-416-555-0111";
    const first = await recordVoiceOptOut(db, managerCtx, { facilityId: clinicId, e164Number: number });
    expect(first.created).toBe(true);
    const second = await recordVoiceOptOut(db, managerCtx, { facilityId: clinicId, e164Number: number });
    expect(second.created).toBe(false);
    expect(second.id).toBe(first.id);
    const check = await checkOutboundAllowed(db, { organizationId: orgId, toNumber: number, purpose: "callback" });
    expect(check.allowed).toBe(false);
    const audit = await db.auditEvent.findMany({ where: { organizationId: orgId, action: "voice.opt-out-recorded" } });
    expect(audit.length).toBeGreaterThanOrEqual(1);
  });

  it("a synthetic test-number outbound dial is placed through the simulated adapter with consent proof", async () => {
    const res = await placeOutboundCall(db, adminCtx, {
      facilityId: clinicId,
      toNumber: "+1-416-555-0113",
      purpose: "appointment_confirmation",
      consentBasis: "existing_relationship",
      callerName: "Test Caller (simulated)",
      now: new Date("2026-12-10T14:00:00-05:00"),
    });
    expect(res.provider).toBe("simulated");
    expect(res.providerCallId).toMatch(/^SIM-CALL-/);
    const call = await db.voiceCall.findUnique({
      where: { id: res.callId },
      include: { consents: true, participants: true },
    });
    expect(call?.simulated).toBe(true);
    expect(call?.consents.find((c) => c.consentType === "outbound_callback")?.value).toBe("granted");
    expect(call?.consents.find((c) => c.consentType === "outbound_callback")?.evidence).toContain("existing_relationship");
    expect(call?.participants.map((p) => p.participantType).sort()).toEqual(["agent_ai", "caller"]);
    const blocked = await db.auditEvent.findMany({ where: { organizationId: orgId, action: "voice.outbound-placed", entityId: res.callId } });
    expect(blocked).toHaveLength(1);
  });
});

describe("consent refusal path", () => {
  it("a refusal keeps no transcript, no recording, and transfers to a person", async () => {
    const { callId } = await startSimulatedCall(db, adminCtx, { scenarioId: "inbound-consent-refused", facilityId: clinicId });
    const call = await db.voiceCall.findUnique({
      where: { id: callId },
      include: { transcripts: true, recordings: true, consents: true, participants: true },
    });
    expect(call?.status).toBe("transferred");
    expect(call?.transcriptionStatus).toBe("refused");
    expect(call?.transcripts).toHaveLength(0);
    expect(call?.recordings).toHaveLength(0);
    expect(call?.consents.find((c) => c.consentType === "record")?.value).toBe("refused");
    expect(call?.consents.find((c) => c.consentType === "transcribe")?.value).toBe("refused");
    expect(call?.participants.map((p) => p.participantType)).toContain("caller");
    expect(call?.participants.map((p) => p.participantType)).toContain("agent_ai");
  });
});

describe("emergency protocol (§7.7, live transcript)", () => {
  it("detects the phrase, transfers in order, and audits — pure detection", () => {
    expect(detectEmergency("I can't breathe. I need help.").detected).toBe(true);
    expect(detectEmergency("I can't breathe.").matchedPhrase).toBe("i can't breathe");
    expect(detectEmergency("I'd like to book an appointment next Tuesday.").detected).toBe(false);
    expect(detectEmergency("This is an emergency, get help.").detected).toBe(true);
  });

  it("tries contacts in order and stops at the first answer; nobody answering still gives the 911 guidance", async () => {
    const attempted: string[] = [];
    const res = await runEmergencyProtocol({
      transcriptText: "I can't breathe",
      contacts: [
        { name: "First", target: "first" },
        { name: "Second", target: "second" },
      ],
      attemptTransfer: async (c) => {
        attempted.push(c.name);
        return c.name === "Second";
      },
    });
    expect(res.transferred).toBe(true);
    expect(res.transferredTo).toBe("Second");
    expect(attempted).toEqual(["First", "Second"]);
    expect(res.guidanceGiven).toContain("911");
    const none = await runEmergencyProtocol({
      transcriptText: "chest pain",
      contacts: [{ name: "Only", target: "only" }],
      attemptTransfer: async () => false,
    });
    expect(none.transferred).toBe(false);
    expect(none.guidanceGiven).toContain("911");
  });

  it("a real voice message with an emergency phrase notifies the supervisor and creates an urgent task — but transfers nothing (O1)", async () => {
    // A recorded message has no live caller, so no transfer can
    // happen: the message stays in_progress (awaiting review), no
    // supervisor participant is recorded, and the audit says so.
    const { callId } = await recordVoiceMessage(db, clinicianCtx, {
      facilityId: ltcId,
      callerName: "Test Caller (simulated)",
      transcriptText: "Hi, this is a test. I can't breathe. Please help.",
    });
    const call = await db.voiceCall.findUnique({
      where: { id: callId },
      include: { participants: true, actionLinks: true },
    });
    expect(call?.status).toBe("in_progress");
    expect(call?.disposition).toContain("no live call to transfer");
    expect(call?.participants.map((p) => p.participantType)).not.toContain("supervisor");
    const audit = await db.auditEvent.findMany({ where: { organizationId: orgId, entityType: "VoiceCall", entityId: callId, action: "voice.emergency-detected" } });
    expect(audit).toHaveLength(1);
    const after = audit[0].after as { phrase?: string; phraseSet?: string; transferred?: boolean; liveCall?: boolean };
    expect(after.phrase).toBe("i can't breathe");
    expect(after.phraseSet).toContain("NOT clinically reviewed");
    expect(after.transferred).toBe(false);
    expect(after.liveCall).toBe(false);
    const taskId = call?.actionLinks[0]?.targetId;
    const task = taskId ? await db.task.findUnique({ where: { id: taskId } }) : null;
    expect(task?.priority).toBe("urgent");
    expect(task?.description).toContain("not a live call");
    expect((await verifyAuditChain(db, orgId)).ok).toBe(true);
  });

  it("the scripted emergency scenario still runs end to end", async () => {
    const { callId } = await startSimulatedCall(db, adminCtx, { scenarioId: "inbound-emergency", facilityId: clinicId });
    const call = await db.voiceCall.findUnique({ where: { id: callId }, include: { actionLinks: true } });
    expect(call?.status).toBe("transferred");
    expect(call?.actionLinks).toHaveLength(1);
  });
});

describe("transcription failure degradation", () => {
  it("no GROQ_API_KEY means not configured — never a fake transcript", () => {
    expect(transcriptionStatus({}).configured).toBe(false);
    expect(transcriptionStatus({}).provider).toBe("none");
  });

  it("transcribe without a key throws a not-configured error", async () => {
    await expect(transcribeAudioWithGroq(new Blob(["x"], { type: "audio/webm" }), { apiKey: "" })).rejects.toThrow(/not configured/i);
  });

  it("a provider failure surfaces as an error, never an invented transcript", async () => {
    const failingFetch = (async () => new Response("overloaded", { status: 503 })) as typeof fetch;
    await expect(
      transcribeAudioWithGroq(new Blob(["x"], { type: "audio/webm" }), { apiKey: "test-key", fetchFn: failingFetch }),
    ).rejects.toThrow(/503/);
  });

  it("a failed transcription marks the call failed, keeps no transcript, and creates a human-review task", async () => {
    const { callId, taskId } = await recordTranscriptionFailure(db, clinicianCtx, {
      facilityId: clinicId,
      callerName: "Test Caller (simulated)",
      error: "Groq Whisper returned 503",
    });
    const call = await db.voiceCall.findUnique({ where: { id: callId }, include: { transcripts: true, extractedData: true, outcomes: true } });
    expect(call?.transcriptionStatus).toBe("failed");
    expect(call?.transcripts).toHaveLength(0);
    expect(call?.extractedData).toHaveLength(0);
    expect(call?.outcomes).toHaveLength(0);
    const task = await db.task.findUnique({ where: { id: taskId } });
    expect(task?.title).toContain("Transcribe and review");
    expect(task?.description).toContain("NOT transcribed");
    const audit = await db.auditEvent.findMany({ where: { organizationId: orgId, action: "voice.transcription-failed", entityId: callId } });
    expect(audit).toHaveLength(1);
  });
});

describe("clinical boundary (§7.6)", () => {
  it("the agent prompt carries the hard refusal and the flag routes clinical mentions to review", () => {
    expect(VOICE_AGENT_SYSTEM_PROMPT).toContain("I can't help with medical advice");
    expect(VOICE_AGENT_SYSTEM_PROMPT).toContain("never diagnose");
    expect(flagsClinicalContent("I have chest pain and need a prescription")).toBe(true);
    expect(flagsClinicalContent("I'd like to book an appointment next Tuesday")).toBe(false);
  });
});

describe("agent permissions + participants", () => {
  it("a permission row denying make_outbound blocks the dial; allowing it lets it through", async () => {
    const agent = await db.voiceAgent.findFirst({ where: { organizationId: orgId, facilityId: clinicId, purpose: "outbound_qualification" } });
    expect(agent).toBeTruthy();
    await db.voiceAgentPermission.create({
      data: { organizationId: orgId, facilityId: clinicId, voiceAgentId: agent!.id, role: "Organization Admin", capability: "make_outbound", allowed: false },
    });
    await expect(
      placeOutboundCall(db, adminCtx, { facilityId: clinicId, toNumber: "+1-416-555-0113", purpose: "callback", consentBasis: "prior_consent" }),
    ).rejects.toThrow(/not allowed/);
    await db.voiceAgentPermission.updateMany({ where: { voiceAgentId: agent!.id, capability: "make_outbound" }, data: { allowed: true } });
    const res = await placeOutboundCall(db, adminCtx, { facilityId: clinicId, toNumber: "+1-416-555-0113", purpose: "callback", consentBasis: "prior_consent", now: new Date("2026-12-10T14:00:00-05:00") });
    expect(res.callId).toBeTruthy();
    await db.voiceAgentPermission.deleteMany({ where: { voiceAgentId: agent!.id } });
  });

  it("a transfer records the transferred_to participant", async () => {
    const { callId } = await startSimulatedCall(db, adminCtx, { scenarioId: "clinic-inbound-new-patient", facilityId: clinicId });
    await transferVoiceCall(db, managerCtx, callId, { type: "warm", target: "Front Desk (test)" });
    const call = await db.voiceCall.findUnique({ where: { id: callId }, include: { participants: true } });
    const types = call?.participants.map((p) => p.participantType) ?? [];
    expect(types).toContain("caller");
    expect(types).toContain("agent_ai");
    expect(types).toContain("transferred_to");
  });
});

describe("cross-tenant negatives", () => {
  it("a call from another tenant is invisible: detail and outbound both refuse", async () => {
    const { callId } = await startSimulatedCall(db, adminCtx, { scenarioId: "clinic-inbound-new-patient", facilityId: clinicId });
    // Another tenant's admin cannot read it — org access is refused.
    const otherAdmin = await makeUser(db, org2Id, { name: "Other Admin", role: "Organization Admin" });
    const otherCtx = ctxFor(otherAdmin, ["Organization Admin"]);
    await expect(getVoiceCallDetail(db, otherCtx, callId)).rejects.toThrow();
    // And the DNCL check is tenant-scoped: an opt-out in org A does
    // not block org B, and vice versa.
    const checkOther = await checkOutboundAllowed(db, { organizationId: org2Id, toNumber: "+1-416-555-0199", purpose: "callback" });
    expect(checkOther.internalDoNotCall).toBe(false);
    const checkOurs = await checkOutboundAllowed(db, { organizationId: orgId, toNumber: "+1-416-555-0199", purpose: "callback" });
    expect(checkOurs.internalDoNotCall).toBe(true);
  });
});
