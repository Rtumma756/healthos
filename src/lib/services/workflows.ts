// HealthOS workflow engine — Phase 2, ARCHITECTURE-AND-REUSE-REPORT §5.
// Server-side only: the client renders state, never computes
// transitions. WorkflowTemplate.definition is {steps: [...]} where a
// step is a string id ("received") or {id, label}. WorkflowInstance
// .status/.currentStep/.context are the source of truth. Step history
// is read from audit events (workflow.* actions), never a second table.
//
// Auto-advance rules (seeded templates):
//  - "classified" step: advances when the linked document reaches
//    classified / extracted / verified / filed.
//  - "reviewed" step (Referral intake): advances once the linked
//    document is human-verified / filed — the human-review gate has
//    already passed at that point, so a verified letter is reviewed
//    by definition. (D-1 fix: without this branch the instance could
//    never leave `classified` via events, and the referral close gate
//    could never pass without manual advances.)
//  - "task-assigned" step (Referral intake) / "task-created" step
//    (Observation follow-up): advances when a task linked to the
//    instance is created.
// Manual advance moves exactly one step forward; complete is only
// allowed from the last step; cancel needs a reason. Every transition
// writes an audit event in the same transaction and notifies the
// starter that the next step is waiting.
import type { Prisma, PrismaClient } from "@prisma/client";
import { withTransactionRetry } from "../db";
import type { SessionContext } from "../auth";
import { hasPermission, PermissionDeniedError } from "../permissions";
import { requireFacilityAccess, requireOrgAccess } from "../access";
import { writeAuditEvent } from "../audit";
import { createNotification } from "./notifications";

type Db = PrismaClient | Prisma.TransactionClient;

export interface WorkflowStep {
  id: string;
  label: string;
}

export function templateSteps(definition: unknown): WorkflowStep[] {
  const def = (definition ?? {}) as { steps?: unknown };
  const raw = Array.isArray(def.steps) ? def.steps : [];
  return raw
    .map((s) => {
      if (typeof s === "string") return { id: s, label: stepLabel(s) };
      if (s && typeof s === "object") {
        const o = s as { id?: unknown; label?: unknown; name?: unknown };
        const id = typeof o.id === "string" ? o.id : typeof o.name === "string" ? o.name : "";
        if (!id) return null;
        return { id, label: typeof o.label === "string" ? o.label : stepLabel(id) };
      }
      return null;
    })
    .filter((s): s is WorkflowStep => s !== null);
}

export function stepLabel(id: string): string {
  return id
    .split(/[-_ ]+/)
    .filter(Boolean)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join(" ");
}

function need(ctx: SessionContext, action: string): void {
  if (!hasPermission(ctx.user.roles, "workflows", action)) {
    throw new PermissionDeniedError(`workflows.${action}`);
  }
}

async function loadInstance(db: Db, ctx: SessionContext, instanceId: string) {
  const inst = await db.workflowInstance.findUnique({ where: { id: instanceId }, include: { template: true } });
  if (!inst) throw new Error("Workflow not found.");
  requireOrgAccess(ctx, inst.organizationId);
  return inst;
}

async function notifyStepWaiting(
  tx: Prisma.TransactionClient,
  inst: { organizationId: string; facilityId: string | null; id: string; startedById: string | null },
  actorId: string,
  stepLabelText: string,
): Promise<void> {
  const recipient = inst.startedById && inst.startedById !== actorId ? inst.startedById : null;
  if (!recipient) return;
  await createNotification(tx, inst.organizationId, actorId, {
    userId: recipient,
    kind: "action",
    text: `A workflow step is waiting: ${stepLabelText}. Open Workflows to see it.`,
    targetScreen: `/app/workflows/${inst.id}`,
    targetEntityId: inst.id,
  });
}

export async function createTemplate(
  db: PrismaClient,
  ctx: SessionContext,
  input: { name: string; module: string; description?: string; steps: string[] },
): Promise<{ id: string }> {
  need(ctx, "create");
  const name = input.name.trim();
  if (!name) throw new Error("Give the template a name.");
  const steps = input.steps.map((s) => s.trim()).filter(Boolean);
  if (steps.length < 2) throw new Error("A template needs at least two steps.");
  const created = await withTransactionRetry(db, async (tx) => {
    const t = await tx.workflowTemplate.create({
      data: {
        organizationId: ctx.user.organizationId,
        module: input.module,
        name,
        description: input.description?.trim() || null,
        definition: { steps },
      },
    });
    await writeAuditEvent(tx, {
      organizationId: ctx.user.organizationId,
      actorId: ctx.user.id,
      action: "workflow.template.create",
      entityType: "WorkflowTemplate",
      entityId: t.id,
      after: { name, module: input.module, steps },
    });
    return t;
  });
  return { id: created.id };
}

export async function startWorkflow(
  db: PrismaClient,
  ctx: SessionContext,
  input: { templateId: string; facilityId?: string | null; documentId?: string | null; context?: Record<string, unknown> },
): Promise<{ id: string }> {
  need(ctx, "create");
  const template = await db.workflowTemplate.findUnique({ where: { id: input.templateId } });
  if (!template) throw new Error("Template not found.");
  requireOrgAccess(ctx, template.organizationId);
  const steps = templateSteps(template.definition);
  if (steps.length === 0) throw new Error("This template has no steps.");
  if (input.facilityId) {
    const allowed = await db.userFacilityAccess.findMany({ where: { userId: ctx.user.id }, select: { facilityId: true } });
    requireFacilityAccess(ctx, allowed.map((a) => a.facilityId), input.facilityId);
  }
  const inst = await withTransactionRetry(db, async (tx) => {
    const created = await tx.workflowInstance.create({
      data: {
        organizationId: ctx.user.organizationId,
        facilityId: input.facilityId ?? null,
        templateId: template.id,
        status: "running",
        currentStep: steps[0].id,
        context: { ...(input.context ?? {}), ...(input.documentId ? { documentId: input.documentId } : {}) },
        startedById: ctx.user.id,
      },
    });
    await writeAuditEvent(tx, {
      organizationId: ctx.user.organizationId,
      facilityId: input.facilityId ?? null,
      actorId: ctx.user.id,
      action: "workflow.start",
      entityType: "WorkflowInstance",
      entityId: created.id,
      after: { template: template.name, step: steps[0].id },
    });
    return created;
  });
  return { id: inst.id };
}

/** Auto-start the Referral intake instance for a newly classified
 *  referral document (idempotent: one running instance per document). */
export async function autoStartReferralWorkflow(
  tx: Prisma.TransactionClient,
  ctx: SessionContext,
  document: { id: string; organizationId: string; facilityId: string | null },
): Promise<string | null> {
  const template = await tx.workflowTemplate.findFirst({
    where: { organizationId: document.organizationId, name: "Referral intake", active: true },
  });
  if (!template) return null;
  const existing = await tx.workflowInstance.findFirst({
    where: { organizationId: document.organizationId, templateId: template.id, status: "running" },
  });
  // Idempotency is per-document: check the context JSON for this doc.
  const siblings = existing
    ? await tx.workflowInstance.findMany({ where: { organizationId: document.organizationId, templateId: template.id, status: "running" } })
    : [];
  if (siblings.some((s) => (s.context as { documentId?: string } | null)?.documentId === document.id)) return null;
  const steps = templateSteps(template.definition);
  if (steps.length === 0) return null;
  const created = await tx.workflowInstance.create({
    data: {
      organizationId: document.organizationId,
      facilityId: document.facilityId,
      templateId: template.id,
      status: "running",
      currentStep: steps[0].id,
      context: { documentId: document.id, source: "document-classification" },
      startedById: ctx.user.id,
    },
  });
  await writeAuditEvent(tx, {
    organizationId: document.organizationId,
    facilityId: document.facilityId,
    actorId: ctx.user.id,
    action: "workflow.start",
    entityType: "WorkflowInstance",
    entityId: created.id,
    after: { template: template.name, step: steps[0].id, auto: true, documentId: document.id },
  });
  return created.id;
}

const DOC_CLASSIFIED_STATUSES = ["classified", "extracted", "verified", "filed"];
const DOC_VERIFIED_STATUSES = ["verified", "filed"];

/** Advance an instance's current step while its condition holds.
 *  Called after a document is classified/extracted/verified and after
 *  a task linked to the instance is created or moves. Returns the new
 *  current step. */
export async function autoAdvanceInstance(
  tx: Prisma.TransactionClient,
  ctx: SessionContext,
  instanceId: string,
): Promise<string | null> {
  const inst = await tx.workflowInstance.findUnique({ where: { id: instanceId }, include: { template: true } });
  if (!inst || inst.status !== "running" || !inst.currentStep) return null;
  const steps = templateSteps(inst.template.definition);
  const idx = steps.findIndex((s) => s.id === inst.currentStep);
  if (idx < 0 || idx >= steps.length - 1) return inst.currentStep;
  const next = steps[idx + 1];
  const context = (inst.context ?? {}) as { documentId?: string; taskId?: string };
  let mayAdvance = false;
  if (next.id === "classified" && context.documentId) {
    const doc = await tx.document.findUnique({ where: { id: context.documentId }, select: { status: true } });
    mayAdvance = !!doc && DOC_CLASSIFIED_STATUSES.includes(doc.status);
  } else if (next.id === "reviewed" && context.documentId) {
    // D-1 fix: the source letter is human-verified (or filed) by the
    // time a referral can be created from it, so the `reviewed` step
    // is satisfied by the document's own verified status. Without
    // this branch no event could ever move the instance past
    // `classified`, and the referral close gate stayed unreachable.
    const doc = await tx.document.findUnique({ where: { id: context.documentId }, select: { status: true } });
    mayAdvance = !!doc && DOC_VERIFIED_STATUSES.includes(doc.status);
  } else if ((next.id === "task-assigned" || next.id === "task-created") && context.documentId) {
    // A task linked to the instance (via context.taskId or via the
    // document) satisfies the step.
    const byInstance = await tx.task.findFirst({
      where: { organizationId: inst.organizationId, relatedEntityType: "workflow", relatedEntityId: inst.id },
      select: { id: true },
    });
    const byDocument = context.taskId
      ? await tx.task.findUnique({ where: { id: context.taskId }, select: { id: true } })
      : await tx.task.findFirst({
          where: { organizationId: inst.organizationId, relatedEntityType: "document", relatedEntityId: context.documentId },
          select: { id: true },
        });
    // Phase 3: a task linked to the referral itself also satisfies
    // the step (the instance carries context.referralId).
    const byReferral = (context as { referralId?: string }).referralId
      ? await tx.task.findFirst({
          where: {
            organizationId: inst.organizationId,
            relatedEntityType: "referral",
            relatedEntityId: (context as { referralId: string }).referralId,
          },
          select: { id: true },
        })
      : null;
    mayAdvance = !!byInstance || !!byDocument || !!byReferral;
  } else if (next.id === "follow-up-done" && (context as { referralId?: string }).referralId) {
    // Phase 3: a recorded follow-up on the linked referral moves the
    // instance to its last step, so the referral close gate can then
    // complete it. Without this rule no path reaches the last step.
    const followUp = await tx.referralFollowUp.findFirst({
      where: { organizationId: inst.organizationId, referralId: (context as { referralId: string }).referralId },
      select: { id: true },
    });
    mayAdvance = !!followUp;
  }
  if (!mayAdvance) return inst.currentStep;
  await tx.workflowInstance.update({ where: { id: inst.id }, data: { currentStep: next.id } });
  await writeAuditEvent(tx, {
    organizationId: inst.organizationId,
    facilityId: inst.facilityId,
    actorId: ctx.user.id,
    action: "workflow.advance",
    entityType: "WorkflowInstance",
    entityId: inst.id,
    before: { step: inst.currentStep },
    after: { step: next.id, auto: true },
  });
  await notifyStepWaiting(tx, inst, ctx.user.id, stepLabel(next.id));
  return next.id;
}

/** Auto-advance every running instance linked to this document. */
export async function autoAdvanceForDocument(
  tx: Prisma.TransactionClient,
  ctx: SessionContext,
  organizationId: string,
  documentId: string,
): Promise<void> {
  const instances = await tx.workflowInstance.findMany({
    where: { organizationId, status: "running" },
    select: { id: true, context: true },
  });
  for (const inst of instances) {
    if ((inst.context as { documentId?: string } | null)?.documentId === documentId) {
      await autoAdvanceInstance(tx, ctx, inst.id);
    }
  }
}

/** Auto-advance every running instance linked to this task (via the
 *  task's related workflow, or via the task's document, or via the
 *  task's referral — Phase 3 — or via the task's observation —
 *  Phase 4). */
export async function autoAdvanceForTask(
  tx: Prisma.TransactionClient,
  ctx: SessionContext,
  task: { organizationId: string; relatedEntityType: string | null; relatedEntityId: string | null },
): Promise<void> {
  if (task.relatedEntityType === "workflow" && task.relatedEntityId) {
    await autoAdvanceInstance(tx, ctx, task.relatedEntityId);
    return;
  }
  if (task.relatedEntityType === "document" && task.relatedEntityId) {
    await autoAdvanceForDocument(tx, ctx, task.organizationId, task.relatedEntityId);
  }
  if (task.relatedEntityType === "referral" && task.relatedEntityId) {
    await autoAdvanceForReferral(tx, ctx, task.relatedEntityId);
  }
  if (task.relatedEntityType === "observation" && task.relatedEntityId) {
    await autoAdvanceForObservation(tx, ctx, task.relatedEntityId);
  }
}

/** Auto-advance every running instance linked to this referral
 *  (context.referralId). Used after a referral task is created and
 *  after a follow-up is recorded. */
export async function autoAdvanceForReferral(
  tx: Prisma.TransactionClient,
  ctx: SessionContext,
  referralId: string,
): Promise<void> {
  const instances = await tx.workflowInstance.findMany({
    where: { organizationId: ctx.user.organizationId, status: "running" },
    select: { id: true, context: true },
  });
  for (const inst of instances) {
    if ((inst.context as { referralId?: string } | null)?.referralId === referralId) {
      await autoAdvanceInstance(tx, ctx, inst.id);
    }
  }
}

/**
 * Auto-advance the running "Observation follow-up" instance for an
 * observation (Phase 4). The target step is derived from the
 * observation's own state — the review gate is structural: a task
 * created while the instance waits at `recorded` does NOT skip the
 * human `reviewed` gate (same guard as Phase 3).
 *
 * Target steps:
 *   recorded    — flagged and unreviewed.
 *   reviewed    — reviewed, and no follow-up chain is open yet.
 *   task-created — at least one linked task exists.
 *   assigned    — at least one linked task has an assignee.
 *   acknowledged — a linked task was accepted (or started — starting
 *     is accepting, spec §2.4a), or ALL linked tasks are done (a task
 *     completed without an explicit accept still shows the work was
 *     owned — without this, the close gate could never pass on that
 *     path), or the reviewer recorded no-action, or the observation
 *     is routine (unflagged: nothing to follow up).
 * Never completes the instance — closeObservation does that, from
 * the last actionable step (`acknowledged`).
 */
export async function autoAdvanceForObservation(
  tx: Prisma.TransactionClient,
  ctx: SessionContext,
  observationId: string,
): Promise<void> {
  const obs = await tx.ltcObservation.findUnique({
    where: { id: observationId },
    select: { id: true, organizationId: true, status: true, flags: true, workflowInstanceId: true },
  });
  if (!obs?.workflowInstanceId) return;
  const inst = await tx.workflowInstance.findUnique({
    where: { id: obs.workflowInstanceId },
    include: { template: true },
  });
  if (!inst || inst.status !== "running" || !inst.currentStep) return;
  const steps = templateSteps(inst.template.definition);
  let target = "recorded";
  if (obs.status === "reviewed" || obs.status === "closed") {
    target = "reviewed";
    const tasks = await tx.task.findMany({
      where: { organizationId: obs.organizationId, relatedEntityType: "observation", relatedEntityId: observationId },
      select: { id: true, status: true, assigneeId: true },
    });
    if (tasks.length === 0) {
      if (obs.flags.length === 0) {
        target = "acknowledged"; // routine — nothing to follow up
      } else {
        // No-action recorded? The decision lives on the latest
        // observation.review audit event.
        const review = await tx.auditEvent.findFirst({
          where: { organizationId: obs.organizationId, entityType: "LtcObservation", entityId: observationId, action: "observation.review" },
          orderBy: { createdAt: "desc" },
          select: { after: true },
        });
        if ((review?.after as { decision?: string } | null)?.decision === "no-action") {
          target = "acknowledged";
        }
      }
    } else {
      target = "task-created";
      if (tasks.some((t) => t.assigneeId)) target = "assigned";
      const taskIds = tasks.map((t) => t.id);
      const accepted = await tx.taskEvent.findFirst({
        where: { organizationId: obs.organizationId, taskId: { in: taskIds }, type: { in: ["accepted", "start"] } },
        select: { id: true },
      });
      const allDone = tasks.every((t) => t.status === "done");
      if (accepted || allDone) target = "acknowledged";
    }
  }
  let current = inst.currentStep;
  while (true) {
    const idx = steps.findIndex((s) => s.id === current);
    const targetIdx = steps.findIndex((s) => s.id === target);
    if (idx < 0 || targetIdx < 0 || idx >= targetIdx) break;
    const next = steps[idx + 1];
    await tx.workflowInstance.update({ where: { id: inst.id }, data: { currentStep: next.id } });
    await writeAuditEvent(tx, {
      organizationId: inst.organizationId,
      facilityId: inst.facilityId,
      actorId: ctx.user.id,
      action: "workflow.advance",
      entityType: "WorkflowInstance",
      entityId: inst.id,
      before: { step: current },
      after: { step: next.id, auto: true },
    });
    await notifyStepWaiting(tx, inst, ctx.user.id, stepLabel(next.id));
    current = next.id;
  }
}

export async function advanceWorkflow(db: PrismaClient, ctx: SessionContext, instanceId: string): Promise<{ step: string }> {
  need(ctx, "update");
  const inst = await loadInstance(db, ctx, instanceId);
  if (inst.status !== "running") throw new Error("This workflow is not running — it cannot advance.");
  const steps = templateSteps(inst.template.definition);
  const idx = steps.findIndex((s) => s.id === inst.currentStep);
  if (idx < 0) throw new Error("This workflow has no current step.");
  if (idx >= steps.length - 1) throw new Error("This is the last step — complete the workflow instead of advancing.");
  const next = steps[idx + 1];
  await withTransactionRetry(db, async (tx) => {
    await tx.workflowInstance.update({ where: { id: inst.id }, data: { currentStep: next.id } });
    await writeAuditEvent(tx, {
      organizationId: inst.organizationId,
      facilityId: inst.facilityId,
      actorId: ctx.user.id,
      action: "workflow.advance",
      entityType: "WorkflowInstance",
      entityId: inst.id,
      before: { step: inst.currentStep },
      after: { step: next.id },
    });
    await notifyStepWaiting(tx, inst, ctx.user.id, stepLabel(next.id));
  });
  return { step: next.id };
}

export async function completeWorkflow(db: PrismaClient, ctx: SessionContext, instanceId: string): Promise<void> {
  need(ctx, "update");
  const inst = await loadInstance(db, ctx, instanceId);
  if (inst.status !== "running") throw new Error("This workflow is not running.");
  const steps = templateSteps(inst.template.definition);
  if (steps.length > 0 && inst.currentStep !== steps[steps.length - 1].id) {
    throw new Error("Finish every step before completing — advance to the last step first.");
  }
  await withTransactionRetry(db, async (tx) => {
    await tx.workflowInstance.update({
      where: { id: inst.id },
      data: { status: "completed", finishedAt: new Date() },
    });
    await writeAuditEvent(tx, {
      organizationId: inst.organizationId,
      facilityId: inst.facilityId,
      actorId: ctx.user.id,
      action: "workflow.complete",
      entityType: "WorkflowInstance",
      entityId: inst.id,
      before: { step: inst.currentStep },
      after: { status: "completed" },
    });
  });
}

export async function cancelWorkflow(db: PrismaClient, ctx: SessionContext, instanceId: string, reason: string): Promise<void> {
  need(ctx, "update");
  const inst = await loadInstance(db, ctx, instanceId);
  if (inst.status !== "running") throw new Error("This workflow is not running.");
  if (!reason.trim()) throw new Error("Say why this workflow is cancelled.");
  await withTransactionRetry(db, async (tx) => {
    await tx.workflowInstance.update({
      where: { id: inst.id },
      data: { status: "cancelled", finishedAt: new Date(), context: { ...((inst.context ?? {}) as object), cancelReason: reason.trim() } },
    });
    await writeAuditEvent(tx, {
      organizationId: inst.organizationId,
      facilityId: inst.facilityId,
      actorId: ctx.user.id,
      action: "workflow.cancel",
      entityType: "WorkflowInstance",
      entityId: inst.id,
      before: { step: inst.currentStep },
      after: { status: "cancelled", reason: reason.trim() },
    });
  });
}
