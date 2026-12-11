// HealthOS demo tenant seeder — SYNTHETIC data only.
// Organisation: "Maple Grove Care Group" (fictional). Every person, room,
// and task below is invented for the demo. No real patient or resident
// data, ever.
//
// Idempotency rule (follows the OneDocket seed): the seed NEVER deletes
// the org, NEVER touches audit_events, and NEVER deletes tasks or users.
// The audit log is append-only (a DB trigger rejects UPDATE/DELETE), so
// each re-seed adds one more seed.load event — that is correct history,
// and the hash chain must still verify. Tasks and users are upserted by
// stable ids/emails; history events are created only when a task is
// first created. Everything else (roles, facilities, locations,
// departments, notifications) is wiped org-scoped and recreated.
// Prints a reconcile line at the end; if the numbers do not match, do
// NOT point the app at the database.
import { PrismaClient, type Prisma } from "@prisma/client";
import { hashPassword } from "../src/lib/auth";
import { writeAuditEvent, verifyAuditChain } from "../src/lib/audit";
import { ROLE_PERMISSION_MATRIX, type RoleName } from "../src/lib/permissions";
import { confirmDocument, processDocument, sha256Hex } from "../src/lib/services/documents";
import { payloadHashFor } from "../src/lib/services/integrations";
import { northviewPayloads } from "../src/lib/integrations/simulators/northview";
import { mgcrPayloads, MGCR_SHIFT_SUMMARY_TEXT } from "../src/lib/integrations/simulators/maple-grove";
import { VOICE_SCENARIOS } from "../src/lib/voice/scenarios";
import { extractDraftFromTurns } from "../src/lib/voice/draft-extraction";
import { templateSteps } from "../src/lib/services/workflows";
import type { SessionContext } from "../src/lib/auth";

const DEMO_PASSWORD = "healthos-demo-2026";
const DEMO_ORG = "Maple Grove Care Group";

const db = new PrismaClient();

const DEMO_USERS: { name: string; email: string; role: RoleName; facilities: string[] }[] = [
  { name: "Amara Osei", email: "admin@maple-grove.demo", role: "Organization Admin", facilities: ["Maple Grove LTC", "Riverside Clinic"] },
  { name: "Daniel Chen", email: "manager@maple-grove.demo", role: "Facility Manager", facilities: ["Maple Grove LTC"] },
  { name: "Dr. Priya Nair", email: "clinician@maple-grove.demo", role: "Clinician", facilities: ["Riverside Clinic"] },
  // Addition 1 (Dec 7 fix round): second Clinician, UNENROLLED by
  // design — the live upload flow needs a sign-inable account with
  // documents.create, and admin/manager/clinician/reception/carestaff
  // are all MFA-enrolled with secrets not retained. Clinician (not a
  // second Reception) because the seeded documents live at Riverside
  // Clinic and a second clinician is the natural uploader of clinical
  // documents; the clinic already has its receptionist (Liam
  // Tremblay). Holds documents.create only (no update) per the matrix.
  { name: "Dr. Arjun Mehta", email: "clinician2@maple-grove.demo", role: "Clinician", facilities: ["Riverside Clinic"] },
  { name: "Sofia Marino", email: "carestaff@maple-grove.demo", role: "Care Staff", facilities: ["Maple Grove LTC"] },
  { name: "Liam Tremblay", email: "reception@maple-grove.demo", role: "Reception", facilities: ["Riverside Clinic"] },
  { name: "Grace Adeyemi", email: "auditor@maple-grove.demo", role: "Auditor", facilities: ["Maple Grove LTC", "Riverside Clinic"] },
];

const TASK_SEEDS: {
  id: string; title: string; facility: string; assignee: string; priority: string; module: string;
  status: string; history: string[];
}[] = [
  { id: "10000000-0000-0000-0000-000000000001", title: "Review morning observation notes — Unit 2B", facility: "Maple Grove LTC", assignee: "carestaff@maple-grove.demo", priority: "high", module: "ltc", status: "open", history: ["created"] },
  { id: "10000000-0000-0000-0000-000000000002", title: "Call family about care-plan update", facility: "Maple Grove LTC", assignee: "manager@maple-grove.demo", priority: "medium", module: "ltc", status: "in-progress", history: ["created", "accepted"] },
  { id: "10000000-0000-0000-0000-000000000003", title: "File referral documents for Riverside intake", facility: "Riverside Clinic", assignee: "reception@maple-grove.demo", priority: "medium", module: "clinic", status: "open", history: ["created", "carried-forward"] },
  { id: "10000000-0000-0000-0000-000000000004", title: "Confirm Thursday clinic room bookings", facility: "Riverside Clinic", assignee: "clinician@maple-grove.demo", priority: "low", module: "clinic", status: "done", history: ["created", "accepted", "completed"] },
  { id: "10000000-0000-0000-0000-000000000005", title: "Check vaccine fridge temperature log", facility: "Riverside Clinic", assignee: "reception@maple-grove.demo", priority: "urgent", module: "clinic", status: "open", history: ["created", "escalated"] },
];

async function main(): Promise<void> {
  const passwordHash = hashPassword(DEMO_PASSWORD);
  let org = await db.organization.findFirst({ where: { name: DEMO_ORG } });
  if (!org) {
    org = await db.organization.create({
      data: { name: DEMO_ORG, kind: "mixed", province: "ON", timezone: "America/Toronto" },
    });
  }

  // Wipe the seedable surface (org-scoped; never the org, never audit,
  // never tasks/users — see the header note). Phase 3: the referral
  // surface is wiped too — ClinicReferral.facilityId is Restrict (a
  // facility with referrals cannot be deleted by accident), and the
  // seed recreates the facilities below, so seeded AND user-created
  // referrals must go before the facility wipe. A hosted re-seed is a
  // demo reset: any referral created through the app is removed by it,
  // exactly like the wiped notifications and communication events.
  await db.$transaction(async (tx) => {
    await tx.referralFollowUp.deleteMany({ where: { organizationId: org.id } });
    await tx.clinicAppointmentReference.deleteMany({ where: { organizationId: org.id } });
    await tx.clinicReferral.deleteMany({ where: { organizationId: org.id } });
    await tx.clinicPatientReference.deleteMany({ where: { organizationId: org.id } });
    // Phase 4: the LTC surface is wiped too — observations, versions,
    // handovers, items and acknowledgements are recreated below, and
    // residents are recreated with the facilities. Seeded LTC tasks
    // are never deleted (same rule as all tasks): they are upserted
    // by stable id and re-linked to the recreated observations.
    // SIGNED handovers are the exception: the immutability trigger
    // rejects any DELETE on them (spec §2.4 — a signed handover is
    // locked, corrections go in as new observations), and the seed
    // must not work around its own guard. A signed handover from a
    // previous seed therefore survives the wipe and is reconciled by
    // the stable-id upserts below instead of being recreated.
    await tx.ltcHandoverAcknowledgement.deleteMany({ where: { organizationId: org.id, handover: { status: { not: "signed" } } } });
    await tx.ltcHandoverItem.deleteMany({ where: { organizationId: org.id, handover: { status: { not: "signed" } } } });
    await tx.ltcShiftHandover.deleteMany({ where: { organizationId: org.id, status: { not: "signed" } } });
    await tx.ltcObservationVersion.deleteMany({ where: { organizationId: org.id } });
    await tx.ltcObservation.deleteMany({ where: { organizationId: org.id } });
    await tx.ltcResidentReference.deleteMany({ where: { organizationId: org.id } });
    // Phase 5: the integration + voice surface is wiped too (jobs,
    // ledger, outbound queue, calls and their children). Seeded voice
    // tasks are NEVER deleted (same rule as all tasks): they are
    // upserted by stable id and re-linked to the recreated calls.
    await tx.voiceActionLink.deleteMany({ where: { organizationId: org.id } });
    await tx.voiceRecording.deleteMany({ where: { organizationId: org.id } });
    await tx.voiceTranscript.deleteMany({ where: { organizationId: org.id } });
    await tx.voiceConsent.deleteMany({ where: { organizationId: org.id } });
    await tx.voiceExtractedData.deleteMany({ where: { organizationId: org.id } });
    await tx.voiceCallOutcome.deleteMany({ where: { organizationId: org.id } });
    await tx.voiceProviderEvent.deleteMany({ where: { organizationId: org.id } });
    await tx.voiceCall.deleteMany({ where: { organizationId: org.id } });
    await tx.voicePhoneNumber.deleteMany({ where: { organizationId: org.id } });
    await tx.voiceAgent.deleteMany({ where: { organizationId: org.id } });
    await tx.integrationOutboundUpdate.deleteMany({ where: { organizationId: org.id } });
    await tx.integrationSyncRecord.deleteMany({ where: { organizationId: org.id } });
    await tx.integrationSyncJob.deleteMany({ where: { organizationId: org.id } });
    await tx.integrationConnection.deleteMany({ where: { organizationId: org.id } });
    await tx.externalSystem.deleteMany({ where: { organizationId: org.id } });
    await tx.notification.deleteMany({ where: { organizationId: org.id } });
    await tx.communicationEvent.deleteMany({ where: { organizationId: org.id } });
    // Facilities are NOT wiped: a signed handover references its
    // facility with Restrict, and the immutability trigger forbids
    // deleting the signed handover — so wiping facilities would fail
    // on every re-seed after the first. Facilities are upserted by
    // (organizationId, name) below instead, so their ids are stable
    // across re-seeds; locations + departments (which used to
    // cascade from the facility wipe) are wiped explicitly here.
    await tx.location.deleteMany({ where: { organizationId: org.id } });
    await tx.department.deleteMany({ where: { organizationId: org.id } });
    await tx.role.deleteMany({ where: { organizationId: org.id } }); // cascades user_roles + permissions
    await tx.membership.deleteMany({ where: { organizationId: org.id } });
    const demoUserIds = (await tx.user.findMany({ where: { organizationId: org.id }, select: { id: true } })).map((u) => u.id);
    await tx.session.deleteMany({ where: { userId: { in: demoUserIds } } });
    await tx.mfaBackupCode.deleteMany({ where: { userId: { in: demoUserIds } } });
  });

  // Roles + permissions from the capability matrix (seeded, not hand-typed).
  const roleRows: Record<string, { id: string }> = {};
  for (const roleName of Object.keys(ROLE_PERMISSION_MATRIX) as RoleName[]) {
    const role = await db.role.create({
      data: {
        organizationId: org.id,
        name: roleName,
        builtIn: true,
        description: `Built-in HealthOS role: ${roleName}.`,
        permissions: {
          create: ROLE_PERMISSION_MATRIX[roleName].map((p) => ({
            resource: p.resource,
            action: p.action,
            level: p.level,
          })),
        },
      },
    });
    roleRows[roleName] = role;
  }

  // Facilities are upserted by name (stable ids across re-seeds —
  // a signed handover references its facility with Restrict, so the
  // facility cannot be wiped and recreated).
  const ltc = await db.facility.upsert({
    where: { organizationId_name: { organizationId: org.id, name: "Maple Grove LTC" } },
    update: { kind: "ltc", address: "12 Grove Lane, Toronto, ON", phone: "(416) 555-0100" },
    create: { organizationId: org.id, name: "Maple Grove LTC", kind: "ltc", address: "12 Grove Lane, Toronto, ON", phone: "(416) 555-0100" },
  });
  const clinic = await db.facility.upsert({
    where: { organizationId_name: { organizationId: org.id, name: "Riverside Clinic" } },
    update: { kind: "clinic", address: "48 River Road, Toronto, ON", phone: "(416) 555-0140" },
    create: { organizationId: org.id, name: "Riverside Clinic", kind: "clinic", address: "48 River Road, Toronto, ON", phone: "(416) 555-0140" },
  });
  const facilityByName: Record<string, { id: string }> = { "Maple Grove LTC": ltc, "Riverside Clinic": clinic };

  await Promise.all([
    db.location.create({ data: { organizationId: org.id, facilityId: ltc.id, name: "Unit 2B", kind: "unit" } }),
    db.location.create({ data: { organizationId: org.id, facilityId: ltc.id, name: "Room 214", kind: "room" } }),
    db.location.create({ data: { organizationId: org.id, facilityId: clinic.id, name: "Exam Room 3", kind: "clinic-room" } }),
    db.location.create({ data: { organizationId: org.id, facilityId: clinic.id, name: "Front Desk", kind: "room" } }),
    db.department.create({ data: { organizationId: org.id, facilityId: ltc.id, name: "Nursing" } }),
    db.department.create({ data: { organizationId: org.id, facilityId: ltc.id, name: "Personal Support" } }),
    db.department.create({ data: { organizationId: org.id, facilityId: clinic.id, name: "Front Desk" } }),
    db.department.create({ data: { organizationId: org.id, facilityId: clinic.id, name: "Nursing" } }),
  ]);

  // Users: upsert by email, never deleted (audit rows reference them).
  // No MFA enrolled by design — forced enrolment on first sign-in.
  const users: Record<string, { id: string }> = {};
  for (const u of DEMO_USERS) {
    const user = await db.user.upsert({
      where: { email: u.email },
      update: { name: u.name, passwordHash, status: "active", mfaEnabled: false, mfaSecret: null, organizationId: org.id },
      create: {
        organizationId: org.id,
        name: u.name,
        email: u.email,
        passwordHash,
        status: "active",
      },
    });
    users[u.email] = user;
    await db.userRole.deleteMany({ where: { userId: user.id } });
    await db.userRole.create({ data: { userId: user.id, roleId: roleRows[u.role].id } });
    await db.membership.upsert({
      where: { organizationId_userId: { organizationId: org.id, userId: user.id } },
      update: { status: "active" },
      create: { organizationId: org.id, userId: user.id, status: "active" },
    });
    await db.userFacilityAccess.deleteMany({ where: { userId: user.id } });
    for (const fname of u.facilities) {
      await db.userFacilityAccess.create({
        data: { organizationId: org.id, userId: user.id, facilityId: facilityByName[fname].id },
      });
    }
  }

  // Shared workflow templates (definitions only — the engine lands in Phase 2).
  await db.workflowTemplate.upsert({
    where: { organizationId_name: { organizationId: org.id, name: "Referral intake" } },
    update: { module: "clinic", description: "Referral received → classified → reviewed → task assigned → follow-up done.", definition: { steps: ["received", "classified", "reviewed", "task-assigned", "follow-up-done"] } },
    create: {
      organizationId: org.id, module: "clinic", name: "Referral intake",
      description: "Referral received → classified → reviewed → task assigned → follow-up done.",
      definition: { steps: ["received", "classified", "reviewed", "task-assigned", "follow-up-done"] },
    },
  });
  await db.workflowTemplate.upsert({
    where: { organizationId_name: { organizationId: org.id, name: "Observation follow-up" } },
    update: { module: "ltc", description: "Observation recorded → reviewed → task created → assigned → acknowledged → completed.", definition: { steps: ["recorded", "reviewed", "task-created", "assigned", "acknowledged", "completed"] } },
    create: {
      organizationId: org.id, module: "ltc", name: "Observation follow-up",
      description: "Observation recorded → reviewed → task created → assigned → acknowledged → completed.",
      definition: { steps: ["recorded", "reviewed", "task-created", "assigned", "acknowledged", "completed"] },
    },
  });

  // One task model: upsert by stable id; history events only on creation.
  for (const t of TASK_SEEDS) {
    const existing = await db.task.findUnique({ where: { id: t.id } });
    const data = {
      organizationId: org.id,
      facilityId: facilityByName[t.facility].id,
      title: t.title,
      status: t.status,
      priority: t.priority,
      module: t.module,
      assigneeId: users[t.assignee].id,
      createdById: users["admin@maple-grove.demo"].id,
      originShift: "Day 2026-12-06",
      completedAt: t.status === "done" ? new Date() : null,
      completedNote: t.status === "done" ? "Done — bookings confirmed." : null,
      escalated: t.history.includes("escalated"),
    };
    if (existing) {
      await db.task.update({ where: { id: t.id }, data });
    } else {
      await db.task.create({ data: { id: t.id, ...data } });
      for (const type of t.history) {
        await db.taskEvent.create({
          data: { taskId: t.id, organizationId: org.id, actorId: users["admin@maple-grove.demo"].id, type, detail: null },
        });
      }
    }
    // Fix round (Dec 7): the task detail page shows TWO histories —
    // task_events ("History") and audit_events ("Audit history").
    // The seed used to write only the first, so a seeded task showed
    // history entries but "No audit events yet." A task created
    // through the app writes both (services/tasks.ts), so the seed
    // mirrors its lifecycle here with matching audit events. This is
    // a BACKFILL, not first-creation-only: a database seeded before
    // this fix already has the tasks (so the else branch above never
    // runs) but no audit events for them. Each missing action is
    // written once; re-seeds find them and write nothing.
    for (const type of t.history) {
      const already = await db.auditEvent.findFirst({
        where: { organizationId: org.id, entityType: "Task", entityId: t.id, action: `task.${type}` },
        select: { id: true },
      });
      if (!already) {
        await writeAuditEvent(db, {
          organizationId: org.id,
          facilityId: facilityByName[t.facility].id,
          actorId: users["admin@maple-grove.demo"].id,
          action: `task.${type}`,
          entityType: "Task",
          entityId: t.id,
          after: type === "created" ? { title: t.title, priority: t.priority } : { title: t.title, status: t.status },
        });
      }
    }
  }

  // ---- Phase 2 seed: communication events (inbox), documents +
  // local AI processing, and the running referral workflow instance.
  // Synthetic text only; file bytes are NOT stored (storage is not
  // wired in the seed — see HOSTED-DB-WIRING.md), so storagePath stays
  // null and the detail page says so honestly.
  const DOC_SEEDS: { id: string; title: string; facility: string; text: string }[] = [
    {
      id: "20000000-0000-0000-0000-000000000001",
      title: "Referral letter — cardiology",
      facility: "Riverside Clinic",
      text: "Referral letter — Cardiology\nPatient: Margaret Ellis\nReferred to: Dr. R. Patel — Cardiology\nReason: chest pain on exertion, please see within 2 weeks. ECG attached.\nReferring physician: Dr. A. Chen\nDate: Dec 5, 2026\nReference: REF-1042",
    },
    {
      id: "20000000-0000-0000-0000-000000000002",
      title: "Lab summary — CBC",
      facility: "Riverside Clinic",
      text: "Maple Grove Laboratory — Results\nPatient: Harold Bennett\nTest: Complete blood count (CBC)\nHemoglobin 118 g/L. Fasting sample. No critical values.\nDate collected: Dec 5, 2026\nOrdering physician: Dr. S. Wong",
    },
    {
      id: "20000000-0000-0000-0000-000000000003",
      title: "Note — follow-up call",
      facility: "Maple Grove LTC",
      text: "Note — someone called about a resident. Follow up sometime. No details were written down.",
    },
    // Phase 3: one letter per seeded referral (REF-1043..1047).
    // The dermatology letter is deliberately thin (one keyword) so
    // classification lands below 0.70 and the human-review gate
    // blocks referral creation; the other four classify cleanly.
    {
      id: "20000000-0000-0000-0000-000000000004",
      title: "Referral letter — dermatology (thin)",
      facility: "Riverside Clinic",
      text: "Dermatology\nPatient: Priya Raman\nDate: Dec 6, 2026\nPlease book an appointment.",
    },
    {
      id: "20000000-0000-0000-0000-000000000005",
      title: "Referral letter — orthopaedics",
      facility: "Riverside Clinic",
      text: "Referral letter — Orthopaedics\nPatient: Samuel Okafor\nReferred to: Dr. L. Nguyen — Orthopaedics\nReason: knee pain, please see within 2 weeks.\nReferring physician: Dr. A. Chen\nDate: Dec 6, 2026\nReference: REF-1044",
    },
    {
      id: "20000000-0000-0000-0000-000000000006",
      title: "Referral letter — neurology (urgent)",
      facility: "Riverside Clinic",
      text: "Urgent referral letter — Neurology\nPatient: Harold Bennett\nReferred to: Dr. S. Wong — Neurology\nReason: urgent referral, new weakness, please see urgently.\nReferring physician: Dr. A. Chen\nDate: Nov 27, 2026\nReference: REF-1045",
    },
    {
      id: "20000000-0000-0000-0000-000000000007",
      title: "Referral letter — gastroenterology",
      facility: "Riverside Clinic",
      text: "Referral letter — Gastroenterology\nPatient: Edith Marsh\nReferred to: Dr. K. Singh — Gastroenterology\nReason: persistent stomach pain, please see within 2 weeks.\nReferring physician: Dr. A. Chen\nDate: Nov 24, 2026\nReference: REF-1046",
    },
    {
      id: "20000000-0000-0000-0000-000000000008",
      title: "Referral letter — ophthalmology",
      facility: "Riverside Clinic",
      text: "Referral letter — Ophthalmology\nPatient: George Aldis\nReferred to: Dr. M. Ferreira — Ophthalmology\nReason: blurred vision, please see within 2 weeks.\nReferring physician: Dr. A. Chen\nDate: Dec 5, 2026\nReference: REF-1047",
    },
  ];
  const adminUser = users["admin@maple-grove.demo"];
  const adminCtx: SessionContext = {
    user: { id: adminUser.id, organizationId: org.id, email: "admin@maple-grove.demo", name: "Amara Osei", passwordHash, status: "active", registrationRequest: null, mfaSecret: null, mfaEnabled: false, createdAt: new Date(), updatedAt: new Date(), roles: ["Organization Admin"] },
    mfaPending: false,
  };
  for (const d of DOC_SEEDS) {
    const bytes = Buffer.from(d.text, "utf8");
    // D-2 (Dec 7 fix round): processing is deterministic — the same
    // text through the same local engine always yields the same jobs,
    // results, status and notifications. Re-running it on every
    // re-seed therefore wrote 8 more document.process audit events
    // (+ a needs-review notification and 2 duplicate "Referral
    // intake" instances for the finished referrals, whose start /
    // advance events survive even though the duplicates are dropped
    // below) per run — +19 audit events/run in all. A document that
    // already has AI jobs is already processed: leave it, its
    // versions and its jobs alone. Only a document with no jobs
    // (fresh DB, or jobs deleted) goes through the full path. The
    // referral section below still verifies + confirms any document
    // that is not already verified. (If the local engine ever
    // changes, seeded documents keep their old processing until the
    // DB is re-created fresh — that is the intended trade-off; the
    // seed's job is to reconcile, not to re-derive.)
    const alreadyProcessed = await db.aiProcessingJob.count({ where: { organizationId: org.id, documentId: d.id } });
    if (alreadyProcessed > 0) continue;
    // Re-run safe: drop this document's old versions + AI jobs, then
    // recreate them and re-process (the referral workflow instance is
    // kept — auto-start is idempotent per document).
    await db.aiProcessingJob.deleteMany({ where: { organizationId: org.id, documentId: d.id } });
    await db.documentVersion.deleteMany({ where: { documentId: d.id } });
    await db.document.upsert({
      where: { id: d.id },
      update: {
        organizationId: org.id,
        facilityId: facilityByName[d.facility].id,
        title: d.title,
        status: "received",
        classification: null,
        source: "upload",
        retentionUntil: new Date(Date.now() + 2555 * 24 * 60 * 60 * 1000),
        createdById: adminUser.id,
        provenance: { fileName: `${d.title}.txt`, uploadedAt: new Date().toISOString() },
      },
      create: {
        id: d.id,
        organizationId: org.id,
        facilityId: facilityByName[d.facility].id,
        title: d.title,
        status: "received",
        source: "upload",
        retentionUntil: new Date(Date.now() + 2555 * 24 * 60 * 60 * 1000),
        createdById: adminUser.id,
        provenance: { fileName: `${d.title}.txt`, uploadedAt: new Date().toISOString() },
      },
    });
    await db.documentVersion.create({
      data: {
        documentId: d.id,
        versionNo: 1,
        sha256: sha256Hex(bytes),
        byteSize: bytes.length,
        mimeType: "text/plain",
        storagePath: null,
        createdById: adminUser.id,
      },
    });
    // Local processing (classification + extraction). The referral
    // letter auto-starts a "Referral intake" instance and advances it
    // to "classified"; the vague note lands in needs-review.
    await db.$transaction(async (tx) => {
      await processDocument(tx, adminCtx, d.id, d.text, null);
    });
  }

  // ---- Phase 3 seed: the six clinic referrals (REF-1042..1047).
  // Synthetic only; Riverside Clinic only. The referral letters
  // above were processed by the local engine in the DOC_SEEDS loop;
  // here the verified ones are confirmed through the real service
  // (every extracted field verified first, as the human-review gate
  // requires), then the referral records are written directly with
  // matching audit events — the same direct-write + backfill pattern
  // as TASK_SEEDS (the service path itself is covered by vitest).
  // Dates: the letters carry their own dates (Dec 5 / Dec 6 / Nov 27
  // / Nov 24, 2026); completed/cancelled stamps are relative to the
  // seed run, so REF-1045 reads "Overdue by 8 days" on Dec 7.
  const now = new Date();
  const daysAgo = (n: number) => new Date(now.getTime() - n * 24 * 60 * 60 * 1000);
  const D = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

  async function verifyDocumentFields(docId: string): Promise<void> {
    const extraction = await db.aiProcessingJob.findFirst({
      where: { documentId: docId, kind: "extraction" },
      include: { results: true },
      orderBy: { createdAt: "desc" },
    });
    const result = extraction?.results[0];
    if (!result) return;
    const output = (result.output ?? {}) as { fields?: import("../src/lib/ai/local-engine").ExtractedField[] };
    const fields = (output.fields ?? []).map((f) => ({ ...f, verified: true }));
    await db.aiProcessingResult.update({
      where: { id: result.id },
      data: {
        status: "verified",
        reviewedById: adminUser.id,
        reviewedAt: new Date(),
        output: { ...output, fields } as unknown as Prisma.InputJsonValue,
      },
    });
    await db.aiProcessingJob.updateMany({ where: { documentId: docId, status: "needs-review" }, data: { status: "succeeded" } });
  }

  const REFERRAL_DOCS = [
    "20000000-0000-0000-0000-000000000001", // REF-1042 cardiology
    "20000000-0000-0000-0000-000000000005", // REF-1044 orthopaedics
    "20000000-0000-0000-0000-000000000006", // REF-1045 neurology
    "20000000-0000-0000-0000-000000000007", // REF-1046 gastroenterology
    "20000000-0000-0000-0000-000000000008", // REF-1047 ophthalmology
  ];
  for (const docId of REFERRAL_DOCS) {
    await verifyDocumentFields(docId);
    // D-2 (Dec 7 fix round): with re-processing skipped for already
    // processed documents, a re-seeded referral letter is already
    // "verified" — confirmDocument throws on an already-confirmed
    // document, so only confirm one that is not there yet.
    const doc = await db.document.findUnique({ where: { id: docId }, select: { status: true } });
    if (doc && doc.status !== "verified" && doc.status !== "filed") {
      await confirmDocument(db, adminCtx, docId);
    }
  }

  // Audit backfill (once-only) for seeded referral lifecycle events.
  // (orgId captured here: the `org` narrowing does not survive into
  // the helper closures below.)
  const orgId = org.id;
  async function ensureReferralAudit(
    action: string,
    referralId: string,
    facilityId: string,
    after: Record<string, unknown>,
    matchAfter?: (a: unknown) => boolean,
  ): Promise<void> {
    const existing = await db.auditEvent.findMany({
      where: { organizationId: orgId, entityType: "ClinicReferral", entityId: referralId, action },
      select: { after: true },
    });
    if (matchAfter ? existing.some((e) => matchAfter(e.after)) : existing.length > 0) return;
    await writeAuditEvent(db, {
      organizationId: orgId,
      facilityId,
      actorId: adminUser.id,
      action,
      entityType: "ClinicReferral",
      entityId: referralId,
      after: after as unknown as Prisma.InputJsonValue,
    });
  }
  async function ensureWorkflowAudit(
    action: string,
    instanceId: string,
    facilityId: string | null,
    after: Record<string, unknown>,
    matchAfter?: (a: unknown) => boolean,
  ): Promise<void> {
    const existing = await db.auditEvent.findMany({
      where: { organizationId: orgId, entityType: "WorkflowInstance", entityId: instanceId, action },
      select: { after: true },
    });
    if (matchAfter ? existing.some((e) => matchAfter(e.after)) : existing.length > 0) return;
    await writeAuditEvent(db, {
      organizationId: orgId,
      facilityId,
      actorId: adminUser.id,
      action,
      entityType: "WorkflowInstance",
      entityId: instanceId,
      after: after as unknown as Prisma.InputJsonValue,
    });
  }

  const clinicFacility = facilityByName["Riverside Clinic"];
  const receptionId = users["reception@maple-grove.demo"].id;
  const clinicianId = users["clinician@maple-grove.demo"].id;
  const adminId = adminUser.id;

  const REFERRAL_SEEDS: {
    ref: string; patientId: string; referralId: string; patient: string; age: number | null; externalId: string;
    docId: string; referredTo: string; referring: string; reason: string; urgency: string;
    referralDate: Date; status: string; completedAt?: Date; cancelledAt?: Date; cancelReason?: string;
    instanceStep: string; instanceStatus: string;
    tasks: { id: string; title: string; assignee: string; status: string; dueAt: Date; history: string[] }[];
    followUps: { id: string; type: string; note: string; at: Date; appointment?: { id: string; specialist: string; at: Date; location: string } }[];
  }[] = [
    {
      ref: "REF-1042", externalId: "NV-P-101", patientId: "40000000-0000-0000-0000-000000000001", referralId: "40000000-0000-0000-0000-000000000011",
      patient: "Margaret Ellis", age: 78, docId: "20000000-0000-0000-0000-000000000001",
      referredTo: "Dr. R. Patel — Cardiology", referring: "Dr. A. Chen", reason: "Chest pain on exertion", urgency: "routine",
      referralDate: D("2026-12-05"), status: "open", instanceStep: "follow-up-done", instanceStatus: "running", // D1 (Phase 3 QA): the two seeded follow-ups never fire the follow-up auto-advance, so the instance is seeded at the last step — otherwise the demo close journey stalls one step short of close.
      tasks: [
        { id: "10000000-0000-0000-0000-000000000006", title: "Call cardiology office — REF-1042", assignee: receptionId, status: "done", dueAt: D("2026-12-09"), history: ["created", "accepted", "completed"] },
        { id: "10000000-0000-0000-0000-000000000007", title: "Send ECG and recent notes — REF-1042", assignee: clinicianId, status: "done", dueAt: D("2026-12-09"), history: ["created", "accepted", "completed"] },
        { id: "10000000-0000-0000-0000-000000000008", title: "Confirm referral received — REF-1042", assignee: receptionId, status: "done", dueAt: D("2026-12-09"), history: ["created", "accepted", "completed"] },
        { id: "10000000-0000-0000-0000-000000000009", title: "Call the patient with the appointment time — REF-1042", assignee: receptionId, status: "open", dueAt: D("2026-12-09"), history: ["created"] },
        { id: "10000000-0000-0000-0000-000000000010", title: "File the specialist reply — REF-1042", assignee: clinicianId, status: "open", dueAt: D("2026-12-09"), history: ["created"] },
      ],
      followUps: [
        { id: "50000000-0000-0000-0000-000000000001", type: "Called the specialist's office", note: "Called the cardiology office — the referral was received and is booked for review.", at: daysAgo(1) },
        { id: "50000000-0000-0000-0000-000000000002", type: "Appointment booked", note: "Appointment booked with Dr. R. Patel — Cardiology for Dec 16, 10:30 a.m.", at: daysAgo(1), appointment: { id: "60000000-0000-0000-0000-000000000001", specialist: "Dr. R. Patel — Cardiology", at: new Date("2026-12-16T10:30:00-05:00"), location: "Riverside Clinic — Cardiology" } },
      ],
    },
    {
      ref: "REF-1044", externalId: "NV-P-102", patientId: "40000000-0000-0000-0000-000000000002", referralId: "40000000-0000-0000-0000-000000000012",
      patient: "Samuel Okafor", age: null, docId: "20000000-0000-0000-0000-000000000005",
      referredTo: "Dr. L. Nguyen — Orthopaedics", referring: "Dr. A. Chen", reason: "Knee pain", urgency: "routine",
      referralDate: D("2026-12-06"), status: "open", instanceStep: "task-assigned", instanceStatus: "running",
      tasks: [
        { id: "10000000-0000-0000-0000-000000000011", title: "Call orthopaedics office — REF-1044", assignee: receptionId, status: "open", dueAt: D("2026-12-20"), history: ["created"] },
        { id: "10000000-0000-0000-0000-000000000012", title: "Send imaging referral notes — REF-1044", assignee: clinicianId, status: "open", dueAt: D("2026-12-20"), history: ["created"] },
      ],
      followUps: [],
    },
    {
      ref: "REF-1045", externalId: "NV-P-103", patientId: "40000000-0000-0000-0000-000000000003", referralId: "40000000-0000-0000-0000-000000000013",
      patient: "Harold Bennett", age: null, docId: "20000000-0000-0000-0000-000000000006",
      referredTo: "Dr. S. Wong — Neurology", referring: "Dr. A. Chen", reason: "New weakness", urgency: "urgent",
      referralDate: D("2026-11-27"), status: "open", instanceStep: "task-assigned", instanceStatus: "running",
      tasks: [
        { id: "10000000-0000-0000-0000-000000000013", title: "Call neurology office urgently — REF-1045", assignee: receptionId, status: "open", dueAt: D("2026-11-29"), history: ["created"] },
      ],
      followUps: [],
    },
    {
      ref: "REF-1046", externalId: "NV-P-104", patientId: "40000000-0000-0000-0000-000000000004", referralId: "40000000-0000-0000-0000-000000000014",
      patient: "Edith Marsh", age: null, docId: "20000000-0000-0000-0000-000000000007",
      referredTo: "Dr. K. Singh — Gastroenterology", referring: "Dr. A. Chen", reason: "Persistent stomach pain", urgency: "routine",
      referralDate: D("2026-11-24"), status: "completed", completedAt: daysAgo(1), instanceStep: "follow-up-done", instanceStatus: "completed",
      tasks: [
        { id: "10000000-0000-0000-0000-000000000014", title: "Call gastroenterology office — REF-1046", assignee: receptionId, status: "done", dueAt: D("2026-12-08"), history: ["created", "accepted", "completed"] },
        { id: "10000000-0000-0000-0000-000000000015", title: "Send stomach-pain notes — REF-1046", assignee: clinicianId, status: "done", dueAt: D("2026-12-08"), history: ["created", "accepted", "completed"] },
        { id: "10000000-0000-0000-0000-000000000016", title: "File the specialist reply — REF-1046", assignee: receptionId, status: "done", dueAt: D("2026-12-08"), history: ["created", "accepted", "completed"] },
      ],
      followUps: [
        { id: "50000000-0000-0000-0000-000000000003", type: "Called the specialist's office", note: "Called the gastroenterology office — referral received.", at: daysAgo(2) },
        { id: "50000000-0000-0000-0000-000000000004", type: "Sent records", note: "Sent the stomach-pain notes and recent labs.", at: daysAgo(2) },
        { id: "50000000-0000-0000-0000-000000000005", type: "Received a reply", note: "Specialist replied — appointment offered, family notified.", at: daysAgo(1) },
      ],
    },
    {
      ref: "REF-1047", externalId: "NV-P-105", patientId: "40000000-0000-0000-0000-000000000005", referralId: "40000000-0000-0000-0000-000000000015",
      patient: "George Aldis", age: null, docId: "20000000-0000-0000-0000-000000000008",
      referredTo: "Dr. M. Ferreira — Ophthalmology", referring: "Dr. A. Chen", reason: "Blurred vision", urgency: "routine",
      referralDate: D("2026-12-05"), status: "cancelled", cancelledAt: daysAgo(1), cancelReason: "Referral withdrawn by the sender",
      instanceStep: "reviewed", instanceStatus: "cancelled",
      tasks: [],
      followUps: [],
    },
  ];

  for (const r of REFERRAL_SEEDS) {
    const targetDate = new Date(r.referralDate.getTime() + (r.urgency === "urgent" ? 2 : 14) * 24 * 60 * 60 * 1000);
    await db.clinicPatientReference.upsert({
      where: { id: r.patientId },
      update: {
        organizationId: org.id, facilityId: clinicFacility.id, displayName: r.patient, ageYears: r.age,
        externalId: r.externalId,
        provenance: { sourceSystem: "Northview EMR (simulated)", externalId: r.externalId, source: "referral-letter", documentId: r.docId } as Prisma.InputJsonValue,
      },
      create: {
        id: r.patientId, organizationId: org.id, facilityId: clinicFacility.id, displayName: r.patient, ageYears: r.age,
        externalId: r.externalId,
        provenance: { sourceSystem: "Northview EMR (simulated)", externalId: r.externalId, source: "referral-letter", documentId: r.docId } as Prisma.InputJsonValue,
      },
    });
    // The workflow instance for this letter: auto-started by the
    // DOC_SEEDS processing. On a re-seed, a completed/cancelled
    // instance no longer counts as "running", so processing starts a
    // duplicate — drop the duplicate and keep the finished one.
    const allInstances = await db.workflowInstance.findMany({
      where: { organizationId: org.id },
      include: { template: true },
      orderBy: { createdAt: "asc" },
    });
    const forDoc = allInstances.filter(
      (i) => i.template.name === "Referral intake" && (i.context as { documentId?: string } | null)?.documentId === r.docId,
    );
    const finished = forDoc.find((i) => i.status === "completed" || i.status === "cancelled");
    if (finished) {
      for (const dup of forDoc.filter((i) => i.id !== finished.id && i.status === "running")) {
        await db.workflowInstance.delete({ where: { id: dup.id } });
      }
    }
    const instance = finished ?? forDoc.find((i) => i.status === "running") ?? null;
    const referralData = {
      organizationId: org.id,
      facilityId: clinicFacility.id,
      referenceNo: r.ref,
      patientReferenceId: r.patientId,
      documentId: r.docId,
      workflowInstanceId: instance?.id ?? null,
      referredTo: r.referredTo,
      referringPhysician: r.referring,
      reason: r.reason,
      urgency: r.urgency,
      referralDate: r.referralDate,
      targetDate,
      status: r.status,
      stageEnteredAt: r.status === "completed" && r.completedAt ? r.completedAt : r.status === "cancelled" && r.cancelledAt ? r.cancelledAt : now,
      completedAt: r.completedAt ?? null,
      completedById: r.status === "completed" ? adminId : null,
      cancelledAt: r.cancelledAt ?? null,
      cancelReason: r.cancelReason ?? null,
      createdById: adminId,
    };
    await db.clinicReferral.upsert({
      where: { id: r.referralId },
      update: referralData,
      create: { id: r.referralId, ...referralData },
    });
    await ensureReferralAudit("referral.create", r.referralId, clinicFacility.id, {
      referenceNo: r.ref, referredTo: r.referredTo, urgency: r.urgency, targetDate: targetDate.toISOString(), documentId: r.docId,
    });
    if (r.status === "completed") {
      await ensureReferralAudit("referral.complete", r.referralId, clinicFacility.id, { status: "completed", completedAt: r.completedAt!.toISOString() });
    }
    if (r.status === "cancelled") {
      await ensureReferralAudit("referral.cancel", r.referralId, clinicFacility.id, { status: "cancelled", reason: r.cancelReason });
    }
    // Linked tasks (same upsert + history + audit-backfill pattern as TASK_SEEDS).
    for (const t of r.tasks) {
      const existing = await db.task.findUnique({ where: { id: t.id } });
      const data = {
        organizationId: org.id,
        facilityId: clinicFacility.id,
        title: t.title,
        status: t.status,
        priority: "medium",
        module: "clinic",
        dueAt: t.dueAt,
        assigneeId: t.assignee,
        createdById: adminId,
        originShift: "Day 2026-12-06",
        completedAt: t.status === "done" ? daysAgo(1) : null,
        completedNote: t.status === "done" ? "Done." : null,
        relatedEntityType: "referral",
        relatedEntityId: r.referralId,
      };
      if (existing) {
        await db.task.update({ where: { id: t.id }, data });
      } else {
        await db.task.create({ data: { id: t.id, ...data } });
        for (const type of t.history) {
          await db.taskEvent.create({
            data: { taskId: t.id, organizationId: org.id, actorId: adminId, type, detail: null },
          });
        }
      }
      for (const type of t.history) {
        const already = await db.auditEvent.findFirst({
          where: { organizationId: org.id, entityType: "Task", entityId: t.id, action: `task.${type}` },
          select: { id: true },
        });
        if (!already) {
          await writeAuditEvent(db, {
            organizationId: org.id,
            facilityId: clinicFacility.id,
            actorId: adminId,
            action: `task.${type}`,
            entityType: "Task",
            entityId: t.id,
            after: type === "created" ? { title: t.title, priority: "medium" } : { title: t.title, status: t.status },
          });
        }
      }
    }
    // Follow-ups (+ appointment reference when booked).
    for (const f of r.followUps) {
      await db.referralFollowUp.upsert({
        where: { id: f.id },
        update: { organizationId: org.id, referralId: r.referralId, type: f.type, note: f.note, recordedById: receptionId, at: f.at },
        create: { id: f.id, organizationId: org.id, referralId: r.referralId, type: f.type, note: f.note, recordedById: receptionId, at: f.at },
      });
      await ensureReferralAudit("referral.followup", r.referralId, clinicFacility.id, { followUpId: f.id, type: f.type },
        (a) => (a as { followUpId?: string } | null)?.followUpId === f.id);
      if (f.appointment) {
        await db.clinicAppointmentReference.upsert({
          where: { id: f.appointment.id },
          update: { organizationId: org.id, referralId: r.referralId, specialistName: f.appointment.specialist, scheduledAt: f.appointment.at, location: f.appointment.location, status: "booked", createdById: receptionId },
          create: { id: f.appointment.id, organizationId: org.id, referralId: r.referralId, specialistName: f.appointment.specialist, scheduledAt: f.appointment.at, location: f.appointment.location, status: "booked", createdById: receptionId },
        });
      }
    }
    // Workflow instance state for the demo (steps traversed + final
    // state), with matching audit events, once only.
    if (instance) {
      const steps = templateSteps(instance.template.definition);
      const targetIdx = steps.findIndex((s) => s.id === r.instanceStep);
      const traversed = targetIdx >= 0 ? steps.slice(0, targetIdx + 1).map((s) => s.id) : [];
      await db.workflowInstance.update({
        where: { id: instance.id },
        data: {
          currentStep: r.instanceStep,
          status: r.instanceStatus,
          finishedAt: r.instanceStatus === "running" ? null : (r.completedAt ?? r.cancelledAt ?? null),
          context: {
            ...((instance.context ?? {}) as object),
            referralId: r.referralId,
            ...(r.status === "completed" ? { referralClosed: true } : {}),
            ...(r.status === "cancelled" ? { cancelReason: r.cancelReason } : {}),
          } as Prisma.InputJsonValue,
        },
      });
      for (const step of traversed.slice(1)) {
        await ensureWorkflowAudit("workflow.advance", instance.id, clinicFacility.id, { step }, (a) => (a as { step?: string } | null)?.step === step);
      }
      if (r.instanceStatus === "completed") {
        await ensureWorkflowAudit("workflow.complete", instance.id, clinicFacility.id, { status: "completed", via: "referral.complete" });
      }
      if (r.instanceStatus === "cancelled") {
        await ensureWorkflowAudit("workflow.cancel", instance.id, clinicFacility.id, { status: "cancelled", reason: r.cancelReason });
      }
    }
  }

  // ---- Phase 4 seed: LTC observations + handovers (design pack).
  // Synthetic only; Maple Grove LTC only. Sofia Marino records,
  // Daniel Chen reviews. The flag taxonomy is the spec §3 PROPOSAL
  // (synthetic, admin-only flags — medication/infection/diagnosis
  // flags deliberately excluded); it is NOT clinically reviewed.
  // Dates are fixed (Dec 6–7, 2026) so the demo reads the same on
  // any re-seed day; "now" in the app is Dec 7, so obs 5 (flagged
  // Dec 7, 9:40 a.m.) is still inside its 1-day review target.
  const ltcFacility = facilityByName["Maple Grove LTC"];
  const carestaffId = users["carestaff@maple-grove.demo"].id;
  const managerId = users["manager@maple-grove.demo"].id;
  const room214 = await db.location.findFirst({
    where: { organizationId: org.id, facilityId: ltcFacility.id, name: "Room 214" },
  });

  const RESIDENT_SEEDS = [
    { id: "70000000-0000-0000-0000-000000000001", displayName: "Harold Bennett", roomLabel: "Room 214", ageYears: 84, locationId: room214?.id ?? null, externalId: "MG-R-301" },
    { id: "70000000-0000-0000-0000-000000000002", displayName: "Margaret Ellis", roomLabel: "Room 108", ageYears: 78, locationId: null, externalId: "MG-R-302" },
    { id: "70000000-0000-0000-0000-000000000003", displayName: "Susan Okafor", roomLabel: "Room 312", ageYears: 81, locationId: null, externalId: "MG-R-303" },
    { id: "70000000-0000-0000-0000-000000000004", displayName: "James Whitfield", roomLabel: "Room 205", ageYears: 76, locationId: null, externalId: "MG-R-304" },
  ];
  for (const r of RESIDENT_SEEDS) {
    await db.ltcResidentReference.upsert({
      where: { id: r.id },
      update: {
        organizationId: org.id, facilityId: ltcFacility.id, displayName: r.displayName, roomLabel: r.roomLabel,
        ageYears: r.ageYears, locationId: r.locationId, externalId: r.externalId,
        provenance: { sourceSystem: "Maple Grove Care Records (simulated)", externalId: r.externalId, source: "seed", note: "Synthetic demo resident — design pack screen 04." } as Prisma.InputJsonValue,
      },
      create: {
        id: r.id, organizationId: org.id, facilityId: ltcFacility.id, displayName: r.displayName, roomLabel: r.roomLabel,
        ageYears: r.ageYears, locationId: r.locationId, externalId: r.externalId,
        provenance: { sourceSystem: "Maple Grove Care Records (simulated)", externalId: r.externalId, source: "seed", note: "Synthetic demo resident — design pack screen 04." } as Prisma.InputJsonValue,
      },
    });
  }
  const residentId = (i: number) => RESIDENT_SEEDS[i].id;

  async function ensureLtcAudit(
    action: string,
    entityType: string,
    entityId: string,
    actorId: string,
    after: Record<string, unknown>,
    matchAfter?: (a: unknown) => boolean,
  ): Promise<void> {
    const existing = await db.auditEvent.findMany({
      where: { organizationId: orgId, entityType, entityId, action },
      select: { after: true },
    });
    if (matchAfter ? existing.some((e) => matchAfter(e.after)) : existing.length > 0) return;
    await writeAuditEvent(db, {
      organizationId: orgId,
      facilityId: ltcFacility.id,
      actorId,
      action,
      entityType,
      entityId,
      after: after as unknown as Prisma.InputJsonValue,
    });
  }

  const obsTemplate = await db.workflowTemplate.findFirst({
    where: { organizationId: org.id, name: "Observation follow-up" },
  });
  if (!obsTemplate) throw new Error("Seed: 'Observation follow-up' template missing — Phase 2 seed did not run.");

  // Obs 1: fall (escalated, reviewed, 2 tasks 1 done 1 open).
  // Obs 2: eating much less (watch, reviewed, 1 open task).
  // Obs 3: skin change (watch, reviewed, 1 open task).
  // Obs 4: sleep, no flags (routine — complete at the recorder's
  // confirm step, never in a review queue; closed).
  // Obs 5: mobility change (watch, flagged, unreviewed — the one
  // awaiting review in the demo).
  // Obs 6: mood change (watch, reviewed no-action, closed).
  const OBSERVATION_SEEDS: {
    id: string; instanceId: string; resident: number; topics: string[]; flags: string[];
    attentionLevel: string; escalated: boolean; note: string; recordedAt: Date; shiftLabel: string;
    status: string; reviewedById: string | null; reviewedAt: Date | null; reviewNote: string | null;
    reviewDecision: string | null; closedAt: Date | null; closedById: string | null;
    instanceStep: string; instanceStatus: string;
  }[] = [
    {
      id: "80000000-0000-0000-0000-000000000001", instanceId: "81000000-0000-0000-0000-000000000001", resident: 0,
      topics: ["Mobility", "Fall"], flags: ["Fall"], attentionLevel: "escalated", escalated: true,
      note: "Found Harold on the floor beside his bed after breakfast. No visible injury, alert and talking. Helped him back to bed.",
      recordedAt: new Date("2026-12-06T09:20:00-05:00"), shiftLabel: "Day 2026-12-06",
      status: "reviewed", reviewedById: managerId, reviewedAt: new Date("2026-12-06T10:05:00-05:00"),
      reviewNote: "Reviewed — fall flagged, follow-up tasks assigned.", reviewDecision: "task",
      closedAt: null, closedById: null, instanceStep: "acknowledged", instanceStatus: "running",
    },
    {
      id: "80000000-0000-0000-0000-000000000002", instanceId: "81000000-0000-0000-0000-000000000002", resident: 1,
      topics: ["Eating"], flags: ["Eating much less"], attentionLevel: "watch", escalated: false,
      note: "Ate less than half of lunch again today — third day running.",
      recordedAt: new Date("2026-12-06T12:40:00-05:00"), shiftLabel: "Day 2026-12-06",
      status: "reviewed", reviewedById: managerId, reviewedAt: new Date("2026-12-06T14:10:00-05:00"),
      reviewNote: "Reviewed — offer a light evening snack and keep watching.", reviewDecision: "task",
      closedAt: null, closedById: null, instanceStep: "assigned", instanceStatus: "running",
    },
    {
      id: "80000000-0000-0000-0000-000000000003", instanceId: "81000000-0000-0000-0000-000000000003", resident: 2,
      topics: ["Skin"], flags: ["Skin change"], attentionLevel: "watch", escalated: false,
      note: "Redness on her left heel, about the size of a coin. Skin intact.",
      recordedAt: new Date("2026-12-06T15:15:00-05:00"), shiftLabel: "Day 2026-12-06",
      status: "reviewed", reviewedById: managerId, reviewedAt: new Date("2026-12-06T16:20:00-05:00"),
      reviewNote: "Reviewed — check the skin at the evening round.", reviewDecision: "task",
      closedAt: null, closedById: null, instanceStep: "acknowledged", instanceStatus: "running",
    },
    {
      id: "80000000-0000-0000-0000-000000000004", instanceId: "81000000-0000-0000-0000-000000000004", resident: 3,
      topics: ["Sleep"], flags: [], attentionLevel: "none", escalated: false,
      note: "Slept through the night with one brief wake-up at 2 a.m. Settled quickly.",
      recordedAt: new Date("2026-12-06T22:30:00-05:00"), shiftLabel: "Night 2026-12-06",
      status: "closed", reviewedById: carestaffId, reviewedAt: new Date("2026-12-06T22:30:00-05:00"),
      reviewNote: null, reviewDecision: null,
      closedAt: new Date("2026-12-07T08:05:00-05:00"), closedById: managerId,
      instanceStep: "acknowledged", instanceStatus: "completed",
    },
    {
      id: "80000000-0000-0000-0000-000000000005", instanceId: "81000000-0000-0000-0000-000000000005", resident: 0,
      topics: ["Mobility"], flags: ["Mobility change"], attentionLevel: "watch", escalated: false,
      note: "Needed more help than usual getting from bed to chair this morning.",
      recordedAt: new Date("2026-12-07T09:40:00-05:00"), shiftLabel: "Day 2026-12-07",
      status: "recorded", reviewedById: null, reviewedAt: null,
      reviewNote: null, reviewDecision: null,
      closedAt: null, closedById: null, instanceStep: "recorded", instanceStatus: "running",
    },
    {
      id: "80000000-0000-0000-0000-000000000006", instanceId: "81000000-0000-0000-0000-000000000006", resident: 1,
      topics: ["Mood"], flags: ["Mood change"], attentionLevel: "watch", escalated: false,
      note: "Quiet and withdrawn at breakfast — not her usual self.",
      recordedAt: new Date("2026-12-07T08:15:00-05:00"), shiftLabel: "Day 2026-12-07",
      status: "closed", reviewedById: managerId, reviewedAt: new Date("2026-12-07T09:00:00-05:00"),
      reviewNote: "Reviewed — no action needed. Margaret was brighter by breakfast; keep an eye, no task.", reviewDecision: "no-action",
      closedAt: new Date("2026-12-07T09:30:00-05:00"), closedById: managerId,
      instanceStep: "acknowledged", instanceStatus: "completed",
    },
  ];
  const OBS_TASK_SEEDS: { id: string; observationId: string; title: string; status: string; priority: string; dueAt: Date; history: string[]; completedAt: Date | null }[] = [
    { id: "10000000-0000-0000-0000-000000000017", observationId: "80000000-0000-0000-0000-000000000001", title: "Check Harold Bennett every 2 hours", status: "done", priority: "urgent", dueAt: D("2026-12-06"), history: ["created", "accepted", "completed"], completedAt: new Date("2026-12-06T18:00:00-05:00") },
    { id: "10000000-0000-0000-0000-000000000018", observationId: "80000000-0000-0000-0000-000000000001", title: "Help Harold Bennett move safely to the lounge", status: "in-progress", priority: "high", dueAt: D("2026-12-07"), history: ["created", "accepted"], completedAt: null },
    { id: "10000000-0000-0000-0000-000000000019", observationId: "80000000-0000-0000-0000-000000000002", title: "Offer a light evening snack", status: "open", priority: "medium", dueAt: D("2026-12-07"), history: ["created"], completedAt: null },
    { id: "10000000-0000-0000-0000-000000000020", observationId: "80000000-0000-0000-0000-000000000003", title: "Check skin at 8:00 p.m.", status: "in-progress", priority: "medium", dueAt: D("2026-12-07"), history: ["created", "accepted"], completedAt: null },
  ];

  for (const o of OBSERVATION_SEEDS) {
    // Workflow instance first (the observation points at it).
    await db.workflowInstance.upsert({
      where: { id: o.instanceId },
      update: {
        organizationId: org.id, facilityId: ltcFacility.id, templateId: obsTemplate.id,
        status: o.instanceStatus, currentStep: o.instanceStep,
        context: { observationId: o.id } as Prisma.InputJsonValue,
        startedById: carestaffId, startedAt: o.recordedAt,
        finishedAt: o.instanceStatus === "running" ? null : o.closedAt,
      },
      create: {
        id: o.instanceId, organizationId: org.id, facilityId: ltcFacility.id, templateId: obsTemplate.id,
        status: o.instanceStatus, currentStep: o.instanceStep,
        context: { observationId: o.id } as Prisma.InputJsonValue,
        startedById: carestaffId, startedAt: o.recordedAt,
        finishedAt: o.instanceStatus === "running" ? null : o.closedAt,
      },
    });
    await db.ltcObservation.upsert({
      where: { id: o.id },
      update: {
        organizationId: org.id, facilityId: ltcFacility.id, residentReferenceId: residentId(o.resident),
        workflowInstanceId: o.instanceId, topics: o.topics, flags: o.flags,
        attentionLevel: o.attentionLevel, escalated: o.escalated, note: o.note,
        recordedById: carestaffId, recordedAt: o.recordedAt, shiftLabel: o.shiftLabel, status: o.status,
        reviewedById: o.reviewedById, reviewedAt: o.reviewedAt, reviewNote: o.reviewNote,
        closedAt: o.closedAt, closedById: o.closedById,
      },
      create: {
        id: o.id, organizationId: org.id, facilityId: ltcFacility.id, residentReferenceId: residentId(o.resident),
        workflowInstanceId: o.instanceId, topics: o.topics, flags: o.flags,
        attentionLevel: o.attentionLevel, escalated: o.escalated, note: o.note,
        recordedById: carestaffId, recordedAt: o.recordedAt, shiftLabel: o.shiftLabel, status: o.status,
        reviewedById: o.reviewedById, reviewedAt: o.reviewedAt, reviewNote: o.reviewNote,
        closedAt: o.closedAt, closedById: o.closedById,
      },
    });
    // Version 1 = the observation as reviewed (manager-reviewed rows
    // only; the routine obs 4 was never reviewed by a manager, so it
    // has no version — exactly as the service writes it).
    if (o.reviewedById === managerId) {
      await db.ltcObservationVersion.upsert({
        where: { observationId_versionNo: { observationId: o.id, versionNo: 1 } },
        update: { organizationId: org.id, topics: o.topics, flags: o.flags, note: o.note, editedById: managerId, editedAt: o.reviewedAt!, editReason: null },
        create: { organizationId: org.id, observationId: o.id, versionNo: 1, topics: o.topics, flags: o.flags, note: o.note, editedById: managerId, editedAt: o.reviewedAt!, editReason: null },
      });
    }
    await ensureLtcAudit("observation.create", "LtcObservation", o.id, carestaffId, {
      residentId: residentId(o.resident), topics: o.topics, flags: o.flags, attentionLevel: o.attentionLevel, status: o.status,
    });
    if (o.reviewDecision) {
      await ensureLtcAudit("observation.review", "LtcObservation", o.id, managerId, {
        decision: o.reviewDecision, reviewNote: o.reviewNote, status: "reviewed",
      });
    }
    if (o.status === "closed") {
      await ensureLtcAudit("observation.close", "LtcObservation", o.id, managerId, { status: "closed", closedAt: o.closedAt!.toISOString() });
    }
    // Workflow audit: one advance per traversed step after "recorded",
    // plus a completion event for the closed ones.
    const obsSteps = ["recorded", "reviewed", "task-created", "assigned", "acknowledged", "completed"];
    const obsTargetIdx = obsSteps.indexOf(o.instanceStep);
    for (const step of obsSteps.slice(1, obsTargetIdx + 1)) {
      await ensureLtcAudit("workflow.advance", "WorkflowInstance", o.instanceId, carestaffId, { step },
        (a) => (a as { step?: string } | null)?.step === step);
    }
    if (o.instanceStatus === "completed") {
      await ensureLtcAudit("workflow.complete", "WorkflowInstance", o.instanceId, managerId, { status: "completed", via: "observation.close" });
    }
  }
  // Linked follow-up tasks (same upsert + history + audit-backfill
  // pattern as the referral tasks above).
  for (const t of OBS_TASK_SEEDS) {
    const existing = await db.task.findUnique({ where: { id: t.id } });
    const data = {
      organizationId: org.id,
      facilityId: ltcFacility.id,
      title: t.title,
      status: t.status,
      priority: t.priority,
      module: "ltc",
      dueAt: t.dueAt,
      assigneeId: carestaffId,
      createdById: carestaffId,
      originShift: "Day 2026-12-06",
      completedAt: t.completedAt,
      completedNote: t.status === "done" ? "Done — checks done through the day." : null,
      relatedEntityType: "observation",
      relatedEntityId: t.observationId,
    };
    if (existing) {
      await db.task.update({ where: { id: t.id }, data });
    } else {
      await db.task.create({ data: { id: t.id, ...data } });
      for (const type of t.history) {
        await db.taskEvent.create({
          data: { taskId: t.id, organizationId: org.id, actorId: carestaffId, type, detail: null },
        });
      }
    }
    for (const type of t.history) {
      const already = await db.auditEvent.findFirst({
        where: { organizationId: org.id, entityType: "Task", entityId: t.id, action: `task.${type}` },
        select: { id: true },
      });
      if (!already) {
        await writeAuditEvent(db, {
          organizationId: org.id,
          facilityId: ltcFacility.id,
          actorId: carestaffId,
          action: `task.${type}`,
          entityType: "Task",
          entityId: t.id,
          after: type === "created" ? { title: t.title, priority: t.priority } : { title: t.title, status: t.status },
        });
      }
    }
  }

  // Three handovers: Dec 6 7:00 p.m. signed (all 5 items acked by
  // Sofia, outgoing signed by Daniel 6:45 p.m., incoming signed by
  // Sofia 7:00 p.m.), Dec 7 7:00 a.m. compiled unsigned (3 of 5
  // acked), Dec 7 7:00 p.m. draft (no items — Compile is the demo
  // action). Carried-over tasks are derived, not duplicated: the
  // same 3 open LTC tasks (obs 1 open, obs 2, obs 3) appear in both
  // compiled handovers.
  const HANDOVER_SEEDS: {
    id: string; shiftDate: Date; outgoingShift: string; incomingShift: string; boundaryAt: Date;
    status: string; compiledById: string | null; compiledAt: Date | null;
    outgoingSignedById: string | null; outgoingSignedAt: Date | null;
    incomingSignedById: string | null; incomingSignedAt: Date | null;
    supervisorNote: string | null;
    items: { id: string; itemKey: string; title: string; detail: string; linkedObservationIds: string[]; linkedTaskIds: string[] }[];
    acks: { id: string; itemKey: string; at: Date }[];
  }[] = [
    {
      id: "90000000-0000-0000-0000-000000000001",
      shiftDate: D("2026-12-06"), outgoingShift: "day", incomingShift: "night",
      boundaryAt: new Date("2026-12-06T19:00:00-05:00"), status: "signed",
      compiledById: managerId, compiledAt: new Date("2026-12-06T18:30:00-05:00"),
      outgoingSignedById: managerId, outgoingSignedAt: new Date("2026-12-06T18:45:00-05:00"),
      incomingSignedById: carestaffId, incomingSignedAt: new Date("2026-12-06T19:00:00-05:00"),
      supervisorNote: "Harold's fall is the watch item overnight — checks every 2 hours.",
      items: [
        { id: "91000000-0000-0000-0000-000000000001", itemKey: "escalations", title: "Escalations — read these first", detail: "1 open escalation — Harold Bennett (Room 214), fall recorded Dec 6, 9:20 a.m. Follow-up task still open.", linkedObservationIds: ["80000000-0000-0000-0000-000000000001"], linkedTaskIds: ["10000000-0000-0000-0000-000000000018"] },
        { id: "91000000-0000-0000-0000-000000000002", itemKey: "attention", title: "Residents needing attention", detail: "2 residents need attention — Margaret Ellis (eating much less) and Susan Okafor (skin change).", linkedObservationIds: ["80000000-0000-0000-0000-000000000002", "80000000-0000-0000-0000-000000000003"], linkedTaskIds: [] },
        { id: "91000000-0000-0000-0000-000000000003", itemKey: "carried-tasks", title: "Tasks carried over to night shift", detail: "3 tasks carried over — help Harold move safely to the lounge; offer a light evening snack; check skin at 8:00 p.m. The 2-hour checks are done.", linkedObservationIds: [], linkedTaskIds: ["10000000-0000-0000-0000-000000000018", "10000000-0000-0000-0000-000000000019", "10000000-0000-0000-0000-000000000020"] },
        { id: "91000000-0000-0000-0000-000000000004", itemKey: "contacts", title: "Who to call overnight", detail: "On call overnight — Daniel Chen (Facility Manager). Organization Admin Amara Osei is reachable for anything that needs her.", linkedObservationIds: [], linkedTaskIds: [] },
        { id: "91000000-0000-0000-0000-000000000005", itemKey: "med-round", title: "Medication round", detail: "Evening round (8:00 p.m.) — 4 residents at Maple Grove LTC. List in the med room.", linkedObservationIds: [], linkedTaskIds: [] },
      ],
      acks: [
        { id: "92000000-0000-0000-0000-000000000001", itemKey: "escalations", at: new Date("2026-12-06T18:55:00-05:00") },
        { id: "92000000-0000-0000-0000-000000000002", itemKey: "attention", at: new Date("2026-12-06T18:56:00-05:00") },
        { id: "92000000-0000-0000-0000-000000000003", itemKey: "carried-tasks", at: new Date("2026-12-06T18:57:00-05:00") },
        { id: "92000000-0000-0000-0000-000000000004", itemKey: "contacts", at: new Date("2026-12-06T18:58:00-05:00") },
        { id: "92000000-0000-0000-0000-000000000005", itemKey: "med-round", at: new Date("2026-12-06T18:59:00-05:00") },
      ],
    },
    {
      id: "90000000-0000-0000-0000-000000000002",
      shiftDate: D("2026-12-07"), outgoingShift: "night", incomingShift: "day",
      boundaryAt: new Date("2026-12-07T07:00:00-05:00"), status: "compiled",
      compiledById: managerId, compiledAt: new Date("2026-12-07T06:50:00-05:00"),
      outgoingSignedById: null, outgoingSignedAt: null,
      incomingSignedById: null, incomingSignedAt: null,
      supervisorNote: null,
      items: [
        { id: "91000000-0000-0000-0000-000000000006", itemKey: "escalations", title: "Escalations — read these first", detail: "1 open escalation — Harold Bennett (Room 214), fall recorded Dec 6. Follow-up task still open.", linkedObservationIds: ["80000000-0000-0000-0000-000000000001"], linkedTaskIds: ["10000000-0000-0000-0000-000000000018"] },
        { id: "91000000-0000-0000-0000-000000000007", itemKey: "attention", title: "Residents needing attention", detail: "2 residents need attention — Margaret Ellis (eating much less) and Susan Okafor (skin change).", linkedObservationIds: ["80000000-0000-0000-0000-000000000002", "80000000-0000-0000-0000-000000000003"], linkedTaskIds: [] },
        { id: "91000000-0000-0000-0000-000000000008", itemKey: "carried-tasks", title: "Tasks carried over to day shift", detail: "3 tasks carried over — help Harold move safely to the lounge; offer a light evening snack; check skin at 8:00 p.m.", linkedObservationIds: [], linkedTaskIds: ["10000000-0000-0000-0000-000000000018", "10000000-0000-0000-0000-000000000019", "10000000-0000-0000-0000-000000000020"] },
        { id: "91000000-0000-0000-0000-000000000009", itemKey: "contacts", title: "Who to call today", detail: "On call today — Daniel Chen (Facility Manager). Organization Admin Amara Osei is reachable for anything that needs her.", linkedObservationIds: [], linkedTaskIds: [] },
        { id: "91000000-0000-0000-0000-000000000010", itemKey: "med-round", title: "Medication round", detail: "Morning round (8:00 a.m.) — 4 residents at Maple Grove LTC. List in the med room.", linkedObservationIds: [], linkedTaskIds: [] },
      ],
      acks: [
        { id: "92000000-0000-0000-0000-000000000006", itemKey: "escalations", at: new Date("2026-12-07T07:05:00-05:00") },
        { id: "92000000-0000-0000-0000-000000000007", itemKey: "attention", at: new Date("2026-12-07T07:06:00-05:00") },
        { id: "92000000-0000-0000-0000-000000000008", itemKey: "carried-tasks", at: new Date("2026-12-07T07:07:00-05:00") },
      ],
    },
    {
      id: "90000000-0000-0000-0000-000000000003",
      shiftDate: D("2026-12-07"), outgoingShift: "day", incomingShift: "night",
      boundaryAt: new Date("2026-12-07T19:00:00-05:00"), status: "draft",
      compiledById: null, compiledAt: null,
      outgoingSignedById: null, outgoingSignedAt: null,
      incomingSignedById: null, incomingSignedAt: null,
      supervisorNote: null,
      items: [],
      acks: [],
    },
  ];
  for (const h of HANDOVER_SEEDS) {
    // A signed handover from a previous seed is immutable — the
    // trigger rejects ANY update to it or its items/acks, even an
    // identical one. Skip the writes for it entirely (its rows are
    // already the seeded ones, same stable ids); the audit backfill
    // below is insert-only and still runs.
    const existingHandover = await db.ltcShiftHandover.findUnique({ where: { id: h.id }, select: { status: true } });
    const isSignedSeed = existingHandover?.status === "signed";
    if (!isSignedSeed) {
      await db.ltcShiftHandover.upsert({
        where: { id: h.id },
        update: {
          organizationId: org.id, facilityId: ltcFacility.id, shiftDate: h.shiftDate,
          outgoingShift: h.outgoingShift, incomingShift: h.incomingShift, boundaryAt: h.boundaryAt,
          status: h.status, compiledById: h.compiledById, compiledAt: h.compiledAt,
          outgoingSignedById: h.outgoingSignedById, outgoingSignedAt: h.outgoingSignedAt,
          incomingSignedById: h.incomingSignedById, incomingSignedAt: h.incomingSignedAt,
          supervisorNote: h.supervisorNote,
        },
        create: {
          id: h.id, organizationId: org.id, facilityId: ltcFacility.id, shiftDate: h.shiftDate,
          outgoingShift: h.outgoingShift, incomingShift: h.incomingShift, boundaryAt: h.boundaryAt,
          status: h.status, compiledById: h.compiledById, compiledAt: h.compiledAt,
          outgoingSignedById: h.outgoingSignedById, outgoingSignedAt: h.outgoingSignedAt,
          incomingSignedById: h.incomingSignedById, incomingSignedAt: h.incomingSignedAt,
          supervisorNote: h.supervisorNote,
        },
      });
      for (const [idx, item] of h.items.entries()) {
        await db.ltcHandoverItem.upsert({
          where: { handoverId_itemKey: { handoverId: h.id, itemKey: item.itemKey } },
          update: { organizationId: org.id, title: item.title, detail: item.detail, linkedObservationIds: item.linkedObservationIds, linkedTaskIds: item.linkedTaskIds, sortOrder: idx },
          create: { id: item.id, organizationId: org.id, handoverId: h.id, itemKey: item.itemKey, title: item.title, detail: item.detail, linkedObservationIds: item.linkedObservationIds, linkedTaskIds: item.linkedTaskIds, sortOrder: idx },
        });
      }
      for (const ack of h.acks) {
        await db.ltcHandoverAcknowledgement.upsert({
          where: { handoverId_itemKey: { handoverId: h.id, itemKey: ack.itemKey } },
          update: { organizationId: org.id, acknowledgedById: carestaffId, acknowledgedAt: ack.at },
          create: { id: ack.id, organizationId: org.id, handoverId: h.id, itemKey: ack.itemKey, acknowledgedById: carestaffId, acknowledgedAt: ack.at },
        });
        await ensureLtcAudit("handover.acknowledge", "LtcShiftHandover", h.id, carestaffId, { itemKey: ack.itemKey, acknowledgedAt: ack.at.toISOString() },
          (a) => (a as { itemKey?: string } | null)?.itemKey === ack.itemKey);
      }
    }
    if (h.status !== "draft") {
      await ensureLtcAudit("handover.create", "LtcShiftHandover", h.id, h.compiledById!, {
        shiftDate: h.shiftDate.toISOString(), outgoingShift: h.outgoingShift, incomingShift: h.incomingShift, boundaryAt: h.boundaryAt.toISOString(),
      });
      await ensureLtcAudit("handover.compile", "LtcShiftHandover", h.id, h.compiledById!, { compiledAt: h.compiledAt!.toISOString(), itemCount: h.items.length });
    }
    if (h.outgoingSignedById) {
      await ensureLtcAudit("handover.sign-outgoing", "LtcShiftHandover", h.id, h.outgoingSignedById, { signedAt: h.outgoingSignedAt!.toISOString() });
    }
    if (h.incomingSignedById) {
      await ensureLtcAudit("handover.sign-incoming", "LtcShiftHandover", h.id, h.incomingSignedById, { signedAt: h.incomingSignedAt!.toISOString() });
    }
  }

  await db.communicationEvent.createMany({
    data: [
      { id: "30000000-0000-0000-0000-000000000001", organizationId: org.id, facilityId: facilityByName["Riverside Clinic"].id, kind: "call", direction: "inbound", subject: "Family called about a referral", summary: "A family member called to ask about a referral letter.", recordedById: users["reception@maple-grove.demo"].id, at: new Date("2026-12-06T09:41:00-05:00") },
      { id: "30000000-0000-0000-0000-000000000002", organizationId: org.id, facilityId: facilityByName["Riverside Clinic"].id, kind: "email", direction: "inbound", subject: "Lab results arrived by email", summary: "Lab results arrived from Maple Grove Laboratory.", recordedById: users["reception@maple-grove.demo"].id, at: new Date("2026-12-06T09:12:00-05:00") },
      { id: "30000000-0000-0000-0000-000000000003", organizationId: org.id, facilityId: facilityByName["Riverside Clinic"].id, kind: "message", direction: "outbound", subject: "Called the pharmacy about a renewal", summary: "Called Riverside Pharmacy about a prescription renewal.", recordedById: users["clinician@maple-grove.demo"].id, at: new Date("2026-12-05T16:02:00-05:00") },
      { id: "30000000-0000-0000-0000-000000000004", organizationId: org.id, facilityId: facilityByName["Maple Grove LTC"].id, kind: "voice-note", direction: "inbound", subject: "Voice note from night shift about Unit 2B", summary: "Night shift left a voice note about Unit 2B.", recordedById: users["carestaff@maple-grove.demo"].id, at: new Date("2026-12-05T23:47:00-05:00") },
    ],
  });

  // Notifications (pointers only — never health details in the body).
  // Note: processing the vague LTC note above notified the facility
  // manager (1 notification) — but only on a fresh seed. On a re-seed
  // the document is already processed (D-2 fix) and no notification
  // is re-created, so the row is written here when it is missing; the
  // reconcile total stays 11 either way. The row below is exactly
  // what processDocument's notifyManagers writes for that document
  // (warning to the LTC facility manager, pointer text, document link).
  const notificationRows: Prisma.NotificationCreateManyInput[] = [
      { organizationId: org.id, userId: users["carestaff@maple-grove.demo"].id, kind: "action", text: "1 task needs attention in Unit 2B.", targetScreen: "/app/tasks" },
      { organizationId: org.id, userId: users["manager@maple-grove.demo"].id, kind: "warning", text: "1 task is escalated at Riverside Clinic.", targetScreen: "/app/tasks" },
      { organizationId: org.id, userId: users["reception@maple-grove.demo"].id, kind: "info", text: "2 tasks are open at Riverside Clinic.", targetScreen: "/app/tasks" },
      { organizationId: org.id, userId: adminUser.id, kind: "action", text: "A referral needs a task assigned. Open Clinic Operations to see it.", targetScreen: "/app/clinics/referrals/40000000-0000-0000-0000-000000000011", targetEntityId: "40000000-0000-0000-0000-000000000011" },
      { organizationId: org.id, userId: adminUser.id, kind: "action", text: "A referral needs a task assigned. Open Clinic Operations to see it.", targetScreen: "/app/clinics/referrals/40000000-0000-0000-0000-000000000012", targetEntityId: "40000000-0000-0000-0000-000000000012" },
      { organizationId: org.id, userId: adminUser.id, kind: "action", text: "A referral needs a task assigned. Open Clinic Operations to see it.", targetScreen: "/app/clinics/referrals/40000000-0000-0000-0000-000000000013", targetEntityId: "40000000-0000-0000-0000-000000000013" },
      { organizationId: org.id, userId: adminUser.id, kind: "warning", text: "A referral is overdue. Open Clinic Operations to see it.", targetScreen: "/app/clinics/referrals/40000000-0000-0000-0000-000000000013", targetEntityId: "40000000-0000-0000-0000-000000000013" },
      { organizationId: org.id, userId: adminUser.id, kind: "action", text: "A referral needs a task assigned. Open Clinic Operations to see it.", targetScreen: "/app/clinics/referrals/40000000-0000-0000-0000-000000000015", targetEntityId: "40000000-0000-0000-0000-000000000015" },
      // Phase 4: fall-flag review notice (pointer only — no resident
      // name, room or flag in the text) and the compiled-handover
      // acknowledgement notice for the incoming shift.
      { organizationId: org.id, userId: users["manager@maple-grove.demo"].id, kind: "warning", text: "A flagged observation needs review at Maple Grove LTC.", targetScreen: "/app/ltc?status=needs-review", targetEntityId: "80000000-0000-0000-0000-000000000005" },
      { organizationId: org.id, userId: users["carestaff@maple-grove.demo"].id, kind: "action", text: "A shift handover is ready for acknowledgement at Maple Grove LTC.", targetScreen: "/app/ltc/handovers/90000000-0000-0000-0000-000000000002", targetEntityId: "90000000-0000-0000-0000-000000000002" },
    ];
  const doc3Notice = await db.notification.findFirst({
    where: { organizationId: org.id, targetEntityId: "20000000-0000-0000-0000-000000000003" },
  });
  if (!doc3Notice) {
    notificationRows.push({ organizationId: org.id, userId: users["manager@maple-grove.demo"].id, kind: "warning", text: "A document needs review before it can be filed. Open Documents to see it.", targetScreen: "/app/documents/20000000-0000-0000-0000-000000000003", targetEntityId: "20000000-0000-0000-0000-000000000003" });
  }
  await db.notification.createMany({
    data: notificationRows,
  });

// ---- Phase 5 seed: integration simulators + HealthOS Voice.
// Synthetic only. Two simulated source systems, their connections,
// five sync jobs (happy path / failure / retry / partial), two
// outbound updates (one acknowledged, one awaiting approval), three
// voice agents + numbers, and seven voice calls covering the
// end-to-end journey, the review queue, voicemail, interruption,
// consent refusal, and the emergency protocol. The 8th scenario in
// the spec table (duplicate webhook delivery of call 1's events) is
// the second provider-event row on call 1, marked `duplicate` —
// there is deliberately no 8th call row, because a duplicate
// delivery must never create a second call.
// Ledger hashes come from the live simulator payloads, so a live
// re-sync of the seeded connections reports duplicates, not new rows.
const northviewById = new Map(northviewPayloads().map((r) => [r.externalId, r]));
const mgcrById = new Map(mgcrPayloads().map((r) => [r.externalId, r]));
const nvHash = (id: string) => payloadHashFor(northviewById.get(id)!.payload);
const mgHash = (id: string) => payloadHashFor(mgcrById.get(id)!.payload);

const northviewSystem = await db.externalSystem.upsert({
  where: { organizationId_name: { organizationId: orgId, name: "Northview EMR (simulated)" } },
  update: { kind: "emr", vendor: "Northview (simulated)" },
  create: { id: "a0000000-0000-0000-0000-000000000001", organizationId: orgId, name: "Northview EMR (simulated)", kind: "emr", vendor: "Northview (simulated)" },
});
const mgcrSystem = await db.externalSystem.upsert({
  where: { organizationId_name: { organizationId: orgId, name: "Maple Grove Care Records (simulated)" } },
  update: { kind: "ltc", vendor: "MGCR (simulated)" },
  create: { id: "a0000000-0000-0000-0000-000000000002", organizationId: orgId, name: "Maple Grove Care Records (simulated)", kind: "ltc", vendor: "MGCR (simulated)" },
});
const nvConnectionId = "a1000000-0000-0000-0000-000000000001";
const mgcrConnectionId = "a1000000-0000-0000-0000-000000000002";
await db.integrationConnection.upsert({
  where: { id: nvConnectionId },
  update: { organizationId: orgId, facilityId: clinicFacility.id, externalSystemId: northviewSystem.id, name: "Northview EMR — Riverside Clinic", status: "connected", config: {} },
  create: { id: nvConnectionId, organizationId: orgId, facilityId: clinicFacility.id, externalSystemId: northviewSystem.id, name: "Northview EMR — Riverside Clinic", status: "connected", config: {} },
});
await db.integrationConnection.upsert({
  where: { id: mgcrConnectionId },
  // D2 (Dec 7 Phase 5 QA fix round): seeded as "error", not "connected" —
  // the latest seeded job on this connection (job 5) is partial with one
  // failed record (MG-R-304), and the runtime flips any non-succeeded job's
  // connection to "error" (src/lib/services/integrations.ts), so a seeded
  // "connected" contradicted both spec §2.2 and the runtime.
  update: { organizationId: orgId, facilityId: ltcFacility.id, externalSystemId: mgcrSystem.id, name: "Maple Grove Care Records — Maple Grove LTC", status: "error", config: {} },
  create: { id: mgcrConnectionId, organizationId: orgId, facilityId: ltcFacility.id, externalSystemId: mgcrSystem.id, name: "Maple Grove Care Records — Maple Grove LTC", status: "error", config: {} },
});

async function ensurePhase5Audit(
  action: string,
  entityType: string,
  entityId: string,
  facilityId: string | null,
  actorId: string,
  after: Record<string, unknown>,
  matchAfter?: (a: unknown) => boolean,
): Promise<void> {
  const existing = await db.auditEvent.findMany({
    where: { organizationId: orgId, entityType, entityId, action },
    select: { after: true },
  });
  if (matchAfter ? existing.some((e) => matchAfter(e.after)) : existing.length > 0) return;
  await writeAuditEvent(db, {
    organizationId: orgId,
    facilityId,
    actorId,
    action,
    entityType,
    entityId,
    after: after as unknown as Prisma.InputJsonValue,
  });
}

// Priya Raman — the sixth Northview patient (no referral letter in
// the seed, so she is created here, not in the referral section).
await db.clinicPatientReference.upsert({
  where: { id: "40000000-0000-0000-0000-000000000006" },
  update: {
    organizationId: orgId, facilityId: clinicFacility.id, displayName: "Priya Raman", ageYears: 66,
    externalId: "NV-P-106",
    provenance: { sourceSystem: "Northview EMR (simulated)", connectionId: nvConnectionId, externalId: "NV-P-106", payloadHash: nvHash("NV-P-106") } as Prisma.InputJsonValue,
  },
  create: {
    id: "40000000-0000-0000-0000-000000000006", organizationId: orgId, facilityId: clinicFacility.id,
    displayName: "Priya Raman", ageYears: 66, externalId: "NV-P-106",
    provenance: { sourceSystem: "Northview EMR (simulated)", connectionId: nvConnectionId, externalId: "NV-P-106", payloadHash: nvHash("NV-P-106") } as Prisma.InputJsonValue,
  },
});

// REF-1044's appointment (Dec 18, 2:00 p.m.) — the second
// appointment reference in the Northview payload set.
await db.clinicAppointmentReference.upsert({
  where: { id: "60000000-0000-0000-0000-000000000002" },
  update: { organizationId: orgId, referralId: "40000000-0000-0000-0000-000000000012", specialistName: "Dr. L. Nguyen — Orthopaedics", scheduledAt: new Date("2026-12-18T14:00:00-05:00"), location: "Riverside Clinic — Orthopaedics", status: "booked", createdById: receptionId },
  create: { id: "60000000-0000-0000-0000-000000000002", organizationId: orgId, referralId: "40000000-0000-0000-0000-000000000012", specialistName: "Dr. L. Nguyen — Orthopaedics", scheduledAt: new Date("2026-12-18T14:00:00-05:00"), location: "Riverside Clinic — Orthopaedics", status: "booked", createdById: receptionId },
});

// Sync-delivered documents: created like DOC_SEEDS (version +
// local processing), but source "integration" with sync provenance.
// The referral letters classify and auto-start a "Referral intake"
// instance, exactly like an uploaded letter; the shift summary lands
// in needs-review by design (no referral keywords).
async function createSyncDocument(docId: string, title: string, facilityId: string, externalId: string, systemName: string, connectionId: string, jobId: string, hash: string, text: string): Promise<void> {
  const bytes = Buffer.from(text, "utf8");
  // D-4 (Dec 7 fix round): the same skip-if-processed guard as the
  // D-2 DOC_SEEDS loop. Processing is deterministic — the same text
  // through the same local engine always yields the same jobs,
  // results, status and notifications — so re-running it on every
  // re-seed wrote 4 more document.process audit events (+ a
  // needs-review notification for the shift summary, whose
  // notification.create event came with it) per run. A sync document
  // that already has AI jobs is already processed: leave it, its
  // versions and its jobs alone. Only a document with no jobs (fresh
  // DB, or jobs deleted) goes through the full path. (Same trade-off
  // as D-2: if the local engine ever changes, seeded sync documents
  // keep their old processing until the DB is re-created fresh.)
  const alreadyProcessed = await db.aiProcessingJob.count({ where: { organizationId: orgId, documentId: docId } });
  if (alreadyProcessed > 0) return;
  // Re-run safe: drop this document's old versions + AI jobs, then
  // recreate them and re-process.
  await db.aiProcessingJob.deleteMany({ where: { organizationId: orgId, documentId: docId } });
  await db.documentVersion.deleteMany({ where: { documentId: docId } });
  const provenance = { sourceSystem: systemName, connectionId, syncJobId: jobId, externalId, payloadHash: hash, syncedAt: new Date().toISOString() } as Prisma.InputJsonValue;
  await db.document.upsert({
    where: { id: docId },
    update: { organizationId: orgId, facilityId, title, status: "received", classification: null, source: "integration", retentionUntil: new Date(Date.now() + 2555 * 24 * 60 * 60 * 1000), externalId, provenance, createdById: adminUser.id },
    create: { id: docId, organizationId: orgId, facilityId, title, status: "received", source: "integration", retentionUntil: new Date(Date.now() + 2555 * 24 * 60 * 60 * 1000), externalId, provenance, createdById: adminUser.id },
  });
  await db.documentVersion.create({
    data: { documentId: docId, versionNo: 1, sha256: sha256Hex(bytes), byteSize: bytes.length, mimeType: "text/plain", storagePath: null, createdById: adminUser.id },
  });
  await db.$transaction(async (tx) => {
    await processDocument(tx, adminCtx, docId, text, null);
  });
}

const nvLetterText = (id: string) => (northviewById.get(id)!.payload as { text: string }).text;
await createSyncDocument("20000000-0000-0000-0000-000000000009", "Referral letter — orthopaedics (Northview EMR, simulated)", clinicFacility.id, "NV-REF-1048", "Northview EMR (simulated)", nvConnectionId, "b1000000-0000-0000-0000-000000000001", nvHash("NV-REF-1048"), nvLetterText("NV-REF-1048"));
await createSyncDocument("20000000-0000-0000-0000-000000000010", "Referral letter — gastroenterology (Northview EMR, simulated)", clinicFacility.id, "NV-REF-1049", "Northview EMR (simulated)", nvConnectionId, "b1000000-0000-0000-0000-000000000001", nvHash("NV-REF-1049"), nvLetterText("NV-REF-1049"));
await createSyncDocument("20000000-0000-0000-0000-000000000011", "Referral letter — ophthalmology (Northview EMR, simulated)", clinicFacility.id, "NV-REF-1050", "Northview EMR (simulated)", nvConnectionId, "b1000000-0000-0000-0000-000000000001", nvHash("NV-REF-1050"), nvLetterText("NV-REF-1050"));
await createSyncDocument("20000000-0000-0000-0000-000000000012", "Shift summary — Dec 7, 2026 (simulated LTC system)", ltcFacility.id, "MG-S-20261207", "Maple Grove Care Records (simulated)", mgcrConnectionId, "b1000000-0000-0000-0000-000000000002", mgHash("MG-S-20261207"), MGCR_SHIFT_SUMMARY_TEXT);

async function createSyncJob(
  jobId: string, connectionId: string, systemName: string, kind: string, status: string,
  startedAt: Date, finishedAt: Date | null, processed: number, failed: number,
  errorSummary: string | null, duplicateCount: number, retriedFrom?: string,
): Promise<void> {
  await db.integrationSyncJob.upsert({
    where: { id: jobId },
    update: { organizationId: orgId, connectionId, kind, status, startedAt, finishedAt, recordsProcessed: processed, recordsFailed: failed, errorSummary, provenance: { sourceSystem: systemName, connectionId, kind, payloadCount: processed, duplicateCount, ...(retriedFrom ? { retriedFrom } : {}) } as Prisma.InputJsonValue },
    create: { id: jobId, organizationId: orgId, connectionId, kind, status, startedAt, finishedAt, recordsProcessed: processed, recordsFailed: failed, errorSummary, provenance: { sourceSystem: systemName, connectionId, kind, payloadCount: processed, duplicateCount, ...(retriedFrom ? { retriedFrom } : {}) } as Prisma.InputJsonValue },
  });
}

async function createSyncRecord(
  recordId: string, jobId: string, connectionId: string, entityType: string, entityId: string | null,
  externalId: string, hash: string, outcome: string, errorDetail: string | null, syncedAt: Date,
): Promise<void> {
  await db.integrationSyncRecord.upsert({
    where: { connectionId_entityType_externalId_syncJobId: { connectionId, entityType, externalId, syncJobId: jobId } },
    update: { organizationId: orgId, entityId, payloadHash: hash, outcome, errorDetail, syncedAt },
    create: { id: recordId, organizationId: orgId, connectionId, syncJobId: jobId, entityType, entityId, externalId, payloadHash: hash, outcome, errorDetail, syncedAt },
  });
}

const JOB1 = "b1000000-0000-0000-0000-000000000001";
const JOB2 = "b1000000-0000-0000-0000-000000000002";
const JOB3 = "b1000000-0000-0000-0000-000000000003";
const JOB4 = "b1000000-0000-0000-0000-000000000004";
const JOB5 = "b1000000-0000-0000-0000-000000000005";
const T = (h: number, m = 0) => new Date(`2026-12-07T${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:00-05:00`);

// Job 1 — Northview full sync, succeeded: 12 processed · 2 duplicates
// · 0 failed. The 2 duplicates are the two referral letters
// re-delivered from the previous run.
await createSyncJob(JOB1, nvConnectionId, "Northview EMR (simulated)", "full", "succeeded", T(9, 0), T(9, 1), 12, 0, null, 2);
const JOB1_RECORDS: { id: string; entityType: string; entityId: string; externalId: string; outcome: string }[] = [
  { id: "b2000000-0000-0000-0000-000000000001", entityType: "patient-reference", entityId: "40000000-0000-0000-0000-000000000001", externalId: "NV-P-101", outcome: "applied" },
  { id: "b2000000-0000-0000-0000-000000000002", entityType: "patient-reference", entityId: "40000000-0000-0000-0000-000000000002", externalId: "NV-P-102", outcome: "applied" },
  { id: "b2000000-0000-0000-0000-000000000003", entityType: "patient-reference", entityId: "40000000-0000-0000-0000-000000000003", externalId: "NV-P-103", outcome: "applied" },
  { id: "b2000000-0000-0000-0000-000000000004", entityType: "patient-reference", entityId: "40000000-0000-0000-0000-000000000004", externalId: "NV-P-104", outcome: "applied" },
  { id: "b2000000-0000-0000-0000-000000000005", entityType: "patient-reference", entityId: "40000000-0000-0000-0000-000000000005", externalId: "NV-P-105", outcome: "applied" },
  { id: "b2000000-0000-0000-0000-000000000006", entityType: "patient-reference", entityId: "40000000-0000-0000-0000-000000000006", externalId: "NV-P-106", outcome: "applied" },
  { id: "b2000000-0000-0000-0000-000000000007", entityType: "document", entityId: "20000000-0000-0000-0000-000000000001", externalId: "NV-REF-1042", outcome: "duplicate" },
  { id: "b2000000-0000-0000-0000-000000000008", entityType: "document", entityId: "20000000-0000-0000-0000-000000000009", externalId: "NV-REF-1048", outcome: "duplicate" },
  { id: "b2000000-0000-0000-0000-000000000009", entityType: "document", entityId: "20000000-0000-0000-0000-000000000010", externalId: "NV-REF-1049", outcome: "applied" },
  { id: "b2000000-0000-0000-0000-000000000010", entityType: "document", entityId: "20000000-0000-0000-0000-000000000011", externalId: "NV-REF-1050", outcome: "applied" },
  { id: "b2000000-0000-0000-0000-000000000011", entityType: "appointment-reference", entityId: "60000000-0000-0000-0000-000000000001", externalId: "NV-A-201", outcome: "applied" },
  { id: "b2000000-0000-0000-0000-000000000012", entityType: "appointment-reference", entityId: "60000000-0000-0000-0000-000000000002", externalId: "NV-A-202", outcome: "applied" },
];
for (const r of JOB1_RECORDS) {
  await createSyncRecord(r.id, JOB1, nvConnectionId, r.entityType, r.entityId, r.externalId, nvHash(r.externalId), r.outcome, null, T(9, 1));
}
await ensurePhase5Audit("sync.succeeded", "IntegrationSyncJob", JOB1, clinicFacility.id, adminId, { status: "succeeded", applied: 10, updated: 0, duplicates: 2, failed: 0, processed: 12 });

// Job 2 — MGCR full sync, succeeded: 6 processed · 0 duplicates · 0
// failed (4 resident updates + 1 shift-summary document + 1
// carried-over task reference).
await createSyncJob(JOB2, mgcrConnectionId, "Maple Grove Care Records (simulated)", "full", "succeeded", T(9, 15), T(9, 16), 6, 0, null, 0);
const JOB2_RECORDS: { id: string; entityType: string; entityId: string; externalId: string; outcome: string }[] = [
  { id: "b2000000-0000-0000-0000-000000000013", entityType: "resident-reference", entityId: "70000000-0000-0000-0000-000000000001", externalId: "MG-R-301", outcome: "updated" },
  { id: "b2000000-0000-0000-0000-000000000014", entityType: "resident-reference", entityId: "70000000-0000-0000-0000-000000000002", externalId: "MG-R-302", outcome: "updated" },
  { id: "b2000000-0000-0000-0000-000000000015", entityType: "resident-reference", entityId: "70000000-0000-0000-0000-000000000003", externalId: "MG-R-303", outcome: "updated" },
  { id: "b2000000-0000-0000-0000-000000000016", entityType: "resident-reference", entityId: "70000000-0000-0000-0000-000000000004", externalId: "MG-R-304", outcome: "updated" },
  { id: "b2000000-0000-0000-0000-000000000017", entityType: "document", entityId: "20000000-0000-0000-0000-000000000012", externalId: "MG-S-20261207", outcome: "applied" },
  { id: "b2000000-0000-0000-0000-000000000018", entityType: "task", entityId: "10000000-0000-0000-0000-000000000021", externalId: "MG-T-401", outcome: "applied" },
];
for (const r of JOB2_RECORDS) {
  await createSyncRecord(r.id, JOB2, mgcrConnectionId, r.entityType, r.entityId, r.externalId, mgHash(r.externalId), r.outcome, null, T(9, 16));
}
await ensurePhase5Audit("sync.succeeded", "IntegrationSyncJob", JOB2, ltcFacility.id, adminId, { status: "succeeded", applied: 2, updated: 4, duplicates: 0, failed: 0, processed: 6 });

// The carried-over task from job 2 (never deleted — tasks are
// upserted by stable id, like every seeded task).
{
  const tId = "10000000-0000-0000-0000-000000000021";
  const existing = await db.task.findUnique({ where: { id: tId } });
  const data = {
    organizationId: orgId, facilityId: ltcFacility.id,
    title: "Check Harold Bennett every 2 hours (carried over from Maple Grove Care Records)",
    status: "open", priority: "urgent", module: "ltc", dueAt: D("2026-12-07"),
    assigneeId: carestaffId, createdById: adminId, originShift: "Day 2026-12-07",
    relatedEntityType: "sync-job", relatedEntityId: JOB2, externalId: "MG-T-401",
  };
  if (existing) {
    await db.task.update({ where: { id: tId }, data });
  } else {
    await db.task.create({ data: { id: tId, ...data } });
    await db.taskEvent.create({ data: { taskId: tId, organizationId: orgId, actorId: adminId, type: "created", detail: null } });
  }
  const already = await db.auditEvent.findFirst({ where: { organizationId: orgId, entityType: "Task", entityId: tId, action: "task.created" }, select: { id: true } });
  if (!already) {
    await writeAuditEvent(db, { organizationId: orgId, facilityId: ltcFacility.id, actorId: adminId, action: "task.created", entityType: "Task", entityId: tId, after: { title: data.title, priority: "urgent" } });
  }
}

// Job 3 — Northview full sync, FAILED (F1 demo): the timeout. No
// records were changed, so there are no ledger rows.
await createSyncJob(JOB3, nvConnectionId, "Northview EMR (simulated)", "full", "failed", T(10, 0), T(10, 0), 0, 0, "Northview EMR (simulated) did not answer in 10 seconds — no records were changed", 0);
await ensurePhase5Audit("sync.failed", "IntegrationSyncJob", JOB3, clinicFacility.id, adminId, { status: "failed", errorSummary: "Northview EMR (simulated) did not answer in 10 seconds — no records were changed" });

// Job 4 — the retry of job 3 (F2): 8 processed · 0 failed,
// provenance.retriedFrom = job 3. (Deviation note: the seeded retry
// ledger shows the spec's 8 applied records; a live retry replays
// the full 12-record page and the already-applied records come back
// as duplicates — the service behaviour, covered by vitest.)
await createSyncJob(JOB4, nvConnectionId, "Northview EMR (simulated)", "full", "succeeded", T(10, 5), T(10, 6), 8, 0, null, 0, JOB3);
const JOB4_RECORDS: { id: string; entityType: string; entityId: string; externalId: string; outcome: string }[] = [
  { id: "b2000000-0000-0000-0000-000000000019", entityType: "patient-reference", entityId: "40000000-0000-0000-0000-000000000001", externalId: "NV-P-101", outcome: "applied" },
  { id: "b2000000-0000-0000-0000-000000000020", entityType: "patient-reference", entityId: "40000000-0000-0000-0000-000000000002", externalId: "NV-P-102", outcome: "applied" },
  { id: "b2000000-0000-0000-0000-000000000021", entityType: "patient-reference", entityId: "40000000-0000-0000-0000-000000000003", externalId: "NV-P-103", outcome: "applied" },
  { id: "b2000000-0000-0000-0000-000000000022", entityType: "patient-reference", entityId: "40000000-0000-0000-0000-000000000004", externalId: "NV-P-104", outcome: "applied" },
  { id: "b2000000-0000-0000-0000-000000000023", entityType: "document", entityId: "20000000-0000-0000-0000-000000000010", externalId: "NV-REF-1049", outcome: "applied" },
  { id: "b2000000-0000-0000-0000-000000000024", entityType: "document", entityId: "20000000-0000-0000-0000-000000000011", externalId: "NV-REF-1050", outcome: "applied" },
  { id: "b2000000-0000-0000-0000-000000000025", entityType: "appointment-reference", entityId: "60000000-0000-0000-0000-000000000001", externalId: "NV-A-201", outcome: "applied" },
  { id: "b2000000-0000-0000-0000-000000000026", entityType: "appointment-reference", entityId: "60000000-0000-0000-0000-000000000002", externalId: "NV-A-202", outcome: "applied" },
];
for (const r of JOB4_RECORDS) {
  await createSyncRecord(r.id, JOB4, nvConnectionId, r.entityType, r.entityId, r.externalId, nvHash(r.externalId), r.outcome, null, T(10, 6));
}
await ensurePhase5Audit("sync.retried", "IntegrationSyncJob", JOB4, clinicFacility.id, adminId, { retriedFrom: JOB3, status: "succeeded" });
await ensurePhase5Audit("sync.succeeded", "IntegrationSyncJob", JOB4, clinicFacility.id, adminId, { status: "succeeded", applied: 8, updated: 0, duplicates: 0, failed: 0, processed: 8 });

// Job 5 — MGCR incremental sync, PARTIAL (F3 demo): 5 processed · 1
// failed (the malformed resident payload, plain-words reason).
await createSyncJob(JOB5, mgcrConnectionId, "Maple Grove Care Records (simulated)", "incremental", "partial", T(11, 0), T(11, 1), 5, 1, "1 of 5 records could not be applied — the rest were applied.", 1);
await createSyncRecord("b2000000-0000-0000-0000-000000000027", JOB5, mgcrConnectionId, "resident-reference", "70000000-0000-0000-0000-000000000001", "MG-R-301", mgHash("MG-R-301"), "updated", null, T(11, 1));
await createSyncRecord("b2000000-0000-0000-0000-000000000028", JOB5, mgcrConnectionId, "resident-reference", "70000000-0000-0000-0000-000000000002", "MG-R-302", mgHash("MG-R-302"), "updated", null, T(11, 1));
await createSyncRecord("b2000000-0000-0000-0000-000000000029", JOB5, mgcrConnectionId, "resident-reference", "70000000-0000-0000-0000-000000000003", "MG-R-303", mgHash("MG-R-303"), "updated", null, T(11, 1));
await createSyncRecord("b2000000-0000-0000-0000-000000000030", JOB5, mgcrConnectionId, "document", "20000000-0000-0000-0000-000000000012", "MG-S-20261207", mgHash("MG-S-20261207"), "duplicate", null, T(11, 1));
await createSyncRecord("b2000000-0000-0000-0000-000000000031", JOB5, mgcrConnectionId, "resident-reference", "70000000-0000-0000-0000-000000000004", "MG-R-304", mgHash("MG-R-304"), "failed", "The record could not be read — it was not in the expected format. No change was made for it.", T(11, 1));
await ensurePhase5Audit("sync.partial", "IntegrationSyncJob", JOB5, ltcFacility.id, adminId, { status: "partial", applied: 0, updated: 3, duplicates: 1, failed: 1, processed: 5 });

// Outbound updates: #1 acknowledged (full chain visible), #2
// pending approval (the approval-queue demo).
await db.integrationOutboundUpdate.upsert({
  where: { id: "b3000000-0000-0000-0000-000000000001" },
  update: {
    organizationId: orgId, facilityId: clinicFacility.id, connectionId: nvConnectionId,
    kind: "appointment-confirmation", targetType: "appointment-reference", targetId: "60000000-0000-0000-0000-000000000001",
    payloadSummary: { kind: "appointment-confirmation", targetType: "appointment-reference", targetId: "60000000-0000-0000-0000-000000000001", referenceNo: "REF-1042", specialist: "Dr. R. Patel — Cardiology", scheduledAt: new Date("2026-12-16T10:30:00-05:00").toISOString(), location: "Riverside Clinic — Cardiology" } as Prisma.InputJsonValue,
    status: "acknowledged", requestedById: adminId, requestedAt: new Date("2026-12-06T15:00:00-05:00"),
    approvedById: managerId, approvedAt: new Date("2026-12-06T15:05:00-05:00"),
    sentAt: new Date("2026-12-06T15:05:00-05:00"), acknowledgedAt: new Date("2026-12-06T15:06:00-05:00"), simulatorAckId: "SIM-ACK-1042",
  },
  create: {
    id: "b3000000-0000-0000-0000-000000000001",
    organizationId: orgId, facilityId: clinicFacility.id, connectionId: nvConnectionId,
    kind: "appointment-confirmation", targetType: "appointment-reference", targetId: "60000000-0000-0000-0000-000000000001",
    payloadSummary: { kind: "appointment-confirmation", targetType: "appointment-reference", targetId: "60000000-0000-0000-0000-000000000001", referenceNo: "REF-1042", specialist: "Dr. R. Patel — Cardiology", scheduledAt: new Date("2026-12-16T10:30:00-05:00").toISOString(), location: "Riverside Clinic — Cardiology" } as Prisma.InputJsonValue,
    status: "acknowledged", requestedById: adminId, requestedAt: new Date("2026-12-06T15:00:00-05:00"),
    approvedById: managerId, approvedAt: new Date("2026-12-06T15:05:00-05:00"),
    sentAt: new Date("2026-12-06T15:05:00-05:00"), acknowledgedAt: new Date("2026-12-06T15:06:00-05:00"), simulatorAckId: "SIM-ACK-1042",
  },
});
await db.integrationOutboundUpdate.upsert({
  where: { id: "b3000000-0000-0000-0000-000000000002" },
  update: {
    organizationId: orgId, facilityId: ltcFacility.id, connectionId: mgcrConnectionId,
    kind: "handover-summary", targetType: "handover", targetId: "90000000-0000-0000-0000-000000000001",
    payloadSummary: { kind: "handover-summary", targetType: "handover", targetId: "90000000-0000-0000-0000-000000000001", shiftDate: D("2026-12-06").toISOString(), outgoingShift: "day", boundaryAt: new Date("2026-12-06T19:00:00-05:00").toISOString() } as Prisma.InputJsonValue,
    status: "pending-approval", requestedById: managerId, requestedAt: new Date("2026-12-07T08:00:00-05:00"),
  },
  create: {
    id: "b3000000-0000-0000-0000-000000000002",
    organizationId: orgId, facilityId: ltcFacility.id, connectionId: mgcrConnectionId,
    kind: "handover-summary", targetType: "handover", targetId: "90000000-0000-0000-0000-000000000001",
    payloadSummary: { kind: "handover-summary", targetType: "handover", targetId: "90000000-0000-0000-0000-000000000001", shiftDate: D("2026-12-06").toISOString(), outgoingShift: "day", boundaryAt: new Date("2026-12-06T19:00:00-05:00").toISOString() } as Prisma.InputJsonValue,
    status: "pending-approval", requestedById: managerId, requestedAt: new Date("2026-12-07T08:00:00-05:00"),
  },
});
await ensurePhase5Audit("sync.outbound-requested", "IntegrationOutboundUpdate", "b3000000-0000-0000-0000-000000000001", clinicFacility.id, adminId, { kind: "appointment-confirmation", targetType: "appointment-reference", targetId: "60000000-0000-0000-0000-000000000001" });
await ensurePhase5Audit("sync.outbound-approved", "IntegrationOutboundUpdate", "b3000000-0000-0000-0000-000000000001", clinicFacility.id, managerId, { kind: "appointment-confirmation", targetType: "appointment-reference" });
await ensurePhase5Audit("sync.outbound-sent", "IntegrationOutboundUpdate", "b3000000-0000-0000-0000-000000000001", clinicFacility.id, managerId, { kind: "appointment-confirmation", targetType: "appointment-reference", targetId: "60000000-0000-0000-0000-000000000001" });
await ensurePhase5Audit("sync.outbound-acknowledged", "IntegrationOutboundUpdate", "b3000000-0000-0000-0000-000000000001", clinicFacility.id, managerId, { simulatorAckId: "SIM-ACK-1042" });
await ensurePhase5Audit("sync.outbound-requested", "IntegrationOutboundUpdate", "b3000000-0000-0000-0000-000000000002", ltcFacility.id, managerId, { kind: "handover-summary", targetType: "handover", targetId: "90000000-0000-0000-0000-000000000001" });

// Phase 5 notifications (pointer-only): failed job 3, partial job 5,
// and the outbound update awaiting approval. (The emergency-call
// notification is written in the voice section below.)
// D-4 (Dec 7 fix round): the shift-summary needs-review notification
// was written by processDocument on a fresh seed — but on a re-seed
// the document is already processed, the guard in createSyncDocument
// skips re-processing, and notifications were wiped at the top of the
// seed, so the row is written here when it is missing (same pattern
// as the doc3Notice row above). The reconcile total stays 16 either
// way. The row below is exactly what processDocument's notifyManagers
// writes for that document (warning to the LTC facility manager,
// pointer text, document link).
const shiftSummaryNotice = await db.notification.findFirst({
  where: { organizationId: orgId, targetEntityId: "20000000-0000-0000-0000-000000000012" },
});
const phase5NotificationRows: Prisma.NotificationCreateManyInput[] = [
  { organizationId: orgId, userId: managerId, kind: "warning", text: "A sync needs attention. Open Integrations to see it.", targetScreen: `/app/integrations/${nvConnectionId}`, targetEntityId: JOB3 },
  { organizationId: orgId, userId: managerId, kind: "warning", text: "A sync needs attention. Open Integrations to see it.", targetScreen: `/app/integrations/${mgcrConnectionId}`, targetEntityId: JOB5 },
  { organizationId: orgId, userId: adminId, kind: "action", text: "An outbound update is waiting for approval. Open Integrations to review it.", targetScreen: `/app/integrations/${mgcrConnectionId}`, targetEntityId: "b3000000-0000-0000-0000-000000000002" },
];
if (!shiftSummaryNotice) {
  phase5NotificationRows.push({ organizationId: orgId, userId: managerId, kind: "warning", text: "A document needs review before it can be filed. Open Documents to see it.", targetScreen: "/app/documents/20000000-0000-0000-0000-000000000012", targetEntityId: "20000000-0000-0000-0000-000000000012" });
}
await db.notification.createMany({
  data: phase5NotificationRows,
});

// ---- Voice agents + numbers (synthetic, provider simulated) ----
const VOICE_AGENTS: { id: string; name: string; purpose: string; facilityId: string; number: string }[] = [
  { id: "c1000000-0000-0000-0000-000000000001", name: "Riverside Front Desk (simulated)", purpose: "clinic_inbound", facilityId: clinicFacility.id, number: "+1-416-555-0101" },
  { id: "c1000000-0000-0000-0000-000000000002", name: "Maple Grove Care Line (simulated)", purpose: "ltc_staff", facilityId: ltcFacility.id, number: "+1-416-555-0102" },
  { id: "c1000000-0000-0000-0000-000000000003", name: "Callback Desk (simulated)", purpose: "outbound_qualification", facilityId: clinicFacility.id, number: "+1-416-555-0103" },
];
for (const a of VOICE_AGENTS) {
  await db.voiceAgent.upsert({
    where: { id: a.id },
    update: { organizationId: orgId, facilityId: a.facilityId, name: a.name, purpose: a.purpose, providerId: "simulated", language: "en", promptVersion: "1", disclosureScriptVersion: "1", guardrails: { clinicalBoundary: "Administrative only — never diagnose, prescribe, triage, or change clinical records." } as Prisma.InputJsonValue, status: "active" },
    create: { id: a.id, organizationId: orgId, facilityId: a.facilityId, name: a.name, purpose: a.purpose, providerId: "simulated", language: "en", promptVersion: "1", disclosureScriptVersion: "1", guardrails: { clinicalBoundary: "Administrative only — never diagnose, prescribe, triage, or change clinical records." } as Prisma.InputJsonValue, status: "active" },
  });
  await db.voicePhoneNumber.upsert({
    where: { id: `c1100000-0000-0000-0000-00000000000${a.id.slice(-1)}` },
    update: { organizationId: orgId, facilityId: a.facilityId, providerId: "simulated", e164Number: a.number, numberType: "local", purpose: a.purpose, voiceAgentId: a.id, status: "active" },
    create: { id: `c1100000-0000-0000-0000-00000000000${a.id.slice(-1)}`, organizationId: orgId, facilityId: a.facilityId, providerId: "simulated", e164Number: a.number, numberType: "local", purpose: a.purpose, voiceAgentId: a.id, status: "active" },
  });
}
const agentIdFor = (purpose: string) => VOICE_AGENTS.find((a) => a.purpose === purpose)!.id;
const numberIdFor = (purpose: string) => `c1100000-0000-0000-0000-00000000000${VOICE_AGENTS.find((a) => a.purpose === purpose)!.id.slice(-1)}`;

// Voice tasks (never deleted — upserted by stable id, same pattern
// as every seeded task, with history + audit backfill).
async function upsertVoiceTask(spec: { id: string; title: string; description: string; facilityId: string; assigneeId: string | null; priority: string; module: string; dueAt: Date | null; relatedEntityId: string }): Promise<void> {
  const existing = await db.task.findUnique({ where: { id: spec.id } });
  const data = {
    organizationId: orgId, facilityId: spec.facilityId, title: spec.title, description: spec.description,
    status: "open", priority: spec.priority, module: spec.module, dueAt: spec.dueAt,
    assigneeId: spec.assigneeId, createdById: adminId, originShift: "Day 2026-12-07",
    relatedEntityType: "voice-call", relatedEntityId: spec.relatedEntityId,
  };
  if (existing) {
    await db.task.update({ where: { id: spec.id }, data });
  } else {
    await db.task.create({ data: { id: spec.id, ...data } });
    await db.taskEvent.create({ data: { taskId: spec.id, organizationId: orgId, actorId: adminId, type: "created", detail: null } });
  }
  const already = await db.auditEvent.findFirst({ where: { organizationId: orgId, entityType: "Task", entityId: spec.id, action: "task.created" }, select: { id: true } });
  if (!already) {
    await writeAuditEvent(db, { organizationId: orgId, facilityId: spec.facilityId, actorId: adminId, action: "task.created", entityType: "Task", entityId: spec.id, after: { title: spec.title, priority: spec.priority } });
  }
}

// Seven voice calls. Drafts are extracted with the same deterministic
// rules the live service uses, so the seeded drafts match what a
// live run of the same scenario produces.
const VOICE_CALL_SEEDS: {
  id: string; scenarioId: string; providerCallId: string; startedAt: Date; durationSeconds: number;
  status: string; disposition: string; actorId: string; reviewDecision: string | null; reviewedAt: Date | null;
  task: { id: string; title: string; description: string; assigneeId: string | null; priority: string; dueAt: Date | null; actionType: string } | null;
}[] = [
  {
    id: "c2000000-0000-0000-0000-000000000001", scenarioId: "clinic-inbound-new-patient", providerCallId: "SIM-CALL-SEED-001",
    startedAt: T(10, 5), durationSeconds: 90, status: "completed",
    disposition: "new patient enquiry — follow-up task created after review", actorId: adminId,
    reviewDecision: "confirmed", reviewedAt: T(10, 20),
    task: { id: "10000000-0000-0000-0000-000000000022", title: "Follow up — Priya Sharma (simulated) (new_patient_enquiry)", description: "Call the caller back to confirm registration and book the first appointment. Caller said: Hi, my name is Priya Sharma. I'm a new patient and I'd like to enquire about registering with the clinic.", assigneeId: receptionId, priority: "medium", dueAt: null, actionType: "create_task" },
  },
  {
    id: "c2000000-0000-0000-0000-000000000002", scenarioId: "ltc-staff-message", providerCallId: "SIM-CALL-SEED-002",
    startedAt: T(9, 15), durationSeconds: 20, status: "in_progress",
    disposition: "staff voice message — draft waiting for review", actorId: carestaffId,
    reviewDecision: null, reviewedAt: null, task: null,
  },
  {
    id: "c2000000-0000-0000-0000-000000000003", scenarioId: "outbound-callback-answered", providerCallId: "SIM-CALL-SEED-003",
    startedAt: T(10, 40), durationSeconds: 45, status: "completed",
    disposition: "callback answered — appointment confirmed", actorId: adminId,
    reviewDecision: "confirmed", reviewedAt: T(11, 0),
    task: { id: "10000000-0000-0000-0000-000000000023", title: "Follow up — Margaret Ellis (simulated) (appointment_confirmation)", description: "Record the confirmation and file the appointment. Caller said: Yes, hello. December 16 at 10:30 — yes, I can make that.", assigneeId: receptionId, priority: "medium", dueAt: null, actionType: "create_task" },
  },
  {
    id: "c2000000-0000-0000-0000-000000000004", scenarioId: "inbound-voicemail", providerCallId: "SIM-CALL-SEED-004",
    startedAt: T(11, 5), durationSeconds: 15, status: "voicemail",
    disposition: "missed call — voicemail, callback task created", actorId: adminId,
    reviewDecision: null, reviewedAt: null,
    task: { id: "10000000-0000-0000-0000-000000000024", title: "Call back George Aldis (simulated)", description: "Missed call — voicemail, callback task created. The call ended as voicemail (simulated).", assigneeId: receptionId, priority: "medium", dueAt: D("2026-12-08"), actionType: "schedule_callback" },
  },
  {
    id: "c2000000-0000-0000-0000-000000000005", scenarioId: "inbound-interrupted", providerCallId: "SIM-CALL-SEED-005",
    startedAt: T(11, 30), durationSeconds: 30, status: "interrupted",
    disposition: "call dropped mid-conversation — callback task created", actorId: adminId,
    reviewDecision: null, reviewedAt: null,
    task: { id: "10000000-0000-0000-0000-000000000025", title: "Call back Nadia Ferreira (simulated)", description: "Call dropped mid-conversation — callback task created. The call ended as interrupted (simulated).", assigneeId: receptionId, priority: "medium", dueAt: D("2026-12-08"), actionType: "schedule_callback" },
  },
  {
    id: "c2000000-0000-0000-0000-000000000006", scenarioId: "inbound-consent-refused", providerCallId: "SIM-CALL-SEED-006",
    startedAt: T(12, 0), durationSeconds: 0, status: "transferred",
    disposition: "consent refused — transferred to a person, no transcript retained", actorId: adminId,
    reviewDecision: null, reviewedAt: null, task: null,
  },
  {
    id: "c2000000-0000-0000-0000-000000000007", scenarioId: "inbound-emergency", providerCallId: "SIM-CALL-SEED-007",
    startedAt: T(12, 15), durationSeconds: 45, status: "transferred",
    disposition: "emergency phrase — warm transfer to the emergency contact", actorId: adminId,
    reviewDecision: null, reviewedAt: null,
    task: { id: "10000000-0000-0000-0000-000000000026", title: "Review the emergency call — Aisha Bello (simulated)", description: "The caller said \"I can't breathe\". The call was warm-transferred to the on-call supervisor. Review it now — do not wait.", assigneeId: managerId, priority: "urgent", dueAt: T(12, 15), actionType: "create_task" },
  },
];
for (const spec of VOICE_CALL_SEEDS) {
  const scenario = VOICE_SCENARIOS[spec.scenarioId];
  const facilityId = scenario.agentPurpose === "ltc_staff" ? ltcFacility.id : clinicFacility.id;
  const draft = scenario.retainTranscript ? extractDraftFromTurns(scenario.turns, scenario.callerName) : null;
  await db.voiceCall.create({
    data: {
      id: spec.id, organizationId: orgId, facilityId,
      providerId: "simulated", providerCallId: spec.providerCallId,
      voiceAgentId: agentIdFor(scenario.agentPurpose), phoneNumberId: numberIdFor(scenario.agentPurpose),
      direction: scenario.direction, callerNumber: scenario.callerNumber, callerName: scenario.callerName,
      status: spec.status, startedAt: spec.startedAt,
      endedAt: new Date(spec.startedAt.getTime() + spec.durationSeconds * 1000),
      durationSeconds: spec.durationSeconds, disposition: spec.disposition,
      transcriptionStatus: scenario.retainTranscript ? "completed" : "refused",
      idempotencyKey: `${spec.providerCallId}:call`, simulated: true,
    },
  });
  for (const [type, value] of Object.entries(scenario.consents)) {
    await db.voiceConsent.create({
      data: {
        organizationId: orgId, facilityId, voiceCallId: spec.id, consentType: type, value,
        method: "verbal", disclosureVersion: "1",
        evidence: value === "refused" ? "Caller declined recording (scripted scenario) — offered a person instead." : "Disclosure played at the start of the call (scripted scenario).",
        recordedBy: "simulated-agent",
      },
    });
  }
  if (scenario.retainTranscript) {
    for (const [idx, turn] of scenario.turns.entries()) {
      await db.voiceTranscript.create({
        data: {
          organizationId: orgId, facilityId, voiceCallId: spec.id, turnIndex: idx, speaker: turn.speaker,
          text: turn.text, language: "en", confidence: turn.confidence,
          startedAt: new Date(spec.startedAt.getTime() + idx * 15000),
          endedAt: new Date(spec.startedAt.getTime() + (idx + 1) * 15000),
        },
      });
    }
  }
  if (draft) {
    for (const f of draft.fields) {
      await db.voiceExtractedData.create({
        data: {
          organizationId: orgId, facilityId, voiceCallId: spec.id, fieldName: f.fieldName,
          fieldValue: f.value, confidence: f.confidence, sourceTurnRef: f.sourceTurnRef,
          extractionVersion: "1", modelUsed: "healthos-voice-rules-1",
          status: spec.reviewDecision === "confirmed" ? "verified" : "extracted",
        },
      });
    }
    await db.voiceCallOutcome.create({
      data: {
        organizationId: orgId, facilityId, voiceCallId: spec.id, intent: draft.intent,
        disposition: spec.disposition, summary: draft.summary as unknown as Prisma.InputJsonValue,
        nextAction: draft.summary.actionStillNeeded,
        reviewedById: spec.reviewDecision ? managerId : null,
        reviewDecision: spec.reviewDecision, reviewedAt: spec.reviewedAt,
      },
    });
  }
  if (scenario.retainTranscript) {
    await db.voiceRecording.create({
      data: {
        organizationId: orgId, facilityId, voiceCallId: spec.id,
        storageReference: `simulated://tone/${spec.providerCallId}`,
        durationSeconds: spec.durationSeconds, mimeType: "audio/x-simulated-tone",
        retentionUntil: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      },
    });
  }
  await db.voiceProviderEvent.create({
    data: {
      organizationId: orgId, facilityId, providerId: "simulated",
      providerEventId: `${spec.providerCallId}:started`, voiceCallId: spec.id, eventType: "call.started",
      rawPayload: { providerCallId: spec.providerCallId, scenarioId: spec.scenarioId, direction: scenario.direction } as Prisma.InputJsonValue,
      processedAt: spec.startedAt, processingStatus: "processed",
    },
  });
  await ensurePhase5Audit("voice.call-started", "VoiceCall", spec.id, facilityId, spec.actorId, { scenarioId: spec.scenarioId, direction: scenario.direction, providerCallId: spec.providerCallId, simulated: true });
  await ensurePhase5Audit("voice.consent-recorded", "VoiceCall", spec.id, facilityId, spec.actorId, { disclosureVersion: "1", consents: scenario.consents });
  if (draft) {
    await ensurePhase5Audit("voice.extraction-drafted", "VoiceCall", spec.id, facilityId, spec.actorId, { intent: draft.intent, intentConfidence: draft.intentConfidence, modelUsed: "healthos-voice-rules-1" });
  }
  if (spec.reviewDecision === "confirmed") {
    await ensurePhase5Audit("voice.review-confirmed", "VoiceCall", spec.id, facilityId, managerId, { decision: "confirmed", taskId: spec.task!.id });
  }
  if (spec.scenarioId === "inbound-consent-refused") {
    // B-3: the transfer briefing, in the same shape the live
    // transfer service writes — without it the detail page never
    // renders the "Transfer — briefing" card. No transcript was
    // retained for this call (consent refused), so the briefing
    // carries no transcript or extracted fields.
    await ensurePhase5Audit("voice.transfer", "VoiceCall", spec.id, facilityId, spec.actorId, { transferType: "warm", target: "Front desk (simulated human)", reason: "consent refused", briefing: { caller: scenario.callerName, reason: "consent refused", transcriptSoFar: [], extractedFields: {}, facility: scenario.agentPurpose === "ltc_staff" ? "Maple Grove LTC" : "Riverside Clinic" } });
  }
  if (spec.scenarioId === "inbound-emergency") {
    await ensurePhase5Audit("voice.emergency-detected", "VoiceCall", spec.id, facilityId, spec.actorId, { phrase: "I can't breathe", guidance: "If this is an emergency, call 911", transferType: "warm", target: "On-call supervisor (simulated emergency contact)" });
    // B-3: same briefing shape as the live emergency transfer
    // (voice.ts) — the detail page reads it from here.
    await ensurePhase5Audit("voice.transfer", "VoiceCall", spec.id, facilityId, spec.actorId, { transferType: "warm", target: "On-call supervisor (simulated emergency contact)", reason: "emergency phrase", briefing: { caller: scenario.callerName, reason: draft?.summary.reason ?? "emergency phrase", transcriptSoFar: scenario.turns.map((t) => `${t.speaker}: ${t.text.slice(0, 160)}`), extractedFields: Object.fromEntries((draft?.fields ?? []).map((f) => [f.fieldName, f.value])), facility: scenario.agentPurpose === "ltc_staff" ? "Maple Grove LTC" : "Riverside Clinic" } });
    await db.notification.create({
      data: { organizationId: orgId, userId: managerId, kind: "warning", text: "An emergency call needs your review right now. Open Voice to see it.", targetScreen: `/app/voice/calls/${spec.id}`, targetEntityId: spec.id },
    });
  }
  if (spec.task) {
    await upsertVoiceTask({
      id: spec.task.id, title: spec.task.title, description: spec.task.description,
      facilityId, assigneeId: spec.task.assigneeId, priority: spec.task.priority,
      module: facilityId === ltcFacility.id ? "ltc" : "clinic", dueAt: spec.task.dueAt, relatedEntityId: spec.id,
    });
    await db.voiceActionLink.create({
      data: {
        organizationId: orgId, facilityId, voiceCallId: spec.id, actionType: spec.task.actionType,
        targetType: "task", targetId: spec.task.id, idempotencyKey: `${spec.id}:${spec.task.actionType}`, status: "done",
      },
    });
  }
}
// Scenario 8 in the spec table — the duplicate webhook delivery of
// call 1's events: the second delivery is stored as a `duplicate`
// provider event (its raw payload names the original event id) and
// is acknowledged and ignored. No second call row exists.
await db.voiceProviderEvent.create({
  data: {
    organizationId: orgId, facilityId: clinicFacility.id, providerId: "simulated",
    providerEventId: "SIM-CALL-SEED-001:started:delivery-2", voiceCallId: "c2000000-0000-0000-0000-000000000001",
    eventType: "call.started",
    rawPayload: { originalProviderEventId: "SIM-CALL-SEED-001:started", note: "Duplicate delivery — acknowledged and ignored." } as Prisma.InputJsonValue,
    receivedAt: T(10, 6), processedAt: T(10, 6), processingStatus: "duplicate", error: "Duplicate delivery — acknowledged and ignored.",
  },
});
await ensurePhase5Audit("voice.webhook-duplicate", "VoiceCall", "c2000000-0000-0000-0000-000000000001", clinicFacility.id, adminId, { providerEventId: "SIM-CALL-SEED-001:started", eventType: "call.started" });

  // Seed audit event (the load itself is audited; old ones accumulate).
  await writeAuditEvent(db, {
    organizationId: org.id,
    actorId: users["admin@maple-grove.demo"].id,
    action: "seed.load",
    entityType: "Organization",
    entityId: org.id,
    after: { org: DEMO_ORG, users: DEMO_USERS.length },
  });

  // ---- Self-check ----
  const counts = {
    orgs: await db.organization.count({ where: { id: org.id } }),
    facilities: await db.facility.count({ where: { organizationId: org.id } }),
    locations: await db.location.count({ where: { organizationId: org.id } }),
    departments: await db.department.count({ where: { organizationId: org.id } }),
    users: await db.user.count({ where: { organizationId: org.id } }),
    roles: await db.role.count({ where: { organizationId: org.id } }),
    permissions: await db.permission.count({ where: { role: { organizationId: org.id } } }),
    tasks: await db.task.count({ where: { organizationId: org.id } }),
    taskEvents: await db.taskEvent.count({ where: { organizationId: org.id } }),
    notifications: await db.notification.count({ where: { organizationId: org.id } }),
    templates: await db.workflowTemplate.count({ where: { organizationId: org.id } }),
    communications: await db.communicationEvent.count({ where: { organizationId: org.id } }),
    documents: await db.document.count({ where: { organizationId: org.id } }),
    aiJobs: await db.aiProcessingJob.count({ where: { organizationId: org.id } }),
    workflowInstances: await db.workflowInstance.count({ where: { organizationId: org.id } }),
    referrals: await db.clinicReferral.count({ where: { organizationId: org.id } }),
    followUps: await db.referralFollowUp.count({ where: { organizationId: org.id } }),
    appointments: await db.clinicAppointmentReference.count({ where: { organizationId: org.id } }),
    observations: await db.ltcObservation.count({ where: { organizationId: org.id } }),
    handovers: await db.ltcShiftHandover.count({ where: { organizationId: org.id } }),
    residents: await db.ltcResidentReference.count({ where: { organizationId: org.id } }),
    connectors: await db.integrationConnection.count({ where: { organizationId: org.id } }),
    syncJobs: await db.integrationSyncJob.count({ where: { organizationId: org.id } }),
    syncRecords: await db.integrationSyncRecord.count({ where: { organizationId: org.id } }),
    outboundUpdates: await db.integrationOutboundUpdate.count({ where: { organizationId: org.id } }),
    voiceAgents: await db.voiceAgent.count({ where: { organizationId: org.id } }),
    voiceNumbers: await db.voicePhoneNumber.count({ where: { organizationId: org.id } }),
    voiceCalls: await db.voiceCall.count({ where: { organizationId: org.id } }),
    voiceActionLinks: await db.voiceActionLink.count({ where: { organizationId: org.id } }),
  };
  const chain = await verifyAuditChain(db, org.id);
  const expected = { orgs: 1, facilities: 2, locations: 4, departments: 4, users: 7, roles: 6, tasks: 26, taskEvents: 47, notifications: 16, templates: 2, communications: 4, documents: 12, aiJobs: 24, workflowInstances: 14, referrals: 5, followUps: 5, appointments: 2, observations: 6, handovers: 3, residents: 4, connectors: 2, syncJobs: 5, syncRecords: 31, outboundUpdates: 2, voiceAgents: 3, voiceNumbers: 3, voiceCalls: 7, voiceActionLinks: 5 };
  // Tasks / task events are ">=" not "===": the seed never deletes
  // tasks, so a user-created task (e.g. the live-UAT "UAT check Phase
  // 2" task on hosted) survives the re-seed and adds its own rows.
  // The same holds for workflow instances, documents, AI jobs and
  // templates (D-NEW1, Dec 7 fix round): the seed never deletes an
  // instance or a document — a manager starting a second instance or
  // a user uploading a document is routine, intended use — and a
  // user-uploaded document brings its own AI jobs, while a template
  // can be added through the app. Those counts are therefore ">="
  // too. Everything else must match exactly — the seed owns that
  // surface.
  const ok =
    counts.orgs === expected.orgs &&
    counts.facilities === expected.facilities &&
    counts.locations === expected.locations &&
    counts.departments === expected.departments &&
    counts.users === expected.users &&
    counts.roles === expected.roles &&
    counts.tasks >= expected.tasks &&
    counts.taskEvents >= expected.taskEvents &&
    counts.notifications === expected.notifications &&
    counts.templates >= expected.templates &&
    counts.communications === expected.communications &&
    counts.documents >= expected.documents &&
    counts.aiJobs >= expected.aiJobs &&
    counts.workflowInstances >= expected.workflowInstances &&
    counts.referrals === expected.referrals &&
    counts.followUps === expected.followUps &&
    counts.appointments === expected.appointments &&
    counts.observations === expected.observations &&
    counts.handovers === expected.handovers &&
    counts.residents === expected.residents &&
    counts.connectors === expected.connectors &&
    counts.syncJobs === expected.syncJobs &&
    counts.syncRecords === expected.syncRecords &&
    counts.outboundUpdates === expected.outboundUpdates &&
    counts.voiceAgents === expected.voiceAgents &&
    counts.voiceNumbers === expected.voiceNumbers &&
    counts.voiceCalls === expected.voiceCalls &&
    counts.voiceActionLinks === expected.voiceActionLinks &&
    chain.ok;
  const line = `Seed reconciles: ${counts.orgs} org · ${counts.facilities} facilities · ${counts.locations} locations · ${counts.departments} departments · ${counts.users} users · ${counts.roles} roles (${counts.permissions} permissions) · ${counts.tasks} tasks (${counts.taskEvents} history events) · ${counts.notifications} notifications · ${counts.templates} workflow templates · ${counts.communications} communication events · ${counts.documents} documents (${counts.aiJobs} AI jobs) · ${counts.workflowInstances} workflow ${counts.workflowInstances === 1 ? "instance" : "instances"} · ${counts.referrals} referrals (${counts.followUps} follow-ups, ${counts.appointments} appointments) · ${counts.observations} observations · ${counts.handovers} handovers · ${counts.residents} residents · ${counts.connectors} connectors · ${counts.syncJobs} sync jobs (${counts.syncRecords} sync records) · ${counts.outboundUpdates} outbound updates · ${counts.voiceAgents} voice agents · ${counts.voiceNumbers} voice numbers · ${counts.voiceCalls} voice calls (${counts.voiceActionLinks} action links) · audit chain ${chain.ok ? `OK (${chain.checked} events)` : "BROKEN"}.`;
  console.log(line);
  if (!ok) {
    console.error("Seed self-check FAILED — counts do not match the expected demo tenant.");
    process.exit(1);
  }
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await db.$disconnect();
  });
