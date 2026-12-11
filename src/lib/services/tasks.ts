// HealthOS task service — ONE task model (Care Handover append-only
// history #3 + HCM UnifiedTask shape #16). Transitions are enforced
// server-side; every transition appends a TaskEvent (append-only table)
// and writes an audit event in the same transaction. A task can only be
// completed by its assignee or someone with tasks.update; completing
// another worker's task without reassignment is refused.
import type { PrismaClient } from "@prisma/client";
import { withTransactionRetry } from "../db";
import type { SessionContext } from "../auth";
import { hasPermission, PermissionDeniedError } from "../permissions";
import { requireFacilityAccess, requireOrgAccess } from "../access";
import { writeAuditEvent } from "../audit";
import { requireAssigneeInScope } from "./assignees";
import { createNotification, notifyManagers } from "./notifications";
import { autoAdvanceForObservation, autoAdvanceForReferral, autoAdvanceForTask } from "./workflows";

type Db = PrismaClient;

export const TASK_STATUSES = ["open", "in-progress", "done"] as const;
export const TASK_PRIORITIES = ["low", "medium", "high", "urgent"] as const;

function need(ctx: SessionContext, action: string): void {
  if (!hasPermission(ctx.user.roles, "tasks", action)) {
    throw new PermissionDeniedError(`tasks.${action}`);
  }
}

export async function createTask(
  db: Db,
  ctx: SessionContext,
  input: {
    title: string;
    description?: string;
    priority?: string;
    module?: string;
    facilityId?: string;
    dueAt?: Date | null;
    assigneeId?: string;
    originShift?: string;
    // Phase 2: link the task to its source — a document, a workflow,
    // an inbox communication item. Shown on the task detail page.
    relatedEntityType?: string;
    relatedEntityId?: string;
  },
): Promise<{ id: string }> {
  need(ctx, "create");
  const orgId = ctx.user.organizationId;
  if (input.facilityId) {
    const facility = await db.facility.findUnique({ where: { id: input.facilityId } });
    if (!facility) throw new Error("Facility not found.");
    requireOrgAccess(ctx, facility.organizationId);
    const allowed = await db.userFacilityAccess.findMany({ where: { userId: ctx.user.id }, select: { facilityId: true } });
    requireFacilityAccess(ctx, allowed.map((a) => a.facilityId), input.facilityId);
  }
  if (input.assigneeId) {
    // Phase 2 (D8 fix): the assignee must have access to the task's
    // facility — not just be any user in the organisation.
    await requireAssigneeInScope(db, orgId, input.assigneeId, input.facilityId ?? null);
  }
  const task = await withTransactionRetry(db, async (tx) => {
    const created = await tx.task.create({
      data: {
        organizationId: orgId,
        facilityId: input.facilityId || null,
        title: input.title.trim(),
        description: input.description?.trim() || null,
        priority: input.priority ?? "medium",
        module: input.module ?? "shared",
        dueAt: input.dueAt ?? null,
        assigneeId: input.assigneeId || null,
        createdById: ctx.user.id,
        originShift: input.originShift || null,
        relatedEntityType: input.relatedEntityType || null,
        relatedEntityId: input.relatedEntityId || null,
      },
    });
    await tx.taskEvent.create({
      data: {
        taskId: created.id,
        organizationId: orgId,
        actorId: ctx.user.id,
        type: "created",
        detail: input.assigneeId ? "Assigned at creation." : "Created unassigned.",
      },
    });
    await writeAuditEvent(tx, {
      organizationId: orgId,
      facilityId: input.facilityId ?? null,
      actorId: ctx.user.id,
      action: "task.create",
      entityType: "Task",
      entityId: created.id,
      after: { title: created.title, priority: created.priority },
    });
    // Notify the assignee (pointer only — never task details).
    if (input.assigneeId && input.assigneeId !== ctx.user.id) {
      await createNotification(tx, orgId, ctx.user.id, {
        userId: input.assigneeId,
        kind: "action",
        text: "A task was assigned to you. Open Tasks to see it.",
        targetScreen: `/app/tasks/${created.id}`,
        targetEntityId: created.id,
      });
    }
    // A task linked to a workflow / document may advance that workflow.
    await autoAdvanceForTask(tx, ctx, created);
    return created;
  });
  return { id: task.id };
}

export type TaskTransition = "start" | "accept" | "complete" | "reopen" | "escalate" | "reassign" | "carry-forward";

/** Apply a transition. `extra` carries note / assigneeId / originShift as the transition needs. */
export async function transitionTask(
  db: Db,
  ctx: SessionContext,
  taskId: string,
  transition: TaskTransition,
  extra: { note?: string; assigneeId?: string; originShift?: string } = {},
): Promise<void> {
  need(ctx, "update");
  const task = await db.task.findUnique({ where: { id: taskId } });
  if (!task) throw new Error("Task not found.");
  requireOrgAccess(ctx, task.organizationId);
  const allowed = await db.userFacilityAccess.findMany({ where: { userId: ctx.user.id }, select: { facilityId: true } });
  requireFacilityAccess(ctx, allowed.map((a) => a.facilityId), task.facilityId);

  const isAssignee = task.assigneeId === ctx.user.id;
  const isAdmin = ctx.user.roles.includes("Organization Admin") || ctx.user.roles.includes("Facility Manager");
  if (transition === "complete" && !isAssignee && !isAdmin) {
    throw new PermissionDeniedError("task.complete", "Only the assigned person (or a manager) can complete this task. Ask for a reassignment first.");
  }
  // Phase 4 (§2.4a): the assignee accepts the task — "I have seen
  // this task and I own it". Only the assignee (or a manager) can
  // accept; accepting is append-only history and cannot be un-done.
  if (transition === "accept" && !isAssignee && !isAdmin) {
    throw new PermissionDeniedError("task.accept", "Only the assigned person (or a manager) can accept this task.");
  }
  if (transition === "reassign" && !extra.assigneeId) throw new Error("Choose who to reassign this task to.");
  if (transition === "reassign") {
    // Phase 2 (D8 fix): the new assignee must have access to the
    // task's facility.
    await requireAssigneeInScope(db, task.organizationId, extra.assigneeId as string, task.facilityId);
  }

  await withTransactionRetry(db, async (tx) => {
    let status = task.status;
    let eventType: string = transition;
    let detail = extra.note?.trim() || null;
    if (transition === "start") status = "in-progress";
    if (transition === "accept") {
      status = "in-progress";
      eventType = "accepted";
      detail = "Accepted — the assignee owns this task.";
    }
    if (transition === "complete") {
      status = "done";
      detail = extra.note?.trim() || "Completed.";
    }
    if (transition === "reopen") status = "open";
    if (transition === "carry-forward") {
      status = "open";
      eventType = "carried-forward";
      detail = `Carried forward to ${extra.originShift ?? "the next shift"}.`;
    }
    if (transition === "escalate") {
      eventType = "escalated";
      detail = extra.note?.trim() || "Escalated to the facility manager.";
    }
    if (transition === "reassign") {
      eventType = "reassigned";
      detail = "Reassigned.";
    }
    await tx.task.update({
      where: { id: taskId },
      data: {
        status,
        escalated: transition === "escalate" ? true : task.escalated,
        assigneeId: transition === "reassign" ? (extra.assigneeId as string) : task.assigneeId,
        originShift: transition === "carry-forward" ? (extra.originShift ?? task.originShift) : task.originShift,
        completedAt: transition === "complete" ? new Date() : transition === "reopen" ? null : task.completedAt,
        completedNote: transition === "complete" ? (extra.note?.trim() || null) : task.completedNote,
      },
    });
    await tx.taskEvent.create({
      data: { taskId, organizationId: task.organizationId, actorId: ctx.user.id, type: eventType, detail },
    });
    await writeAuditEvent(tx, {
      organizationId: task.organizationId,
      facilityId: task.facilityId,
      actorId: ctx.user.id,
      action: `task.${eventType}`,
      entityType: "Task",
      entityId: taskId,
      before: { status: task.status },
      after: { status },
    });
    if (transition === "reassign" && extra.assigneeId && extra.assigneeId !== ctx.user.id) {
      await createNotification(tx, task.organizationId, ctx.user.id, {
        userId: extra.assigneeId,
        kind: "action",
        text: "A task was assigned to you. Open Tasks to see it.",
        targetScreen: `/app/tasks/${taskId}`,
        targetEntityId: taskId,
      });
    }
    if (transition === "escalate") {
      await notifyManagers(tx, task.organizationId, ctx.user.id, task.facilityId, "A task was escalated. Open Tasks to see it.", `/app/tasks/${taskId}`, taskId);
    }
    // Phase 4: an observation-linked task moving may advance the
    // linked "Observation follow-up" instance (accept -> acknowledged,
    // complete -> acknowledged when all are done).
    if (task.relatedEntityType === "observation" && task.relatedEntityId) {
      await autoAdvanceForObservation(tx, ctx, task.relatedEntityId);
    }
    // Phase 3 (D-1 fix): a referral-linked task moving may advance
    // the linked "Referral intake" instance — completing the last
    // open follow-up task carries it to `follow-up-done` once a
    // follow-up is recorded. Without this, the instance could never
    // reach its last step on the real flow (no later event fires
    // after the task is done), and the referral close gate could
    // never pass without manual workflow advances.
    if (task.relatedEntityType === "referral" && task.relatedEntityId) {
      await autoAdvanceForReferral(tx, ctx, task.relatedEntityId);
    }
  });
}
