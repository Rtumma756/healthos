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
import { PrismaClient } from "@prisma/client";
import { hashPassword } from "../src/lib/auth";
import { writeAuditEvent, verifyAuditChain } from "../src/lib/audit";
import { ROLE_PERMISSION_MATRIX, type RoleName } from "../src/lib/permissions";
import { processDocument, sha256Hex } from "../src/lib/services/documents";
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
  // never tasks/users — see the header note).
  await db.$transaction(async (tx) => {
    await tx.notification.deleteMany({ where: { organizationId: org.id } });
    await tx.communicationEvent.deleteMany({ where: { organizationId: org.id } });
    await tx.facility.deleteMany({ where: { organizationId: org.id } }); // cascades locations, departments, facility access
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

  const ltc = await db.facility.create({
    data: { organizationId: org.id, name: "Maple Grove LTC", kind: "ltc", address: "12 Grove Lane, Toronto, ON", phone: "(416) 555-0100" },
  });
  const clinic = await db.facility.create({
    data: { organizationId: org.id, name: "Riverside Clinic", kind: "clinic", address: "48 River Road, Toronto, ON", phone: "(416) 555-0140" },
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
  ];
  const adminUser = users["admin@maple-grove.demo"];
  const adminCtx: SessionContext = {
    user: { id: adminUser.id, organizationId: org.id, email: "admin@maple-grove.demo", name: "Amara Osei", passwordHash, status: "active", mfaSecret: null, mfaEnabled: false, createdAt: new Date(), updatedAt: new Date(), roles: ["Organization Admin"] },
    mfaPending: false,
  };
  for (const d of DOC_SEEDS) {
    const bytes = Buffer.from(d.text, "utf8");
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

  await db.communicationEvent.createMany({
    data: [
      { id: "30000000-0000-0000-0000-000000000001", organizationId: org.id, facilityId: facilityByName["Riverside Clinic"].id, kind: "call", direction: "inbound", subject: "Family called about a referral", summary: "A family member called to ask about a referral letter.", recordedById: users["reception@maple-grove.demo"].id, at: new Date("2026-12-06T09:41:00-05:00") },
      { id: "30000000-0000-0000-0000-000000000002", organizationId: org.id, facilityId: facilityByName["Riverside Clinic"].id, kind: "email", direction: "inbound", subject: "Lab results arrived by email", summary: "Lab results arrived from Maple Grove Laboratory.", recordedById: users["reception@maple-grove.demo"].id, at: new Date("2026-12-06T09:12:00-05:00") },
      { id: "30000000-0000-0000-0000-000000000003", organizationId: org.id, facilityId: facilityByName["Riverside Clinic"].id, kind: "message", direction: "outbound", subject: "Called the pharmacy about a renewal", summary: "Called Riverside Pharmacy about a prescription renewal.", recordedById: users["clinician@maple-grove.demo"].id, at: new Date("2026-12-05T16:02:00-05:00") },
      { id: "30000000-0000-0000-0000-000000000004", organizationId: org.id, facilityId: facilityByName["Maple Grove LTC"].id, kind: "voice-note", direction: "inbound", subject: "Voice note from night shift about Unit 2B", summary: "Night shift left a voice note about Unit 2B.", recordedById: users["carestaff@maple-grove.demo"].id, at: new Date("2026-12-05T23:47:00-05:00") },
    ],
  });

  // Notifications (pointers only — never health details in the body).
  // Note: processing the vague LTC note above already notified the
  // facility manager (1 notification), so the reconcile total is 4.
  await db.notification.createMany({
    data: [
      { organizationId: org.id, userId: users["carestaff@maple-grove.demo"].id, kind: "action", text: "1 task needs attention in Unit 2B.", targetScreen: "/app/tasks" },
      { organizationId: org.id, userId: users["manager@maple-grove.demo"].id, kind: "warning", text: "1 task is escalated at Riverside Clinic.", targetScreen: "/app/tasks" },
      { organizationId: org.id, userId: users["reception@maple-grove.demo"].id, kind: "info", text: "2 tasks are open at Riverside Clinic.", targetScreen: "/app/tasks" },
    ],
  });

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
  };
  const chain = await verifyAuditChain(db, org.id);
  const expected = { orgs: 1, facilities: 2, locations: 4, departments: 4, users: 7, roles: 6, tasks: 5, taskEvents: 10, notifications: 4, templates: 2, communications: 4, documents: 3, aiJobs: 6, workflowInstances: 1 };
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
    chain.ok;
  const line = `Seed reconciles: ${counts.orgs} org · ${counts.facilities} facilities · ${counts.locations} locations · ${counts.departments} departments · ${counts.users} users · ${counts.roles} roles (${counts.permissions} permissions) · ${counts.tasks} tasks (${counts.taskEvents} history events) · ${counts.notifications} notifications · ${counts.templates} workflow templates · ${counts.communications} communication events · ${counts.documents} documents (${counts.aiJobs} AI jobs) · ${counts.workflowInstances} workflow ${counts.workflowInstances === 1 ? "instance" : "instances"} · audit chain ${chain.ok ? `OK (${chain.checked} events)` : "BROKEN"}.`;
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
