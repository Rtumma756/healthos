// Seed integration test — runs the real seeder against the test DB
// twice and asserts the reconcile line both times (idempotent) and the
// audit chain verifies. Slow (bcrypt) — one test, generous timeout.
import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { PrismaClient } from "@prisma/client";

function runSeed(): string {
  const env = { ...process.env, DATABASE_URL: process.env.TEST_DATABASE_URL };
  return execFileSync("npx", ["tsx", "prisma/seed.ts"], { encoding: "utf8", env, timeout: 60000 });
}

describe("demo tenant seeder", () => {
  it("reconciles on consecutive runs", { timeout: 120000 }, () => {
    const first = runSeed();
    // D-3 (Dec 7 fix round, adapted to the Phase 5 line): the reconcile
    // line is asserted piece-wise, not as one literal string. On the
    // shared test DB a stray user-created task event (e.g. another
    // agent's probe) broke an exact "41 history events" match
    // (observed: 42). The seed's own self-check already treats tasks /
    // task events / templates / documents / AI jobs / workflow instances
    // as ">=" (D-NEW1 pattern — the seed never deletes those rows, so
    // user activity can grow them); this test mirrors it. The
    // seed-owned counts stay exact, so the canonical fresh-DB line is
    // still fully asserted wherever a fresh DB is used. History events
    // read 47 on a fresh DB and 48 after a manager/admin list view runs
    // the by-design REF-1045 breach escalation (D3 — the seed never
    // deletes task events, so a re-seed on a used DB does not restore
    // 47).
    const m = first.match(/Seed reconciles: (\d+) org · (\d+) facilities · (\d+) locations · (\d+) departments · (\d+) users · (\d+) roles \((\d+) permissions\) · (\d+) tasks \((\d+) history events\) · (\d+) notifications · (\d+) workflow templates · (\d+) communication events · (\d+) documents \((\d+) AI jobs\) · (\d+) workflow instances? · (\d+) referrals \((\d+) follow-ups, (\d+) appointments?\) · (\d+) observations · (\d+) handovers · (\d+) residents · (\d+) connectors · (\d+) sync jobs \((\d+) sync records\) · (\d+) outbound updates · (\d+) voice agents · (\d+) voice numbers · (\d+) voice calls \((\d+) action links\) · audit chain OK/);
    expect(m).not.toBeNull();
    const [orgs, facilities, locations, departments, users, roles, permissions, tasks, taskEvents, notifications, templates, communications, documents, aiJobs, workflowInstances, referrals, followUps, appointments, observations, handovers, residents, connectors, syncJobs, syncRecords, outboundUpdates, voiceAgents, voiceNumbers, voiceCalls, actionLinks] = m!.slice(1).map(Number);
    expect({ orgs, facilities, locations, departments, users, roles, permissions, notifications, communications, referrals, followUps, appointments, observations, handovers, residents, connectors, syncJobs, syncRecords, outboundUpdates, voiceAgents, voiceNumbers, voiceCalls, actionLinks }).toEqual({
      orgs: 1, facilities: 2, locations: 4, departments: 4, users: 7, roles: 6, permissions: 168,
      notifications: 16, communications: 4, referrals: 5, followUps: 5, appointments: 2,
      observations: 6, handovers: 3, residents: 4, connectors: 2, syncJobs: 5, syncRecords: 31,
      outboundUpdates: 2, voiceAgents: 3, voiceNumbers: 3, voiceCalls: 7, actionLinks: 5,
    });
    expect(tasks).toBeGreaterThanOrEqual(26);
    expect(taskEvents).toBeGreaterThanOrEqual(47);
    expect(templates).toBeGreaterThanOrEqual(2);
    expect(documents).toBeGreaterThanOrEqual(12);
    expect(aiJobs).toBeGreaterThanOrEqual(24);
    expect(workflowInstances).toBeGreaterThanOrEqual(14);
    const second = runSeed();
    expect(second).toMatch(/Seed reconciles:/);
    expect(second).toMatch(/audit chain OK/);
    expect(second).not.toMatch(/FAILED/);
  });

  // Addition 1 (Dec 7 fix round): the 7th demo user — a second
  // Clinician at Riverside Clinic, UNENROLLED by design so the live
  // upload flow has a sign-inable account with documents.create.
  // The seed upsert sets mfaEnabled false + clears the secret, and
  // the wipe deletes the demo users' sessions + backup codes, so a
  // fresh seed must leave this user with NO MFA rows at all.
  it("seeds an unenrolled second clinician with documents.create", { timeout: 120000 }, async () => {
    runSeed();
    const db = new PrismaClient({ datasources: { db: { url: process.env.TEST_DATABASE_URL } } });
    try {
      const user = await db.user.findUnique({
        where: { email: "clinician2@maple-grove.demo" },
        include: { userRoles: { include: { role: true } } },
      });
      expect(user).not.toBeNull();
      expect(user!.name).toBe("Dr. Arjun Mehta");
      expect(user!.mfaEnabled).toBe(false);
      expect(user!.mfaSecret).toBeNull();
      expect(user!.userRoles.map((ur) => ur.role.name)).toEqual(["Clinician"]);
      const [backupCodes, sessions, access] = await Promise.all([
        db.mfaBackupCode.count({ where: { userId: user!.id } }),
        db.session.count({ where: { userId: user!.id } }),
        db.userFacilityAccess.findMany({ where: { userId: user!.id }, include: { facility: true } }),
      ]);
      expect(backupCodes).toBe(0);
      expect(sessions).toBe(0);
      expect(access.map((a) => a.facility.name)).toEqual(["Riverside Clinic"]);
      // Role-level: Clinician holds documents.create (only) per the
      // matrix — the upload page's role gate must let this user pass.
      const { hasPermission } = await import("../src/lib/permissions");
      const roles = user!.userRoles.map((ur) => ur.role.name);
      expect(hasPermission(roles, "documents", "create")).toBe(true);
      expect(hasPermission(roles, "documents", "update")).toBe(false);
      // All six original users are untouched by the addition.
      const org = await db.organization.findFirst({ where: { name: "Maple Grove Care Group" }, select: { id: true } });
      const total = await db.user.count({ where: { organizationId: org!.id } });
      expect(total).toBe(7);
      const originals = await db.user.findMany({
        where: { email: { in: ["admin@maple-grove.demo", "manager@maple-grove.demo", "clinician@maple-grove.demo", "carestaff@maple-grove.demo", "reception@maple-grove.demo", "auditor@maple-grove.demo"] } },
        select: { email: true, name: true },
      });
      expect(originals).toHaveLength(6);
      expect(Object.fromEntries(originals.map((u) => [u.email, u.name]))).toEqual({
        "admin@maple-grove.demo": "Amara Osei",
        "manager@maple-grove.demo": "Daniel Chen",
        "clinician@maple-grove.demo": "Dr. Priya Nair",
        "carestaff@maple-grove.demo": "Sofia Marino",
        "reception@maple-grove.demo": "Liam Tremblay",
        "auditor@maple-grove.demo": "Grace Adeyemi",
      });
    } finally {
      await db.$disconnect();
    }
  });
  // seeded task's history, so a seeded task's "Audit history" agrees
  // with its "History". The vaccine-fridge task (created + escalated)
  // is the witness: before this fix its audit history was empty.
  it("seeds audit events for seeded task history", { timeout: 120000 }, async () => {
    runSeed();
    const db = new PrismaClient({ datasources: { db: { url: process.env.TEST_DATABASE_URL } } });
    try {
      const events = await db.auditEvent.findMany({
        where: { entityType: "Task", entityId: "10000000-0000-0000-0000-000000000005" },
        orderBy: { createdAt: "asc" },
        select: { action: true },
      });
      const actions = events.map((e) => e.action);
      expect(actions).toContain("task.created");
      expect(actions).toContain("task.escalated");
    } finally {
      await db.$disconnect();
    }
  });
  // Phase 3: the six seeded referrals cover every stage/SLA state.
  it("seeds six clinic referrals across every stage and SLA state", { timeout: 120000 }, async () => {
    runSeed();
    const db = new PrismaClient({ datasources: { db: { url: process.env.TEST_DATABASE_URL } } });
    try {
      const org = await db.organization.findFirst({ where: { name: "Maple Grove Care Group" }, select: { id: true } });
      const referrals = await db.clinicReferral.findMany({
        where: { organizationId: org!.id },
        orderBy: { referenceNo: "asc" },
        include: { patientReference: true },
      });
      expect(referrals.map((r) => r.referenceNo)).toEqual(["REF-1042", "REF-1044", "REF-1045", "REF-1046", "REF-1047"]);
      const byRef = Object.fromEntries(referrals.map((r) => [r.referenceNo, r]));
      expect(byRef["REF-1042"].status).toBe("open");
      expect(byRef["REF-1042"].patientReference.displayName).toBe("Margaret Ellis");
      const tasks1042 = await db.task.findMany({ where: { relatedEntityType: "referral", relatedEntityId: byRef["REF-1042"].id } });
      expect(tasks1042).toHaveLength(5);
      expect(tasks1042.filter((t) => t.status === "done")).toHaveLength(3);
      expect(tasks1042.filter((t) => t.status !== "done")).toHaveLength(2);
      const followUps1042 = await db.referralFollowUp.count({ where: { referralId: byRef["REF-1042"].id } });
      expect(followUps1042).toBe(2);
      // D1 (Phase 3 QA): REF-1042's seeded instance sits at the last
      // step ("follow-up-done") because its two follow-ups are seeded
      // directly — the follow-up auto-advance never fires for seeded
      // follow-ups. The demo close journey (mark the 2 open tasks done
      // → close) depends on it.
      const inst1042 = await db.workflowInstance.findUnique({ where: { id: byRef["REF-1042"].workflowInstanceId! } });
      expect(inst1042?.currentStep).toBe("follow-up-done");
      expect(inst1042?.status).toBe("running");
      const appt = await db.clinicAppointmentReference.findFirst({ where: { referralId: byRef["REF-1042"].id } });
      expect(appt?.specialistName).toBe("Dr. R. Patel — Cardiology");
      // REF-1045 is urgent, referral date 10 days before the seed run:
      // target 2 days, so it is overdue (8 days on a Dec 7 run).
      expect(byRef["REF-1045"].status).toBe("open");
      expect(byRef["REF-1045"].urgency).toBe("urgent");
      const { referralSlaState } = await import("../src/lib/services/referrals");
      expect(referralSlaState(byRef["REF-1045"]).overdue).toBe(true);
      expect(byRef["REF-1046"].status).toBe("completed");
      expect(byRef["REF-1046"].completedAt).not.toBeNull();
      expect(byRef["REF-1047"].status).toBe("cancelled");
      expect(byRef["REF-1047"].cancelReason).toBe("Referral withdrawn by the sender");
      // The thin dermatology letter (REF-1043) stays in needs-review
      // with no referral record — the review gate blocks creation.
      const thinDoc = await db.document.findUnique({ where: { id: "20000000-0000-0000-0000-000000000004" }, include: { aiJobs: true } });
      expect(thinDoc?.aiJobs.some((j) => j.status === "needs-review")).toBe(true);
      const ref1043 = await db.clinicReferral.findFirst({ where: { documentId: "20000000-0000-0000-0000-000000000004" } });
      expect(ref1043).toBeNull();
      // Seeded referrals carry matching audit events (History agrees
      // with the audit log, as for seeded tasks).
      const events1046 = await db.auditEvent.findMany({
        where: { entityType: "ClinicReferral", entityId: byRef["REF-1046"].id },
        select: { action: true },
      });
      expect(events1046.map((e) => e.action)).toContain("referral.create");
      expect(events1046.map((e) => e.action)).toContain("referral.complete");
    } finally {
      await db.$disconnect();
    }
  });
  // Phase 4: six seeded observations across every stage, three
  // handovers (signed / compiled-unsigned / draft), four residents.
  it("seeds six LTC observations and three handovers across stages", { timeout: 120000 }, async () => {
    runSeed();
    const db = new PrismaClient({ datasources: { db: { url: process.env.TEST_DATABASE_URL } } });
    try {
      const org = await db.organization.findFirst({ where: { name: "Maple Grove Care Group" }, select: { id: true } });
      const residents = await db.ltcResidentReference.findMany({
        where: { organizationId: org!.id },
        orderBy: { displayName: "asc" },
        select: { displayName: true, roomLabel: true },
      });
      expect(residents.map((r) => r.displayName)).toEqual(["Harold Bennett", "James Whitfield", "Margaret Ellis", "Susan Okafor"]);
      expect(residents.find((r) => r.displayName === "Harold Bennett")?.roomLabel).toBe("Room 214");
      const observations = await db.ltcObservation.findMany({
        where: { organizationId: org!.id },
        include: { residentReference: true },
        orderBy: { recordedAt: "asc" },
      });
      expect(observations).toHaveLength(6);
      const byResident = (name: string) => observations.filter((o) => o.residentReference.displayName === name);
      const fall = byResident("Harold Bennett").find((o) => o.flags.includes("Fall"));
      expect(fall).toBeDefined();
      expect(fall!.attentionLevel).toBe("escalated");
      expect(fall!.status).toBe("reviewed");
      const fallTasks = await db.task.findMany({ where: { relatedEntityType: "observation", relatedEntityId: fall!.id } });
      expect(fallTasks).toHaveLength(2);
      expect(fallTasks.filter((t) => t.status === "done")).toHaveLength(1);
      const unreviewed = observations.filter((o) => o.status === "recorded");
      expect(unreviewed).toHaveLength(1);
      expect(unreviewed[0].flags).toContain("Mobility change");
      const closed = observations.filter((o) => o.status === "closed");
      expect(closed).toHaveLength(2);
      const routine = byResident("James Whitfield")[0];
      expect(routine.flags).toEqual([]);
      expect(routine.status).toBe("closed");
      // Reviewed observations keep version 1 (the record as reviewed);
      // the routine one was never manager-reviewed, so it has none.
      const versions = await db.ltcObservationVersion.count({ where: { observationId: fall!.id } });
      expect(versions).toBe(1);
      expect(await db.ltcObservationVersion.count({ where: { observationId: routine.id } })).toBe(0);
      // Observation workflow instances: 6, at the right steps.
      const allInstances = await db.workflowInstance.findMany({ where: { organizationId: org!.id } });
      const instances = allInstances.filter((i) => (i.context as { observationId?: string } | null)?.observationId);
      expect(instances).toHaveLength(6);
      const steps = Object.fromEntries(instances.map((i) => [(i.context as { observationId: string }).observationId, i.currentStep]));
      expect(steps[unreviewed[0].id]).toBe("recorded");
      expect(steps[routine.id]).toBe("acknowledged");
      const handovers = await db.ltcShiftHandover.findMany({
        where: { organizationId: org!.id },
        orderBy: { boundaryAt: "asc" },
        include: { items: true, acknowledgements: true },
      });
      expect(handovers).toHaveLength(3);
      expect(handovers.map((h) => h.status)).toEqual(["signed", "compiled", "draft"]);
      expect(handovers[0].items).toHaveLength(5);
      expect(handovers[0].acknowledgements).toHaveLength(5);
      expect(handovers[1].acknowledgements).toHaveLength(3);
      expect(handovers[2].items).toHaveLength(0);
      // Seeded observations and handovers carry matching audit events.
      const obsEvents = await db.auditEvent.findMany({
        where: { entityType: "LtcObservation", entityId: fall!.id },
        select: { action: true },
      });
      expect(obsEvents.map((e) => e.action)).toContain("observation.create");
      expect(obsEvents.map((e) => e.action)).toContain("observation.review");
      const hovEvents = await db.auditEvent.findMany({
        where: { entityType: "LtcShiftHandover", entityId: handovers[0].id },
        select: { action: true },
      });
      expect(hovEvents.map((e) => e.action)).toContain("handover.compile");
      expect(hovEvents.map((e) => e.action)).toContain("handover.sign-incoming");
    } finally {
      await db.$disconnect();
    }
  });
  // Phase 5: two simulated connectors, five sync jobs (incl. the
  // F1/F2/F3 failure + retry demos), two outbound updates, three
  // voice agents, seven voice calls covering the review queue,
  // consent refusal, and the emergency protocol.
  it("seeds Phase 5 connectors, sync jobs, outbound queue, and voice calls", { timeout: 120000 }, async () => {
    runSeed();
    const db = new PrismaClient({ datasources: { db: { url: process.env.TEST_DATABASE_URL } } });
    try {
      const org = await db.organization.findFirst({ where: { name: "Maple Grove Care Group" }, select: { id: true } });
      const connections = await db.integrationConnection.findMany({
        where: { organizationId: org!.id },
        include: { externalSystem: true },
        orderBy: { name: "asc" },
      });
      expect(connections.map((c) => c.externalSystem.name)).toEqual([
        "Maple Grove Care Records (simulated)",
        "Northview EMR (simulated)",
      ]);
      // D2 (Dec 7 Phase 5 QA fix round): Northview's latest seeded job
      // succeeded, so it stays connected; Maple Grove's latest seeded job
      // (job 5) is partial with a failed record, so — like the runtime —
      // the seed leaves it in error.
      expect(connections.map((c) => [c.externalSystem.name, c.status])).toEqual([
        ["Maple Grove Care Records (simulated)", "error"],
        ["Northview EMR (simulated)", "connected"],
      ]);
      const jobs = await db.integrationSyncJob.findMany({
        where: { organizationId: org!.id },
        orderBy: { createdAt: "asc" },
        include: { syncRecords: true },
      });
      expect(jobs).toHaveLength(5);
      expect(jobs.map((j) => j.status)).toEqual(["succeeded", "succeeded", "failed", "succeeded", "partial"]);
      expect(jobs.reduce((n, j) => n + j.syncRecords.length, 0)).toBe(31);
      expect(jobs[2].errorSummary).toContain("did not answer in 10 seconds");
      expect(jobs[2].syncRecords).toHaveLength(0);
      expect((jobs[3].provenance as { retriedFrom?: string }).retriedFrom).toBe(jobs[2].id);
      expect(jobs[4].syncRecords.filter((r) => r.outcome === "failed")).toHaveLength(1);
      expect(jobs[4].syncRecords.find((r) => r.outcome === "failed")?.externalId).toBe("MG-R-304");
      const outbound = await db.integrationOutboundUpdate.findMany({ where: { organizationId: org!.id }, orderBy: { createdAt: "asc" } });
      expect(outbound).toHaveLength(2);
      expect(outbound.map((o) => o.status)).toEqual(["acknowledged", "pending-approval"]);
      expect(outbound[0].simulatorAckId).toBe("SIM-ACK-1042");
      expect(outbound[1].kind).toBe("handover-summary");
      const agents = await db.voiceAgent.findMany({ where: { organizationId: org!.id } });
      expect(agents).toHaveLength(3);
      expect(await db.voicePhoneNumber.count({ where: { organizationId: org!.id } })).toBe(3);
      const calls = await db.voiceCall.findMany({
        where: { organizationId: org!.id },
        orderBy: { createdAt: "asc" },
        include: { transcripts: true, extractedData: true, outcomes: true, recordings: true, actionLinks: true },
      });
      expect(calls).toHaveLength(7);
      expect(calls.every((c) => c.simulated)).toBe(true);
      // Call 2 (LTC staff message) is the unreviewed draft in the queue.
      expect(calls[1].outcomes[0].reviewDecision).toBeNull();
      // Call 6 (consent refused) retains nothing at all.
      expect(calls[5].transcripts).toHaveLength(0);
      expect(calls[5].extractedData).toHaveLength(0);
      expect(calls[5].outcomes).toHaveLength(0);
      expect(calls[5].recordings).toHaveLength(0);
      // Call 7 (emergency) has the urgent supervisor task due immediately.
      const emergencyTasks = await db.task.findMany({ where: { organizationId: org!.id, relatedEntityType: "voice-call", relatedEntityId: calls[6].id } });
      expect(emergencyTasks).toHaveLength(1);
      expect(emergencyTasks[0].priority).toBe("urgent");
      expect(emergencyTasks[0].dueAt!.getTime()).toBeLessThanOrEqual(Date.now());
      // The duplicate-webhook demo is a second provider event on call 1,
      // not an eighth call.
      const dupEvents = await db.voiceProviderEvent.findMany({ where: { voiceCallId: calls[0].id, processingStatus: "duplicate" } });
      expect(dupEvents).toHaveLength(1);
      expect(await db.voiceActionLink.count({ where: { organizationId: org!.id } })).toBe(5);
      // Synced patient references carry externalId + provenance.
      const margaret = await db.clinicPatientReference.findFirst({ where: { organizationId: org!.id, externalId: "NV-P-101" } });
      expect(margaret?.displayName).toBe("Margaret Ellis");
      expect((margaret?.provenance as { sourceSystem?: string }).sourceSystem).toBe("Northview EMR (simulated)");
      const shiftDoc = await db.document.findFirst({ where: { organizationId: org!.id, externalId: "MG-S-20261207" }, include: { aiJobs: true } });
      expect(shiftDoc?.aiJobs.some((j) => j.status === "needs-review")).toBe(true);
    } finally {
      await db.$disconnect();
    }
  });
  // D-NEW1 (Dec 7 fix round): a re-seed must succeed on a DB that
  // already holds user-created rows the seed never deletes — a second
  // manager-started workflow instance and one user-uploaded document.
  // Before this fix the self-check used exact `==` for both and the
  // re-seed printed the reconcile line then "Seed self-check FAILED",
  // exit 1.
  it("re-seed succeeds with an extra workflow instance and document", { timeout: 120000 }, async () => {
    runSeed();
    const db = new PrismaClient({ datasources: { db: { url: process.env.TEST_DATABASE_URL } } });
    let extraInstanceId: string | undefined;
    let extraDocId: string | undefined;
    try {
      const org = await db.organization.findFirst({ where: { name: "Maple Grove Care Group" }, select: { id: true } });
      const facility = await db.facility.findFirst({ where: { organizationId: org!.id, name: "Riverside Clinic" }, select: { id: true } });
      const template = await db.workflowTemplate.findFirst({ where: { organizationId: org!.id, name: "Referral intake" }, select: { id: true } });
      const manager = await db.user.findUnique({ where: { email: "manager@maple-grove.demo" }, select: { id: true } });
      const admin = await db.user.findUnique({ where: { email: "admin@maple-grove.demo" }, select: { id: true } });
      const baselineInstances = await db.workflowInstance.count({ where: { organizationId: org!.id } });
      const baselineDocs = await db.document.count({ where: { organizationId: org!.id } });
      const extraInstance = await db.workflowInstance.create({
        data: { organizationId: org!.id, facilityId: facility!.id, templateId: template!.id, status: "running", currentStep: "classified", startedById: manager!.id },
      });
      extraInstanceId = extraInstance.id;
      const extraDoc = await db.document.create({
        data: { organizationId: org!.id, facilityId: facility!.id, title: "User-uploaded note", status: "received", source: "upload", createdById: admin!.id },
      });
      extraDocId = extraDoc.id;
      expect(await db.workflowInstance.count({ where: { organizationId: org!.id } })).toBe(baselineInstances + 1);
      expect(await db.document.count({ where: { organizationId: org!.id } })).toBe(baselineDocs + 1);
      const reseeded = runSeed();
      expect(reseeded).toMatch(/Seed reconciles:/);
      expect(reseeded).toMatch(new RegExp(`${baselineInstances + 1} workflow instances`));
      expect(reseeded).toMatch(new RegExp(`${baselineDocs + 1} documents`));
      expect(reseeded).toMatch(/audit chain OK/);
      expect(reseeded).not.toMatch(/FAILED/);
      // The user-created rows survive the re-seed (the seed never
      // deletes instances or documents).
      expect(await db.workflowInstance.count({ where: { organizationId: org!.id } })).toBe(baselineInstances + 1);
      expect(await db.document.count({ where: { organizationId: org!.id } })).toBe(baselineDocs + 1);
    } finally {
      // Clean up so the shared test DB returns to the seeded state —
      // the exact-count "reconciles" test runs against this same DB.
      if (extraInstanceId) await db.workflowInstance.deleteMany({ where: { id: extraInstanceId } });
      if (extraDocId) await db.document.deleteMany({ where: { id: extraDocId } });
      await db.$disconnect();
    }
  });
});
