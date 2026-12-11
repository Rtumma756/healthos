// HealthOS Voice service — Phase 5 Track B (simulated provider).
// A call or voice message becomes structured work ONLY after a human
// reviews it: the draft sits in the review queue (inbox kind `voice`)
// until a Manager/Admin confirms, corrects, or rejects it. Only on
// confirm is the Task created — through `voice_action_links` with the
// idempotency key `voice_call_id + action_type`, so a retried webhook
// can never create a second task. No external LLM, no real vendor, no
// real numbers, no live calls, no auto-filing, no multilingual
// summaries yet. Every call carries simulated: true and the UI marks
// it "Simulated — demo data".
import type { Prisma, PrismaClient } from "@prisma/client";
import { withTransactionRetry } from "../db";
import { Prisma as PrismaRuntime } from "@prisma/client";
import type { SessionContext } from "../auth";
import { writeAuditEvent } from "../audit";
import { hasPermission, PermissionDeniedError } from "../permissions";
import { facilityIdsFor, requireFacilityAccess, requireOrgAccess } from "../access";
import { createNotification, managerUserIds } from "./notifications";
import { periodRange } from "./referrals";
import { simulatedVoiceAdapter, simulatedProviderCallId } from "../voice/simulated-adapter";
import { createTwilioAdapter, twilioConfigFromEnv } from "../voice/twilio-adapter";
import { getVoiceAdapter, registerVoiceAdapter, type VoiceProviderAdapter } from "../voice/adapter";
import { checkOutboundAllowed, isOutboundPurpose, recordOptOut, withinCallingHours, type OutboundPurpose } from "../voice/compliance";
import { detectEmergency, EMERGENCY_GUIDANCE, EMERGENCY_HANDOFF_LINE, EMERGENCY_PHRASE_SET_NOT_CLINICALLY_REVIEWED, runEmergencyProtocol } from "../voice/emergency";

// Adapter registry (§2.2): the simulated adapter is registered
// first and is the fallback; the Twilio adapter is registered with
// its env-derived config (null config = inert, "not configured").
// Layer C calls the interface only — never a vendor API directly.
registerVoiceAdapter("simulated", () => simulatedVoiceAdapter);
registerVoiceAdapter("twilio", () => createTwilioAdapter(twilioConfigFromEnv()));

/** Which provider handles a real outbound dial: Twilio when it is
 *  configured, otherwise the simulated adapter (labelled simulated
 *  everywhere it surfaces). The choice is explicit and visible. */
export function realOutboundProvider(): "twilio" | "simulated" {
  return twilioConfigFromEnv() ? "twilio" : "simulated";
}

/** Per-agent capability check (voice_agent_permissions, §4 + §7.4).
 *  Transitional semantics: when no permission rows exist for this
 *  agent + role + capability, the shared `voice` resource matrix
 *  governs (the Phase 5 behaviour). Once rows exist, they govern —
 *  deny-by-default, no "all staff can listen" role. */
export async function checkAgentCapability(
  db: Db,
  input: { voiceAgentId: string; roles: string[]; capability: string },
): Promise<void> {
  const rows = await db.voiceAgentPermission.findMany({
    where: { voiceAgentId: input.voiceAgentId, role: { in: input.roles }, capability: input.capability },
  });
  if (rows.length > 0 && !rows.some((r) => r.allowed)) {
    throw new PermissionDeniedError(
      `voice.${input.capability}`,
      `Your role is not allowed ${input.capability.replace("_", " ")} on this voice agent. Ask your Organization Admin if you need access.`,
    );
  }
}
import { VOICE_SCENARIOS, DISCLOSURE_SCRIPT_V1, type VoiceScenario } from "../voice/scenarios";
import { extractDraftFromTurns } from "../voice/draft-extraction";

type Db = PrismaClient;
type Tx = Prisma.TransactionClient;

const CONSENT_TYPES = ["record", "transcribe", "ai_assist", "outbound_callback"] as const;

function needVoice(ctx: SessionContext, action: "read" | "create" | "approve" | "update"): void {
  if (!hasPermission(ctx.user.roles, "voice", action)) {
    const who =
      action === "approve"
        ? "Only a Facility Manager or Organization Admin can review a voice draft or transfer a call."
        : "Your role does not allow this. Ask your Organization Admin if you need access.";
    throw new PermissionDeniedError(`voice.${action}`, who);
  }
}

function moduleForFacilityKind(kind: string | null | undefined): string {
  return kind === "ltc" ? "ltc" : "clinic";
}

async function createTaskInTx(
  tx: Tx,
  ctx: SessionContext,
  input: { organizationId: string; facilityId: string; title: string; description?: string; priority?: string; module: string; dueAt?: Date | null; assigneeId?: string | null; relatedEntityType: string; relatedEntityId: string },
): Promise<{ id: string }> {
  const created = await tx.task.create({
    data: {
      organizationId: input.organizationId,
      facilityId: input.facilityId,
      title: input.title,
      description: input.description ?? null,
      priority: input.priority ?? "medium",
      module: input.module,
      dueAt: input.dueAt ?? null,
      assigneeId: input.assigneeId ?? null,
      createdById: ctx.user.id,
      relatedEntityType: input.relatedEntityType,
      relatedEntityId: input.relatedEntityId,
    },
  });
  await tx.taskEvent.create({ data: { taskId: created.id, organizationId: input.organizationId, actorId: ctx.user.id, type: "created", detail: null } });
  await writeAuditEvent(tx, {
    organizationId: input.organizationId,
    facilityId: input.facilityId,
    actorId: ctx.user.id,
    action: "task.create",
    entityType: "Task",
    entityId: created.id,
    after: { title: created.title, priority: created.priority },
  });
  if (input.assigneeId && input.assigneeId !== ctx.user.id) {
    await createNotification(tx, input.organizationId, ctx.user.id, {
      userId: input.assigneeId,
      kind: "action",
      text: "A task was assigned to you. Open Tasks to see it.",
      targetScreen: `/app/tasks/${created.id}`,
      targetEntityId: created.id,
    });
  }
  return { id: created.id };
}

interface StartCallInput {
  scenarioId: string;
  facilityId: string;
}

export async function startSimulatedCall(db: Db, ctx: SessionContext, input: StartCallInput): Promise<{ callId: string; status: string }> {
  needVoice(ctx, "create");
  const scenario = VOICE_SCENARIOS[input.scenarioId];
  if (!scenario) throw new Error("Unknown voice scenario.");
  const facility = await db.facility.findUnique({ where: { id: input.facilityId } });
  if (!facility) throw new Error("Facility not found.");
  requireOrgAccess(ctx, facility.organizationId);
  const allowed = await facilityIdsFor(db, ctx);
  requireFacilityAccess(ctx, allowed, facility.id);
  const agent = await db.voiceAgent.findFirst({
    where: { organizationId: ctx.user.organizationId, facilityId: facility.id, purpose: scenario.agentPurpose, status: "active" },
  });
  if (!agent) throw new Error(`No active voice agent for ${scenario.agentPurpose} at this facility.`);
  const phoneNumber = await db.voicePhoneNumber.findFirst({
    where: { organizationId: ctx.user.organizationId, facilityId: facility.id, voiceAgentId: agent.id, status: "active" },
  });

  const startedAt = new Date();
  let providerCallId: string;
  let endStatus = scenario.endStatus;
  let disposition = scenario.disposition;
  if (scenario.direction === "outbound") {
    // The §2 adapter returns a provider call id and a queued
    // status; the scripted outcome is chosen by Layer C (the
    // scenario), not by the adapter — a real adapter cannot know a
    // scripted outcome either.
    const out = await simulatedVoiceAdapter.initiateOutboundCall({
      toNumber: scenario.callerNumber,
      agentId: agent.id,
    });
    providerCallId = out.providerCallId;
    const scriptedOutcome =
      scenario.id === "outbound-callback-no-answer" ? "no_answer" : scenario.id === "outbound-callback-voicemail" ? "voicemail" : "answered";
    endStatus = scriptedOutcome === "answered" ? "completed" : scriptedOutcome === "voicemail" ? "voicemail" : "no_answer";
    if (scriptedOutcome === "answered") disposition = scenario.disposition;
  } else {
    providerCallId = simulatedProviderCallId();
  }
  const durationSeconds = scenario.turns.length * 15;
  const endedAt = new Date(startedAt.getTime() + durationSeconds * 1000);

  // B-2 (Dec 8 fix round): a call whose draft still waits for human
  // review is not finished — it is created in a reviewable
  // (non-terminal) state so the transfer form can reach it. Calls
  // that already ended in a terminal outcome keep that outcome:
  // emergency / consent-refused calls are already `transferred`, and
  // for voicemail / no-answer / interrupted calls the caller is gone,
  // so there is nothing to transfer — but their drafts stay reviewable
  // through the review queue either way.
  const draft = scenario.retainTranscript ? extractDraftFromTurns(scenario.turns, scenario.callerName) : null;
  const status = draft && endStatus === "completed" ? "in_progress" : endStatus;

  const call = await withTransactionRetry(db, async (tx) => {
    // Raw provider event stored BEFORE processing (idempotency rule,
    // VOICE-ARCHITECTURE §3).
    await tx.voiceProviderEvent.create({
      data: {
        organizationId: ctx.user.organizationId,
        facilityId: facility.id,
        providerId: "simulated",
        providerEventId: `${providerCallId}:started`,
        eventType: "call.started",
        rawPayload: { providerCallId, scenarioId: scenario.id, direction: scenario.direction } as Prisma.InputJsonValue,
        processedAt: new Date(),
        processingStatus: "processed",
      },
    });
    const created = await tx.voiceCall.create({
      data: {
        organizationId: ctx.user.organizationId,
        facilityId: facility.id,
        providerId: "simulated",
        providerCallId,
        voiceAgentId: agent.id,
        phoneNumberId: phoneNumber?.id ?? null,
        direction: scenario.direction,
        callerNumber: scenario.callerNumber,
        callerName: scenario.callerName,
        status,
        startedAt,
        endedAt,
        durationSeconds,
        disposition,
        transcriptionStatus: scenario.retainTranscript ? "completed" : "refused",
        idempotencyKey: `${providerCallId}:call`,
        simulated: true,
      },
    });
    // Participants (§4, real-voice round): who is on the call is
    // recorded, not just implied by the transfer card. The AI agent
    // has no user id; human participants do.
    await tx.voiceCallParticipant.create({
      data: { organizationId: ctx.user.organizationId, facilityId: facility.id, voiceCallId: created.id, participantType: "caller", displayName: scenario.callerName, joinedAt: startedAt },
    });
    await tx.voiceCallParticipant.create({
      data: { organizationId: ctx.user.organizationId, facilityId: facility.id, voiceCallId: created.id, participantType: "agent_ai", displayName: agent.name, joinedAt: startedAt },
    });
    for (const [type, value] of Object.entries(scenario.consents)) {
      await tx.voiceConsent.create({
        data: {
          organizationId: ctx.user.organizationId,
          facilityId: facility.id,
          voiceCallId: created.id,
          consentType: type,
          value,
          method: "verbal",
          disclosureVersion: agent.disclosureScriptVersion,
          evidence:
            value === "refused"
              ? "Caller declined recording (scripted scenario) — offered a person instead."
              : "Disclosure played at the start of the call (scripted scenario).",
          recordedBy: "simulated-agent",
        },
      });
    }
    if (scenario.retainTranscript) {
      for (const [idx, turn] of scenario.turns.entries()) {
        await tx.voiceTranscript.create({
          data: {
            organizationId: ctx.user.organizationId,
            facilityId: facility.id,
            voiceCallId: created.id,
            turnIndex: idx,
            speaker: turn.speaker,
            text: turn.text,
            language: "en",
            confidence: turn.confidence,
            startedAt: new Date(startedAt.getTime() + idx * 15000),
            endedAt: new Date(startedAt.getTime() + (idx + 1) * 15000),
          },
        });
      }
    }
    // Draft computed before the transaction (B-2: the creation status
    // above depends on whether a draft awaits review).
    if (draft) {
      for (const f of draft.fields) {
        await tx.voiceExtractedData.create({
          data: {
            organizationId: ctx.user.organizationId,
            facilityId: facility.id,
            voiceCallId: created.id,
            fieldName: f.fieldName,
            fieldValue: f.value,
            confidence: f.confidence,
            sourceTurnRef: f.sourceTurnRef,
            extractionVersion: "1",
            modelUsed: "healthos-voice-rules-1",
            status: "extracted",
          },
        });
      }
      await tx.voiceCallOutcome.create({
        data: {
          organizationId: ctx.user.organizationId,
          facilityId: facility.id,
          voiceCallId: created.id,
          intent: draft.intent,
          disposition,
          summary: draft.summary as unknown as Prisma.InputJsonValue,
          nextAction: draft.summary.actionStillNeeded,
        },
      });
    }
    // A refused recording leaves nothing behind: no recording
    // reference is retained for a call where the caller refused.
    if (scenario.retainTranscript) {
      await tx.voiceRecording.create({
        data: {
          organizationId: ctx.user.organizationId,
          facilityId: facility.id,
          voiceCallId: created.id,
          storageReference: simulatedVoiceAdapter.recordingReference(providerCallId),
          durationSeconds,
          mimeType: "audio/x-simulated-tone",
          retentionUntil: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
        },
      });
    }
    await writeAuditEvent(tx, {
      organizationId: ctx.user.organizationId,
      facilityId: facility.id,
      actorId: ctx.user.id,
      action: "voice.call-started",
      entityType: "VoiceCall",
      entityId: created.id,
      after: { scenarioId: scenario.id, direction: scenario.direction, providerCallId, simulated: true },
    });
    await writeAuditEvent(tx, {
      organizationId: ctx.user.organizationId,
      facilityId: facility.id,
      actorId: ctx.user.id,
      action: "voice.consent-recorded",
      entityType: "VoiceCall",
      entityId: created.id,
      after: { disclosureVersion: agent.disclosureScriptVersion, consents: scenario.consents },
    });
    if (draft) {
      await writeAuditEvent(tx, {
        organizationId: ctx.user.organizationId,
        facilityId: facility.id,
        actorId: ctx.user.id,
        action: "voice.extraction-drafted",
        entityType: "VoiceCall",
        entityId: created.id,
        after: { intent: draft.intent, intentConfidence: draft.intentConfidence, modelUsed: "healthos-voice-rules-1" },
      });
    }

    // Missed / interrupted calls: the system creates a callback task
    // (schedule_callback) so nobody is left un-called. This is NOT a
    // draft-derived action — draft tasks still need human review.
    if (endStatus === "voicemail" || endStatus === "interrupted" || endStatus === "no_answer") {
      const task = await createTaskInTx(tx, ctx, {
        organizationId: ctx.user.organizationId,
        facilityId: facility.id,
        title: `Call back ${scenario.callerName}`,
        description: `${disposition}. The call ended as ${endStatus} (simulated).`,
        priority: "medium",
        module: moduleForFacilityKind(facility.kind),
        dueAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
        relatedEntityType: "voice-call",
        relatedEntityId: created.id,
      });
      await tx.voiceActionLink.create({
        data: {
          organizationId: ctx.user.organizationId,
          facilityId: facility.id,
          voiceCallId: created.id,
          actionType: "schedule_callback",
          targetType: "task",
          targetId: task.id,
          idempotencyKey: `${created.id}:schedule_callback`,
          status: "done",
        },
      });
    }

    // Emergency protocol (spec §2.9, VOICE-ARCHITECTURE §7.7): the
    // phrase is flagged, the script stops, the caller is warm-
    // transferred to the emergency contact, the supervisor is
    // notified immediately, and a human-review task is created for
    // the supervisor (due immediately) even though the transfer
    // succeeded. A missed emergency escalation is a critical defect.
    if (scenario.emergency) {
      const transfer = await simulatedVoiceAdapter.transferCall(providerCallId, {
        type: "warm",
        target: "On-call supervisor (simulated emergency contact)",
      });
      await writeAuditEvent(tx, {
        organizationId: ctx.user.organizationId,
        facilityId: facility.id,
        actorId: ctx.user.id,
        action: "voice.emergency-detected",
        entityType: "VoiceCall",
        entityId: created.id,
        after: { phrase: "I can't breathe", guidance: "If this is an emergency, call 911", transferType: transfer.transferType, target: transfer.target },
      });
      // The briefing the supervisor receives, in the same shape the
      // manual transfer writes (B-2/B-3): without it the transferred
      // call shows no briefing card on its detail page.
      const briefing = {
        caller: scenario.callerName,
        reason: draft?.summary.reason ?? "Emergency — caller needs help now",
        transcriptSoFar: scenario.turns.map((t) => `${t.speaker}: ${t.text.slice(0, 160)}`),
        extractedFields: Object.fromEntries((draft?.fields ?? []).map((f) => [f.fieldName, f.value])),
        facility: facility.name,
      };
      await writeAuditEvent(tx, {
        organizationId: ctx.user.organizationId,
        facilityId: facility.id,
        actorId: ctx.user.id,
        action: "voice.transfer",
        entityType: "VoiceCall",
        entityId: created.id,
        after: { transferType: "warm", target: transfer.target, reason: "emergency phrase", briefing },
      });
      const supervisors = await managerUserIds(tx, ctx.user.organizationId, facility.id);
      const supervisorId = supervisors.find((id) => id !== ctx.user.id) ?? supervisors[0] ?? null;
      const task = await createTaskInTx(tx, ctx, {
        organizationId: ctx.user.organizationId,
        facilityId: facility.id,
        title: `Review the emergency call — ${scenario.callerName}`,
        description: "The caller said \"I can't breathe\". The call was warm-transferred to the on-call supervisor. Review it now — do not wait.",
        priority: "urgent",
        module: moduleForFacilityKind(facility.kind),
        dueAt: new Date(),
        assigneeId: supervisorId,
        relatedEntityType: "voice-call",
        relatedEntityId: created.id,
      });
      await tx.voiceActionLink.create({
        data: {
          organizationId: ctx.user.organizationId,
          facilityId: facility.id,
          voiceCallId: created.id,
          actionType: "create_task",
          targetType: "task",
          targetId: task.id,
          idempotencyKey: `${created.id}:create_task`,
          status: "done",
        },
      });
      if (supervisorId) {
        await createNotification(tx, ctx.user.organizationId, ctx.user.id, {
          userId: supervisorId,
          kind: "warning",
          text: "An emergency call needs your review right now. Open Voice to see it.",
          targetScreen: `/app/voice/calls/${created.id}`,
          targetEntityId: created.id,
        });
      }
    }
    return created;
  });
  return { callId: call.id, status: call.status };
}

/** Record a voice message captured in the app (vendored
 *  @shared/voice push-to-talk / dictation, disclosure shown first)
 *  or typed from the scripted message. The transcript is chunked
 *  into turns and a deterministic draft is extracted; nothing is
 *  filed until a Manager/Admin reviews it. */
export async function recordVoiceMessage(
  db: Db,
  ctx: SessionContext,
  input: { facilityId: string; callerName: string; transcriptText: string },
): Promise<{ callId: string }> {
  needVoice(ctx, "create");
  const text = input.transcriptText.trim();
  if (!text) throw new Error("Say or type the message first — there is nothing to record.");
  if (!input.callerName.trim()) throw new Error("Give the caller's name as given.");
  const facility = await db.facility.findUnique({ where: { id: input.facilityId } });
  if (!facility) throw new Error("Facility not found.");
  requireOrgAccess(ctx, facility.organizationId);
  const allowed = await facilityIdsFor(db, ctx);
  requireFacilityAccess(ctx, allowed, facility.id);
  const agent = await db.voiceAgent.findFirst({
    where: { organizationId: ctx.user.organizationId, facilityId: facility.id, purpose: "ltc_staff", status: "active" },
  });
  const providerCallId = simulatedProviderCallId();
  const startedAt = new Date();
  const sentences = text.split(/(?<=[.!?])\s+/).filter(Boolean);
  const turns = sentences.map((s, i) => ({ speaker: "caller" as const, text: s, confidence: 0.85, turnIndex: i }));
  const draft = extractDraftFromTurns(
    turns.map((t) => ({ speaker: t.speaker, text: t.text, confidence: t.confidence })),
    input.callerName.trim(),
  );
  const call = await withTransactionRetry(db, async (tx) => {
    await tx.voiceProviderEvent.create({
      data: {
        organizationId: ctx.user.organizationId,
        facilityId: facility.id,
        providerId: "simulated",
        providerEventId: `${providerCallId}:message`,
        eventType: "message.received",
        rawPayload: { providerCallId, direction: "message" } as Prisma.InputJsonValue,
        processedAt: new Date(),
        processingStatus: "processed",
      },
    });
    const created = await tx.voiceCall.create({
      data: {
        organizationId: ctx.user.organizationId,
        facilityId: facility.id,
        providerId: "simulated",
        providerCallId,
        voiceAgentId: agent?.id ?? null,
        direction: "message",
        callerName: input.callerName.trim(),
        // B-2: a recorded message always carries a draft awaiting
        // review, so it is created reviewable (in_progress), not
        // completed — completed means reviewed (or no review needed).
        status: "in_progress",
        startedAt,
        endedAt: new Date(startedAt.getTime() + turns.length * 10000),
        durationSeconds: turns.length * 10,
        disposition: "staff voice message — draft waiting for review",
        transcriptionStatus: "completed",
        idempotencyKey: `${providerCallId}:message`,
        simulated: true,
      },
    });
    for (const type of CONSENT_TYPES) {
      await tx.voiceConsent.create({
        data: {
          organizationId: ctx.user.organizationId,
          facilityId: facility.id,
          voiceCallId: created.id,
          consentType: type,
          value: type === "outbound_callback" ? "not_given" : "granted",
          method: "verbal",
          disclosureVersion: agent?.disclosureScriptVersion ?? "1",
          evidence: "Disclosure shown in the app before recording.",
          recordedBy: ctx.user.id,
        },
      });
    }
    for (const t of turns) {
      await tx.voiceTranscript.create({
        data: {
          organizationId: ctx.user.organizationId,
          facilityId: facility.id,
          voiceCallId: created.id,
          turnIndex: t.turnIndex,
          speaker: t.speaker,
          text: t.text,
          language: "en",
          confidence: t.confidence,
        },
      });
    }
    for (const f of draft.fields) {
      await tx.voiceExtractedData.create({
        data: {
          organizationId: ctx.user.organizationId,
          facilityId: facility.id,
          voiceCallId: created.id,
          fieldName: f.fieldName,
          fieldValue: f.value,
          confidence: f.confidence,
          sourceTurnRef: f.sourceTurnRef,
          extractionVersion: "1",
          modelUsed: "healthos-voice-rules-1",
          status: "extracted",
        },
      });
    }
    await tx.voiceCallOutcome.create({
      data: {
        organizationId: ctx.user.organizationId,
        facilityId: facility.id,
        voiceCallId: created.id,
        intent: draft.intent,
        disposition: "staff voice message — draft waiting for review",
        summary: draft.summary as unknown as Prisma.InputJsonValue,
        nextAction: draft.summary.actionStillNeeded,
      },
    });
    // LIVE emergency detection (§7.7): the detection runs on the
    // real transcript, not only on the scripted scenario. A recorded
    // message has NO live caller, so there is nothing to transfer —
    // O1: the old code ran the simulated adapter's transferCall here
    // and recorded a "warm transfer" for a message that was never a
    // call. The protocol still runs (detection + 911 guidance in the
    // audit), the supervisor is notified immediately, and a
    // human-review task is created (due now). The message stays
    // in_progress — reviewable, not "transferred". The phrase set is
    // NOT clinically reviewed — see emergency.ts.
    const emergency = detectEmergency(text);
    if (emergency.detected) {
      const protocol = await runEmergencyProtocol({
        transcriptText: text,
        // No live caller: no contacts to transfer to. The protocol
        // records transferred: false and the 911 guidance.
        contacts: [],
        attemptTransfer: async () => false,
      });
      await writeAuditEvent(tx, {
        organizationId: ctx.user.organizationId,
        facilityId: facility.id,
        actorId: ctx.user.id,
        action: "voice.emergency-detected",
        entityType: "VoiceCall",
        entityId: created.id,
        after: {
          phrase: emergency.matchedPhrase,
          evidence: emergency.evidence,
          phraseSet: EMERGENCY_PHRASE_SET_NOT_CLINICALLY_REVIEWED,
          guidance: EMERGENCY_GUIDANCE,
          handoffLine: EMERGENCY_HANDOFF_LINE,
          attempts: protocol.attempts.map((a) => ({ contact: a.contact.name, answered: a.answered, error: a.error ?? null })),
          transferred: protocol.transferred,
          transferredTo: protocol.transferredTo,
          liveCall: false,
        },
      });
      // No supervisor participant row: nobody joined a live call.
      // The message stays in_progress (draft waiting for review);
      // only the disposition changes, to honest wording.
      await tx.voiceCall.update({
        where: { id: created.id },
        data: { disposition: "emergency phrase — recorded message, no live call to transfer; supervisor notified" },
      });
      const supervisors = await managerUserIds(tx, ctx.user.organizationId, facility.id);
      const supervisorId = supervisors.find((id) => id !== ctx.user.id) ?? supervisors[0] ?? null;
      const task = await createTaskInTx(tx, ctx, {
        organizationId: ctx.user.organizationId,
        facilityId: facility.id,
        title: `Review the emergency message — ${input.callerName.trim()}`,
        description: `The caller said "${emergency.matchedPhrase}". This was a recorded message, not a live call, so no transfer was possible. The on-call supervisor has been notified. Review it now — do not wait.`,
        priority: "urgent",
        module: moduleForFacilityKind(facility.kind),
        dueAt: new Date(),
        assigneeId: supervisorId,
        relatedEntityType: "voice-call",
        relatedEntityId: created.id,
      });
      await tx.voiceActionLink.create({
        data: {
          organizationId: ctx.user.organizationId,
          facilityId: facility.id,
          voiceCallId: created.id,
          actionType: "create_task",
          targetType: "task",
          targetId: task.id,
          idempotencyKey: `${created.id}:create_task`,
          status: "done",
        },
      });
      if (supervisorId) {
        await createNotification(tx, ctx.user.organizationId, ctx.user.id, {
          userId: supervisorId,
          kind: "warning",
          text: "An emergency voice message needs your review right now. Open Voice to see it.",
          targetScreen: `/app/voice/calls/${created.id}`,
          targetEntityId: created.id,
        });
      }
    }
    await tx.voiceRecording.create({
      data: {
        organizationId: ctx.user.organizationId,
        facilityId: facility.id,
        voiceCallId: created.id,
        storageReference: simulatedVoiceAdapter.recordingReference(providerCallId),
        durationSeconds: turns.length * 10,
        mimeType: "audio/x-simulated-tone",
        retentionUntil: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      },
    });
    await writeAuditEvent(tx, {
      organizationId: ctx.user.organizationId,
      facilityId: facility.id,
      actorId: ctx.user.id,
      action: "voice.message-recorded",
      entityType: "VoiceCall",
      entityId: created.id,
      after: { direction: "message", intent: draft.intent, simulated: true },
    });
    await writeAuditEvent(tx, {
      organizationId: ctx.user.organizationId,
      facilityId: facility.id,
      actorId: ctx.user.id,
      action: "voice.extraction-drafted",
      entityType: "VoiceCall",
      entityId: created.id,
      after: { intent: draft.intent, intentConfidence: draft.intentConfidence, modelUsed: "healthos-voice-rules-1" },
    });
    return created;
  });
  return { callId: call.id };
}

/** Human review of a drafted action (Manager/Admin only, Phase 2 D2).
 *  Confirm creates exactly one Task via voice_action_links — a second
 *  confirm returns the existing task, never a second one. Reject
 *  creates nothing and closes the call as rejected_after_review. */
export async function reviewVoiceDraft(
  db: Db,
  ctx: SessionContext,
  callId: string,
  decision: "confirmed" | "corrected" | "rejected",
  opts: { reason?: string; corrections?: Record<string, string> } = {},
): Promise<{ callId: string; taskId: string | null; decision: string }> {
  needVoice(ctx, "approve");
  const call = await db.voiceCall.findUnique({
    where: { id: callId },
    include: { outcomes: true, facility: true, extractedData: true },
  });
  if (!call) throw new Error("Call not found.");
  requireOrgAccess(ctx, call.organizationId);
  const allowed = await facilityIdsFor(db, ctx);
  requireFacilityAccess(ctx, allowed, call.facilityId);
  const outcome = call.outcomes[0] ?? null;
  if (!outcome) throw new Error("This call has no draft to review.");
  if (outcome.reviewDecision) {
    if (outcome.reviewDecision === "confirmed" && decision === "confirmed") {
      const link = await db.voiceActionLink.findUnique({ where: { idempotencyKey: `${call.id}:create_task` } });
      return { callId: call.id, taskId: link?.targetId ?? null, decision: "confirmed" };
    }
    throw new Error(`This draft has already been reviewed (${outcome.reviewDecision}). A review cannot be changed here — record a correction as a new task.`);
  }
  if (decision === "rejected" && !opts.reason?.trim()) {
    throw new Error("Give a reason for rejecting the draft.");
  }
  const now = new Date();
  if (decision === "rejected") {
    await withTransactionRetry(db, async (tx) => {
      await tx.voiceCallOutcome.update({
        where: { id: outcome.id },
        data: { reviewDecision: "rejected", reviewedById: ctx.user.id, reviewedAt: now, reviewReason: opts.reason!.trim() },
      });
      await tx.voiceExtractedData.updateMany({ where: { voiceCallId: call.id }, data: { status: "rejected" } });
      await tx.voiceCall.update({ where: { id: call.id }, data: { status: "rejected_after_review", endedAt: now } });
      await writeAuditEvent(tx, {
        organizationId: call.organizationId,
        facilityId: call.facilityId,
        actorId: ctx.user.id,
        action: "voice.review-rejected",
        entityType: "VoiceCall",
        entityId: call.id,
        after: { reason: opts.reason!.trim() },
      });
    });
    return { callId: call.id, taskId: null, decision: "rejected" };
  }

  // confirmed / corrected — idempotent task creation via the link row.
  const result = await withTransactionRetry(db, async (tx) => {
    const existingLink = await tx.voiceActionLink.findUnique({ where: { idempotencyKey: `${call.id}:create_task` } });
    if (existingLink?.targetId) {
      return { taskId: existingLink.targetId, created: false };
    }
    if (decision === "corrected" && opts.corrections) {
      for (const [fieldName, value] of Object.entries(opts.corrections)) {
        if (!value.trim()) continue;
        await tx.voiceExtractedData.updateMany({
          where: { voiceCallId: call.id, fieldName },
          data: { fieldValue: value.trim(), status: "corrected" },
        });
      }
    }
    const summary = (outcome.summary ?? {}) as { actionStillNeeded?: string; reason?: string; caller?: string };
    const task = await createTaskInTx(tx, ctx, {
      organizationId: call.organizationId,
      facilityId: call.facilityId,
      title: `Follow up — ${call.callerName ?? "caller"} (${outcome.intent ?? "voice call"})`,
      description: `${summary.actionStillNeeded ?? "Follow up on this call."}${summary.reason ? ` Caller said: ${summary.reason}` : ""}`,
      priority: outcome.intent === "emergency_signal" ? "urgent" : "medium",
      module: moduleForFacilityKind(call.facility?.kind),
      assigneeId: outcome.nextActionOwnerId,
      relatedEntityType: "voice-call",
      relatedEntityId: call.id,
    });
    await tx.voiceActionLink.create({
      data: {
        organizationId: call.organizationId,
        facilityId: call.facilityId,
        voiceCallId: call.id,
        actionType: "create_task",
        targetType: "task",
        targetId: task.id,
        idempotencyKey: `${call.id}:create_task`,
        status: "done",
      },
    });
    await tx.voiceExtractedData.updateMany({
      where: { voiceCallId: call.id, status: "extracted" },
      data: { status: "verified" },
    });
    await tx.voiceCallOutcome.update({
      where: { id: outcome.id },
      data: { reviewDecision: decision, reviewedById: ctx.user.id, reviewedAt: now },
    });
    // B-2: reviewing the draft finishes the call — a call that was
    // waiting for review moves to `completed`, so it leaves the review
    // queue and can no longer be transferred. Calls that ended another
    // way (voicemail, interrupted, already transferred) keep their
    // outcome status.
    if (call.status === "in_progress") {
      await tx.voiceCall.update({ where: { id: call.id }, data: { status: "completed" } });
    }
    await writeAuditEvent(tx, {
      organizationId: call.organizationId,
      facilityId: call.facilityId,
      actorId: ctx.user.id,
      action: decision === "corrected" ? "voice.review-corrected" : "voice.review-confirmed",
      entityType: "VoiceCall",
      entityId: call.id,
      after: { decision, taskId: task.id, corrections: opts.corrections ?? null },
    });
    return { taskId: task.id, created: true };
  });
  return { callId: call.id, taskId: result.taskId, decision };
}

/** Transfer a call to a scripted human (Manager/Admin only). The
 *  briefing the human receives — caller, reason, transcript-so-far,
 *  extracted fields, facility — is shown on the call detail and
 *  recorded on the audit event. */
export async function transferVoiceCall(
  db: Db,
  ctx: SessionContext,
  callId: string,
  input: { type: "warm" | "cold"; target: string },
): Promise<{ callId: string; status: string }> {
  needVoice(ctx, "approve");
  const call = await db.voiceCall.findUnique({
    where: { id: callId },
    include: { facility: true, transcripts: { orderBy: { turnIndex: "asc" }, take: 3 }, extractedData: true, outcomes: true },
  });
  if (!call) throw new Error("Call not found.");
  requireOrgAccess(ctx, call.organizationId);
  const allowed = await facilityIdsFor(db, ctx);
  requireFacilityAccess(ctx, allowed, call.facilityId);
  const terminal = ["completed", "rejected_after_review", "transferred", "interrupted", "voicemail", "no_answer"];
  if (terminal.includes(call.status)) {
    throw new Error(`This call is ${call.status} — it cannot be transferred now.`);
  }
  if (!input.target.trim()) throw new Error("Say who the call is transferred to.");
  const outcome = call.outcomes[0] ?? null;
  const summary = (outcome?.summary ?? {}) as { reason?: string };
  const briefing = {
    caller: call.callerName ?? call.callerNumber ?? "Unknown caller",
    reason: summary.reason ?? outcome?.intent ?? "No reason recorded yet",
    transcriptSoFar: call.transcripts.map((t) => `${t.speaker}: ${t.text.slice(0, 160)}`),
    extractedFields: Object.fromEntries(call.extractedData.map((f) => [f.fieldName, f.fieldValue])),
    facility: call.facility?.name ?? "—",
  };
  const result = await simulatedVoiceAdapter.transferCall(call.providerCallId, { type: input.type, target: input.target.trim() });
  await withTransactionRetry(db, async (tx) => {
    await tx.voiceCall.update({
      where: { id: call.id },
      data: { status: "transferred", endedAt: new Date(), disposition: `Transferred (${input.type}) to ${input.target.trim()}` },
    });
    await tx.voiceCallParticipant.create({
      data: { organizationId: call.organizationId, facilityId: call.facilityId, voiceCallId: call.id, participantType: "transferred_to", displayName: input.target.trim(), joinedAt: new Date() },
    });
    await writeAuditEvent(tx, {
      organizationId: call.organizationId,
      facilityId: call.facilityId,
      actorId: ctx.user.id,
      action: "voice.transfer",
      entityType: "VoiceCall",
      entityId: call.id,
      after: { transferType: input.type, target: input.target.trim(), transferredAt: result.at.toISOString(), briefing } as unknown as Prisma.InputJsonValue,
    });
  });
  return { callId: call.id, status: "transferred" };
}

/** Ingest a raw provider event with idempotency by provider event id
 *  (VOICE-ARCHITECTURE §3): a re-delivered event is stored as
 *  `duplicate` and ignored — it never creates a second call, task,
 *  or lead. Unverifiable events are rejected, never processed. */
export async function ingestProviderEvent(
  db: Db,
  ctx: SessionContext | null,
  input: { providerEventId: string; eventType: string; voiceCallId?: string | null; rawPayload?: unknown; facilityId: string },
): Promise<{ duplicate: boolean; eventId: string }> {
  const check = simulatedVoiceAdapter.verifyWebhook({ provider_event_id: input.providerEventId, event_type: input.eventType });
  if (!check.verified) throw new Error(check.reason ?? "Provider event could not be authenticated — ignored.");
  const orgId = ctx?.user.organizationId;
  const facility = await db.facility.findUnique({ where: { id: input.facilityId } });
  if (!facility) throw new Error("Facility not found.");
  if (orgId) requireOrgAccess(ctx!, facility.organizationId);
  const existing = await db.voiceProviderEvent.findUnique({
    where: { providerId_providerEventId: { providerId: "simulated", providerEventId: input.providerEventId } },
  });
  if (existing) {
    if (existing.processingStatus !== "duplicate") {
      await db.voiceProviderEvent.update({ where: { id: existing.id }, data: { processingStatus: "duplicate" } });
    }
    return { duplicate: true, eventId: existing.id };
  }
  const created = await db.voiceProviderEvent.create({
    data: {
      organizationId: facility.organizationId,
      facilityId: facility.id,
      providerId: "simulated",
      providerEventId: input.providerEventId,
      voiceCallId: input.voiceCallId ?? null,
      eventType: input.eventType,
      rawPayload: (input.rawPayload ?? {}) as Prisma.InputJsonValue,
      processedAt: new Date(),
      processingStatus: "processed",
    },
  });
  return { duplicate: false, eventId: created.id };
}

// ---------- Lists / detail (UI reads) ----------

export interface VoiceCallListRow {
  id: string;
  callerName: string | null;
  callerNumber: string | null;
  direction: string;
  providerId: string;
  agentName: string;
  facilityId: string;
  facilityName: string;
  facilityKind: string | null;
  startedAt: Date;
  durationSeconds: number | null;
  status: string;
  simulated: boolean;
  needsReview: boolean;
}

export async function listVoiceCalls(db: Db, ctx: SessionContext, filters: { q?: string; direction?: string; status?: string; facilityId?: string } = {}): Promise<VoiceCallListRow[]> {
  if (!hasPermission(ctx.user.roles, "voice", "read")) return [];
  const allowed = await facilityIdsFor(db, ctx);
  const calls = await db.voiceCall.findMany({
    where: {
      organizationId: ctx.user.organizationId,
      facilityId: { in: allowed },
      ...(filters.direction ? { direction: filters.direction } : {}),
      ...(filters.status === "needs-review"
        ? { outcomes: { some: { reviewDecision: null } }, status: { not: "rejected_after_review" } }
        : filters.status
          ? { status: filters.status }
          : {}),
      ...(filters.facilityId && allowed.includes(filters.facilityId) ? { facilityId: filters.facilityId } : {}),
    },
    include: { voiceAgent: { select: { name: true } }, facility: { select: { name: true, kind: true } }, outcomes: { select: { reviewDecision: true } }, extractedData: { select: { id: true } } },
    orderBy: { startedAt: "desc" },
  });
  const q = (filters.q ?? "").trim().toLowerCase();
  return calls
    .map((c) => ({
      id: c.id,
      callerName: c.callerName,
      callerNumber: c.callerNumber,
      direction: c.direction,
      providerId: c.providerId,
      agentName: c.voiceAgent?.name ?? "—",
      facilityId: c.facilityId,
      facilityName: c.facility?.name ?? "—",
      facilityKind: c.facility?.kind ?? null,
      startedAt: c.startedAt,
      durationSeconds: c.durationSeconds,
      status: c.status,
      simulated: c.simulated,
      needsReview: (c.outcomes[0]?.reviewDecision ?? null) === null && c.extractedData.length > 0 && c.status !== "rejected_after_review",
    }))
    .filter((r) => (!q || `${r.callerName ?? ""} ${r.callerNumber ?? ""} ${r.agentName}`.toLowerCase().includes(q)));
}

export async function listVoiceCallsNeedingReview(db: Db, ctx: SessionContext): Promise<VoiceCallListRow[]> {
  if (!hasPermission(ctx.user.roles, "voice", "read")) return [];
  const rows = await listVoiceCalls(db, ctx, {});
  return rows.filter((r) => r.needsReview);
}

export async function getVoiceCallDetail(db: Db, ctx: SessionContext, callId: string) {
  needVoice(ctx, "read");
  const call = await db.voiceCall.findUnique({
    where: { id: callId },
    include: {
      voiceAgent: true,
      phoneNumber: true,
      facility: true,
      transcripts: { orderBy: { turnIndex: "asc" } },
      consents: true,
      extractedData: true,
      outcomes: { include: { reviewedBy: { select: { name: true } }, nextActionOwner: { select: { name: true } } } },
      actionLinks: true,
      recordings: true,
      participants: { include: { user: { select: { name: true } } }, orderBy: { joinedAt: "asc" } },
    },
  });
  if (!call) throw new Error("Call not found.");
  requireOrgAccess(ctx, call.organizationId);
  const allowed = await facilityIdsFor(db, ctx);
  requireFacilityAccess(ctx, allowed, call.facilityId);
  const linkTargetIds = call.actionLinks.map((l) => l.targetId).filter((id): id is string => !!id);
  const linkedTasks = linkTargetIds.length
    ? await db.task.findMany({ where: { id: { in: linkTargetIds } }, include: { assignee: { select: { name: true } } } })
    : [];
  const history = await db.auditEvent.findMany({
    where: { organizationId: call.organizationId, entityType: "VoiceCall", entityId: call.id },
    orderBy: { createdAt: "asc" },
    include: { actor: { select: { name: true } } },
  });
  const transferEvent = [...history].reverse().find((e) => e.action === "voice.transfer");
  const transferBriefing = (transferEvent?.after as { briefing?: unknown } | null)?.briefing ?? null;
  const outcome = call.outcomes[0] ?? null;
  return {
    call,
    outcome,
    linkedTasks,
    history,
    transferBriefing,
    canReview: hasPermission(ctx.user.roles, "voice", "approve"),
    canTransfer: hasPermission(ctx.user.roles, "voice", "approve"),
    disclosureScript: DISCLOSURE_SCRIPT_V1,
  };
}

export interface VoiceReportFigures {
  from: Date | null;
  needingReview: number;
  completed: number;
}

export async function voiceReportFigures(db: Db, ctx: SessionContext, period: string, now: Date = new Date()): Promise<VoiceReportFigures> {
  const range = periodRange(period, now);
  const allowed = await facilityIdsFor(db, ctx);
  const needingReview = await db.voiceCall.count({
    where: {
      organizationId: ctx.user.organizationId,
      facilityId: { in: allowed },
      status: { not: "rejected_after_review" },
      outcomes: { some: { reviewDecision: null } },
      extractedData: { some: {} },
    },
  });
  const completed = await db.voiceCall.count({
    where: {
      organizationId: ctx.user.organizationId,
      facilityId: { in: allowed },
      status: "completed",
      ...(range ? { createdAt: { gte: range.from, lte: range.to } } : {}),
    },
  });
  return { from: range?.from ?? null, needingReview, completed };
}

// ---------- Real-voice round (Dec 10, 2026) ----------

/** Provider health for the Voice dashboard — every registered
 *  adapter, honestly reported. A provider that is not configured
 *  shows as such; it is never shown as up. */
export async function getVoiceProviderHealth(): Promise<
  Array<{ providerId: string; ok: boolean; state: string; message: string; latencyMs: number | null | undefined; capabilities: VoiceProviderAdapter["capabilities"] }>
> {
  const out = [];
  for (const providerId of ["simulated", "twilio"] as const) {
    const adapter = getVoiceAdapter(providerId);
    const health = await adapter.healthCheck();
    out.push({ providerId, ok: health.ok, state: health.state, message: health.message, latencyMs: health.latencyMs, capabilities: adapter.capabilities });
  }
  return out;
}

/** Place a REAL outbound call (proposal Phase 4, MVP step 5) —
 *  after the core loop is proven, never before. Gates, in order:
 *  shared-matrix permission → agent make_outbound capability →
 *  closed purpose list → internal do-not-call + DNCL boundary →
 *  calling hours → consent/relationship proof. ANY gate failing
 *  blocks the dial and writes an audit event (`voice.outbound-
 *  blocked`); nothing is dialled, no provider call id is issued.
 *  A successful dial issues exactly one provider call with a
 *  client-generated idempotency key (voice_call_id + operation), so
 *  a retried dial never places two calls. The call is created in
 *  `queued` first and updated with the provider call id after the
 *  dial — the §3 lifecycle, not a fire-and-forget. */
export async function placeOutboundCall(
  db: Db,
  ctx: SessionContext,
  input: {
    facilityId: string;
    toNumber: string;
    purpose: string;
    /** Proof relied on for this call — stored on voice_consents. */
    consentBasis: "prior_consent" | "existing_relationship";
    callerName?: string;
    /** Injectable clock for the calling-hours gate (tests). */
    now?: Date;
  },
): Promise<{ callId: string; provider: string; providerCallId: string; status: string }> {
  needVoice(ctx, "create");
  const facility = await db.facility.findUnique({ where: { id: input.facilityId } });
  if (!facility) throw new Error("Facility not found.");
  requireOrgAccess(ctx, facility.organizationId);
  const allowed = await facilityIdsFor(db, ctx);
  requireFacilityAccess(ctx, allowed, facility.id);
  const agent = await db.voiceAgent.findFirst({
    where: { organizationId: ctx.user.organizationId, facilityId: facility.id, purpose: "outbound_qualification", status: "active" },
  });
  if (!agent) throw new Error("No active outbound voice agent at this facility.");
  await checkAgentCapability(db, { voiceAgentId: agent.id, roles: ctx.user.roles, capability: "make_outbound" });

  const fail = async (reason: string): Promise<never> => {
    await writeAuditEvent(db, {
      organizationId: ctx.user.organizationId,
      facilityId: facility.id,
      actorId: ctx.user.id,
      action: "voice.outbound-blocked",
      entityType: "VoiceCall",
      entityId: null, // no call row exists — the dial was blocked before creation
      after: { toNumber: input.toNumber, purpose: input.purpose, reason },
    });
    throw new Error(reason);
  };

  if (!isOutboundPurpose(input.purpose)) {
    await fail(
      `Calling purpose '${input.purpose}' is not on the closed purpose list. No call is placed outside its declared purpose.`,
    );
  }
  const compliance = await checkOutboundAllowed(db, { organizationId: ctx.user.organizationId, toNumber: input.toNumber, purpose: input.purpose });
  if (!compliance.allowed) await fail(compliance.reason);
  if (!withinCallingHours(input.now ?? new Date())) {
    await fail("Outside calling hours (9 a.m.–9 p.m. America/Toronto). The call was not placed.");
  }

  const provider = realOutboundProvider();
  const adapter = getVoiceAdapter(provider);
  if (!adapter.capabilities.outbound) {
    await fail(`Provider '${provider}' does not support outbound calls. No call was placed.`);
  }
  const phoneNumber = await db.voicePhoneNumber.findFirst({
    where: { organizationId: ctx.user.organizationId, facilityId: facility.id, voiceAgentId: agent.id, status: "active" },
  });

  // Create the call row first (status queued), then dial with the
  // call id as the idempotency key — a retried dial reuses the key.
  const pendingId = `PENDING-${crypto.randomUUID()}`;
  const startedAt = new Date();
  const call = await db.voiceCall.create({
    data: {
      organizationId: ctx.user.organizationId,
      facilityId: facility.id,
      providerId: provider,
      providerCallId: pendingId,
      voiceAgentId: agent.id,
      phoneNumberId: phoneNumber?.id ?? null,
      direction: "outbound",
      callerNumber: input.toNumber,
      callerName: input.callerName ?? null,
      status: "queued",
      startedAt,
      disposition: `Outbound — ${input.purpose} (consent basis: ${input.consentBasis})`,
      transcriptionStatus: "pending",
      idempotencyKey: `${pendingId}:outbound`,
      simulated: provider === "simulated",
    },
  });
  let dial;
  try {
    dial = await adapter.initiateOutboundCall({
      toNumber: input.toNumber,
      fromNumber: phoneNumber?.e164Number,
      agentId: agent.id,
      purpose: input.purpose as OutboundPurpose,
      idempotencyKey: `${call.id}:outbound`,
    });
  } catch (err) {
    await db.voiceCall.update({ where: { id: call.id }, data: { status: "interrupted", disposition: `Dial failed: ${err instanceof Error ? err.message : String(err)}` } });
    await writeAuditEvent(db, {
      organizationId: ctx.user.organizationId,
      facilityId: facility.id,
      actorId: ctx.user.id,
      action: "voice.outbound-failed",
      entityType: "VoiceCall",
      entityId: call.id,
      after: { toNumber: input.toNumber, purpose: input.purpose, provider, error: err instanceof Error ? err.message : String(err) },
    });
    throw err;
  }
  await withTransactionRetry(db, async (tx) => {
    await tx.voiceCall.update({
      where: { id: call.id },
      data: { providerCallId: dial.providerCallId, status: dial.status === "queued" || dial.status === "answered" ? "in_progress" : dial.status, idempotencyKey: `${call.id}:outbound` },
    });
    await tx.voiceProviderEvent.create({
      data: {
        organizationId: ctx.user.organizationId,
        facilityId: facility.id,
        providerId: provider,
        providerEventId: `${dial.providerCallId}:started`,
        voiceCallId: call.id,
        eventType: "call.started",
        rawPayload: { providerCallId: dial.providerCallId, direction: "outbound", purpose: input.purpose, idempotencyKey: `${call.id}:outbound` } as Prisma.InputJsonValue,
        processedAt: new Date(),
        processingStatus: "processed",
      },
    });
    // Consent/relationship proof for this call (§7.5) — stored on
    // voice_consents, never assumed from a previous call.
    await tx.voiceConsent.create({
      data: {
        organizationId: ctx.user.organizationId,
        facilityId: facility.id,
        voiceCallId: call.id,
        consentType: "outbound_callback",
        value: "granted",
        method: "prior_written",
        disclosureVersion: agent.disclosureScriptVersion,
        evidence: `Outbound ${input.purpose} — basis: ${input.consentBasis}. DNCL status: ${compliance.dncl} (test-number-only allowance: ${compliance.testNumberOnly}).`,
        recordedBy: ctx.user.id,
      },
    });
    await tx.voiceCallParticipant.create({
      data: { organizationId: ctx.user.organizationId, facilityId: facility.id, voiceCallId: call.id, participantType: "caller", displayName: input.callerName ?? input.toNumber, joinedAt: startedAt },
    });
    await tx.voiceCallParticipant.create({
      data: { organizationId: ctx.user.organizationId, facilityId: facility.id, voiceCallId: call.id, participantType: "agent_ai", displayName: agent.name, joinedAt: startedAt },
    });
    await writeAuditEvent(tx, {
      organizationId: ctx.user.organizationId,
      facilityId: facility.id,
      actorId: ctx.user.id,
      action: "voice.outbound-placed",
      entityType: "VoiceCall",
      entityId: call.id,
      after: { toNumber: input.toNumber, purpose: input.purpose, provider, providerCallId: dial.providerCallId, consentBasis: input.consentBasis, dncl: compliance.dncl, testNumberOnly: compliance.testNumberOnly },
    });
  });
  return { callId: call.id, provider, providerCallId: dial.providerCallId, status: dial.status };
}

/** Transcription-failure degradation (§2.3, never silent): the
 *  recording/transcription failed, so the call still exists as a
 *  call — marked transcription_failed, NO transcript rows, NO
 *  extraction — and a human-review task is created from the call log
 *  instead of from a transcript. The gap is visible; the call is
 *  never presented as transcribed. */
export async function recordTranscriptionFailure(
  db: Db,
  ctx: SessionContext,
  input: { facilityId: string; callerName: string; error: string; direction?: string },
): Promise<{ callId: string; taskId: string }> {
  needVoice(ctx, "create");
  const facility = await db.facility.findUnique({ where: { id: input.facilityId } });
  if (!facility) throw new Error("Facility not found.");
  requireOrgAccess(ctx, facility.organizationId);
  const allowed = await facilityIdsFor(db, ctx);
  requireFacilityAccess(ctx, allowed, facility.id);
  const providerCallId = simulatedProviderCallId();
  const startedAt = new Date();
  const result = await withTransactionRetry(db, async (tx) => {
    const created = await tx.voiceCall.create({
      data: {
        organizationId: ctx.user.organizationId,
        facilityId: facility.id,
        providerId: "simulated",
        providerCallId,
        direction: input.direction ?? "message",
        callerName: input.callerName.trim(),
        status: "in_progress",
        startedAt,
        endedAt: startedAt,
        durationSeconds: 0,
        disposition: "Transcription failed — a person must review this call from the call log.",
        transcriptionStatus: "failed",
        idempotencyKey: `${providerCallId}:transcription-failed`,
        simulated: true,
      },
    });
    const task = await createTaskInTx(tx, ctx, {
      organizationId: ctx.user.organizationId,
      facilityId: facility.id,
      title: `Transcribe and review — ${input.callerName.trim()}`,
      description: `Transcription failed (${input.error}). Listen to the call / message and file the follow-up by hand — it was NOT transcribed.`,
      priority: "high",
      module: moduleForFacilityKind(facility.kind),
      dueAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      relatedEntityType: "voice-call",
      relatedEntityId: created.id,
    });
    await tx.voiceActionLink.create({
      data: {
        organizationId: ctx.user.organizationId,
        facilityId: facility.id,
        voiceCallId: created.id,
        actionType: "create_task",
        targetType: "task",
        targetId: task.id,
        idempotencyKey: `${created.id}:create_task`,
        status: "done",
      },
    });
    await writeAuditEvent(tx, {
      organizationId: ctx.user.organizationId,
      facilityId: facility.id,
      actorId: ctx.user.id,
      action: "voice.transcription-failed",
      entityType: "VoiceCall",
      entityId: created.id,
      after: { error: input.error, taskId: task.id },
    });
    return { callId: created.id, taskId: task.id };
  });
  return result;
}

/** Opt-out (service wrapper, §7.5): writes the number to the
 *  internal do-not-call list and audits it. The next dial to it is
 *  blocked by checkOutboundAllowed. */
export async function recordVoiceOptOut(
  db: Db,
  ctx: SessionContext,
  input: { facilityId?: string | null; e164Number: string; reason?: string },
): Promise<{ id: string; created: boolean }> {
  needVoice(ctx, "approve");
  const result = await recordOptOut(db, {
    organizationId: ctx.user.organizationId,
    facilityId: input.facilityId ?? null,
    e164Number: input.e164Number,
    reason: input.reason,
    createdById: ctx.user.id,
  });
  await writeAuditEvent(db, {
    organizationId: ctx.user.organizationId,
    facilityId: input.facilityId ?? null,
    actorId: ctx.user.id,
    action: "voice.opt-out-recorded",
    entityType: "VoiceCall",
    entityId: null, // opt-out is about a number, not a call row
    after: { e164Number: input.e164Number, created: result.created },
  });
  return result;
}

/** Ingest a RAW provider webhook with idempotency by provider event
 *  id (§3): the raw event is stored in voice_provider_events BEFORE
 *  processing; a re-delivered event id is acknowledged and ignored —
 *  it never creates a second call, task, or lead. Unverifiable
 *  events are rejected, never processed. `providerId` selects the
 *  adapter whose signature verification runs. */
export async function ingestRawProviderEvent(
  db: Db,
  input: { providerId: "simulated" | "twilio"; rawBody: Buffer; signature: string; headers: Headers; facilityId: string; organizationId: string },
): Promise<{ duplicate: boolean; eventId: string; eventType: string }> {
  const adapter = getVoiceAdapter(input.providerId);
  const events = await adapter.handleWebhook(input.rawBody, input.signature, input.headers);
  const event = events[0];
  if (!event) throw new Error("Provider webhook contained no events — ignored.");
  const existing = await db.voiceProviderEvent.findUnique({
    where: { providerId_providerEventId: { providerId: input.providerId, providerEventId: event.providerEventId } },
  });
  if (existing) {
    if (existing.processingStatus !== "duplicate") {
      await db.voiceProviderEvent.update({ where: { id: existing.id }, data: { processingStatus: "duplicate" } });
    }
    return { duplicate: true, eventId: existing.id, eventType: existing.eventType };
  }
  let created;
  try {
    created = await db.voiceProviderEvent.create({
      data: {
        organizationId: input.organizationId,
        facilityId: input.facilityId,
        providerId: input.providerId,
        providerEventId: event.providerEventId,
        voiceCallId: null,
        eventType: event.eventType,
        rawPayload: event.raw as Prisma.InputJsonValue,
        processedAt: new Date(),
        processingStatus: "processed",
      },
    });
  } catch (e) {
    // O2: the check-then-create above races a concurrent redelivery —
    // the unique constraint is the real guard. A P2002 means the
    // other delivery won the race: report duplicate, never 500.
    if (e instanceof PrismaRuntime.PrismaClientKnownRequestError && e.code === "P2002") {
      const raced = await db.voiceProviderEvent.findUnique({
        where: { providerId_providerEventId: { providerId: input.providerId, providerEventId: event.providerEventId } },
      });
      if (raced) return { duplicate: true, eventId: raced.id, eventType: raced.eventType };
    }
    throw e;
  }
  return { duplicate: false, eventId: created.id, eventType: event.eventType };
}
