// HealthOS server actions — the only mutation path for the UI.
// Every action: resolves the session server-side, enforces the
// permission matrix + tenant/facility scope (in the service layer),
// writes an audit event in the same transaction as the mutation.
// Errors become plain-words ActionState; redirects are rethrown
// (see src/lib/action-helpers.ts).
"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { getDb } from "./db";
import { getCurrentSession } from "./session";
import { okState, toActionState, type ActionState } from "./action-helpers";
import { createDepartment, createFacility, createLocation, deleteFacility, updateFacility } from "./services/orgs";
import { createTask, transitionTask, type TaskTransition } from "./services/tasks";
import {
  MAX_FILE_BYTES,
  createDocumentRecordInTx,
  extractTextFromUpload,
  fileDocument,
  confirmDocument,
  processDocument,
  reviewAiResult,
  sha256Hex,
} from "./services/documents";
import { isStorageConfigured, uploadDocumentBytes } from "./storage";
import {
  advanceWorkflow,
  cancelWorkflow,
  completeWorkflow,
  createTemplate,
  startWorkflow,
} from "./services/workflows";
import {
  FOLLOW_UP_TYPES,
  cancelReferral,
  completeReferral,
  createReferralFromDocument,
  recordFollowUp,
  reopenReferral,
  updateReferral,
} from "./services/referrals";
import { markAllNotificationsRead, markNotificationRead } from "./services/notifications";
import { getInboxItems, relatedLinkForInboxItem } from "./services/inbox";
import {
  closeObservation,
  dueDateForHowSoon,
  recordObservation,
  reopenObservation,
  reviewObservation,
  updateObservation,
} from "./services/observations";
import {
  acknowledgeHandoverItem,
  compileHandover,
  recordHandoverCorrection,
  signHandoverIncoming,
  signHandoverOutgoing,
} from "./services/handovers";
import type { SessionContext } from "./auth";

async function authed(): Promise<SessionContext | ActionState> {
  const ctx = await getCurrentSession();
  if (!ctx) return { ok: false, message: "Sign in first." };
  if (ctx.mfaPending) return { ok: false, message: "Finish the two-factor check first." };
  if (!ctx.user.mfaEnabled) return { ok: false, message: "Set up MFA first." };
  return ctx;
}

function formStr(fd: FormData, key: string): string {
  return String(fd.get(key) ?? "").trim();
}

// ---------- Facilities ----------

export async function createFacilityAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const ctx = await authed();
  if (!("user" in ctx)) return ctx;
  const name = formStr(fd, "name");
  const kind = formStr(fd, "kind") || "mixed";
  if (!name) return { ok: false, message: "Give the facility a name." };
  try {
    await createFacility(getDb(), ctx, {
      name,
      kind,
      address: formStr(fd, "address") || undefined,
      phone: formStr(fd, "phone") || undefined,
    });
  } catch (e) {
    return toActionState(e);
  }
  revalidatePath("/app/facilities");
  redirect("/app/facilities");
}

export async function updateFacilityAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const ctx = await authed();
  if (!("user" in ctx)) return ctx;
  const id = formStr(fd, "id");
  const name = formStr(fd, "name");
  if (!id || !name) return { ok: false, message: "Give the facility a name." };
  try {
    await updateFacility(getDb(), ctx, id, {
      name,
      kind: formStr(fd, "kind") || "mixed",
      address: formStr(fd, "address") || undefined,
      phone: formStr(fd, "phone") || undefined,
    });
  } catch (e) {
    return toActionState(e);
  }
  revalidatePath("/app/facilities");
  redirect("/app/facilities");
}

export async function deleteFacilityAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const ctx = await authed();
  if (!("user" in ctx)) return ctx;
  const id = formStr(fd, "id");
  if (!id) return { ok: false, message: "Choose a facility first." };
  try {
    await deleteFacility(getDb(), ctx, id);
  } catch (e) {
    return toActionState(e);
  }
  revalidatePath("/app/facilities");
  return okState("Facility deleted.");
}

// ---------- Locations & departments ----------

export async function createLocationAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const ctx = await authed();
  if (!("user" in ctx)) return ctx;
  const facilityId = formStr(fd, "facilityId");
  const name = formStr(fd, "name");
  const kind = formStr(fd, "kind") || "unit";
  if (!facilityId || !name) return { ok: false, message: "Choose a facility and give the location a name." };
  try {
    await createLocation(getDb(), ctx, { facilityId, name, kind });
  } catch (e) {
    return toActionState(e);
  }
  revalidatePath("/app/locations");
  return okState("Location added.");
}

export async function createDepartmentAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const ctx = await authed();
  if (!("user" in ctx)) return ctx;
  const facilityId = formStr(fd, "facilityId");
  const name = formStr(fd, "name");
  if (!facilityId || !name) return { ok: false, message: "Choose a facility and give the department a name." };
  try {
    await createDepartment(getDb(), ctx, { facilityId, name });
  } catch (e) {
    return toActionState(e);
  }
  revalidatePath("/app/departments");
  return okState("Department added.");
}

// ---------- Tasks ----------

export async function createTaskAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const ctx = await authed();
  if (!("user" in ctx)) return ctx;
  const title = formStr(fd, "title");
  if (!title) return { ok: false, message: "Give the task a title." };
  const dueRaw = formStr(fd, "dueAt");
  let dueAt: Date | null = null;
  if (dueRaw) {
    dueAt = new Date(dueRaw);
    if (Number.isNaN(dueAt.getTime())) return { ok: false, message: "That due date does not look right." };
  }
  try {
    await createTask(getDb(), ctx, {
      title,
      description: formStr(fd, "description") || undefined,
      priority: formStr(fd, "priority") || "medium",
      module: formStr(fd, "module") || "shared",
      facilityId: formStr(fd, "facilityId") || undefined,
      dueAt,
      assigneeId: formStr(fd, "assigneeId") || undefined,
      originShift: formStr(fd, "originShift") || undefined,
      relatedEntityType: formStr(fd, "relatedEntityType") || undefined,
      relatedEntityId: formStr(fd, "relatedEntityId") || undefined,
    });
  } catch (e) {
    return toActionState(e);
  }
  revalidatePath("/app/tasks");
  redirect("/app/tasks");
}

export async function transitionTaskAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const ctx = await authed();
  if (!("user" in ctx)) return ctx;
  const id = formStr(fd, "id");
  const transition = formStr(fd, "transition") as TaskTransition;
  if (!id || !transition) return { ok: false, message: "Choose a task and an action." };
  try {
    await transitionTask(getDb(), ctx, id, transition, {
      note: formStr(fd, "note") || undefined,
      assigneeId: formStr(fd, "assigneeId") || undefined,
      originShift: formStr(fd, "originShift") || undefined,
    });
  } catch (e) {
    return toActionState(e);
  }
  revalidatePath("/app/tasks");
  return okState("Task updated.");
}

// ---------- Documents ----------

export async function uploadDocumentAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const ctx = await authed();
  if (!("user" in ctx)) return ctx;
  if (!isStorageConfigured()) {
    return { ok: false, message: "Document storage is not set up yet — ask your Organization Admin to create the private documents bucket and set the storage keys (see HOSTED-DB-WIRING.md)." };
  }
  const title = formStr(fd, "title");
  const file = fd.get("file");
  if (!title) return { ok: false, message: "Give the document a title." };
  if (!(file instanceof File) || file.size === 0) return { ok: false, message: "Choose a file to upload." };
  if (file.size > MAX_FILE_BYTES) return { ok: false, message: "That file is over the 10 MB limit." };
  const db = getDb();
  const facilityId = formStr(fd, "facilityId") || null;
  try {
    const bytes = Buffer.from(await file.arrayBuffer());
    const sha = sha256Hex(bytes);
    const docId = crypto.randomUUID();
    // Bytes first (private bucket), then the metadata row + local AI
    // processing in one transaction. If the DB step fails the bytes
    // are orphaned in the bucket — a storage-only object, never a
    // document row without bytes.
    const storagePath = await uploadDocumentBytes(ctx.user.organizationId, docId, 1, bytes, file.type || "application/octet-stream");
    const { text, note } = await extractTextFromUpload(bytes, file.type || "", file.name);
    await db.$transaction(async (tx) => {
      await createDocumentRecordInTx(tx, ctx, {
        id: docId,
        title,
        facilityId,
        fileName: file.name,
        mimeType: file.type || "application/octet-stream",
        byteSize: file.size,
        sha256: sha,
        storagePath,
      });
      await processDocument(tx, ctx, docId, text, note);
    });
    revalidatePath("/app/documents");
    redirect(`/app/documents/${docId}`);
  } catch (e) {
    return toActionState(e);
  }
}

// ---------- Workflows ----------

export async function createWorkflowTemplateAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const ctx = await authed();
  if (!("user" in ctx)) return ctx;
  const name = formStr(fd, "name");
  const module = formStr(fd, "module") || "shared";
  const steps = formStr(fd, "steps")
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);
  if (!name) return { ok: false, message: "Give the template a name." };
  try {
    await createTemplate(getDb(), ctx, { name, module, description: formStr(fd, "description") || undefined, steps });
  } catch (e) {
    return toActionState(e);
  }
  revalidatePath("/app/workflows");
  redirect("/app/workflows");
}

export async function startWorkflowAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const ctx = await authed();
  if (!("user" in ctx)) return ctx;
  const templateId = formStr(fd, "templateId");
  if (!templateId) return { ok: false, message: "Choose a template first." };
  try {
    const { id } = await startWorkflow(getDb(), ctx, {
      templateId,
      facilityId: formStr(fd, "facilityId") || undefined,
      documentId: formStr(fd, "documentId") || undefined,
    });
    revalidatePath("/app/workflows");
    redirect(`/app/workflows/${id}`);
  } catch (e) {
    return toActionState(e);
  }
}

export async function advanceWorkflowAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const ctx = await authed();
  if (!("user" in ctx)) return ctx;
  const id = formStr(fd, "id");
  if (!id) return { ok: false, message: "Choose a workflow first." };
  try {
    await advanceWorkflow(getDb(), ctx, id);
  } catch (e) {
    return toActionState(e);
  }
  revalidatePath("/app/workflows");
  return okState("Workflow moved to the next step.");
}

export async function completeWorkflowAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const ctx = await authed();
  if (!("user" in ctx)) return ctx;
  const id = formStr(fd, "id");
  if (!id) return { ok: false, message: "Choose a workflow first." };
  try {
    await completeWorkflow(getDb(), ctx, id);
  } catch (e) {
    return toActionState(e);
  }
  revalidatePath("/app/workflows");
  return okState("Workflow completed.");
}

export async function cancelWorkflowAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const ctx = await authed();
  if (!("user" in ctx)) return ctx;
  const id = formStr(fd, "id");
  const reason = formStr(fd, "reason");
  if (!id || !reason) return { ok: false, message: "Say why this workflow is cancelled." };
  try {
    await cancelWorkflow(getDb(), ctx, id, reason);
  } catch (e) {
    return toActionState(e);
  }
  revalidatePath("/app/workflows");
  return okState("Workflow cancelled.");
}

// ---------- Document review ----------

export async function reviewAiResultAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const ctx = await authed();
  if (!("user" in ctx)) return ctx;
  const resultId = formStr(fd, "resultId");
  const fieldKey = formStr(fd, "fieldKey");
  const value = formStr(fd, "value");
  if (!resultId || !fieldKey || !value) return { ok: false, message: "Fill in the field value before verifying it." };
  try {
    await reviewAiResult(getDb(), ctx, resultId, { fieldKey, value });
  } catch (e) {
    return toActionState(e);
  }
  revalidatePath("/app/documents");
  return okState("Field verified.");
}

export async function confirmDocumentAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const ctx = await authed();
  if (!("user" in ctx)) return ctx;
  const id = formStr(fd, "id");
  if (!id) return { ok: false, message: "Choose a document first." };
  try {
    await confirmDocument(getDb(), ctx, id);
  } catch (e) {
    return toActionState(e);
  }
  revalidatePath("/app/documents");
  return okState("Document confirmed — verified.");
}

export async function fileDocumentAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const ctx = await authed();
  if (!("user" in ctx)) return ctx;
  const id = formStr(fd, "id");
  if (!id) return { ok: false, message: "Choose a document first." };
  try {
    await fileDocument(getDb(), ctx, id);
  } catch (e) {
    return toActionState(e);
  }
  revalidatePath("/app/documents");
  return okState("Document filed.");
}

// ---------- Notifications ----------

export async function markNotificationReadAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const ctx = await authed();
  if (!("user" in ctx)) return ctx;
  const id = formStr(fd, "id");
  if (!id) return { ok: false, message: "Choose a notification first." };
  try {
    await markNotificationRead(getDb(), ctx, id);
  } catch (e) {
    return toActionState(e);
  }
  revalidatePath("/app/notifications");
  revalidatePath("/app/inbox");
  return okState("Marked as read.");
}

export async function markAllNotificationsReadAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const ctx = await authed();
  if (!("user" in ctx)) return ctx;
  try {
    const n = await markAllNotificationsRead(getDb(), ctx);
    revalidatePath("/app/notifications");
    revalidatePath("/app/inbox");
    return okState(n === 0 ? "Nothing unread." : `${n} ${n === 1 ? "notification" : "notifications"} marked as read.`);
  } catch (e) {
    return toActionState(e);
  }
}

// ---------- Referrals (Phase 3) ----------

export async function createReferralAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const ctx = await authed();
  if (!("user" in ctx)) return ctx;
  const documentId = formStr(fd, "documentId");
  if (!documentId) return { ok: false, message: "Choose a referral letter first." };
  try {
    const { referenceNo } = await createReferralFromDocument(getDb(), ctx, {
      documentId,
      referredTo: formStr(fd, "referredTo") || undefined,
      referringPhysician: formStr(fd, "referringPhysician") || undefined,
      reason: formStr(fd, "reason") || undefined,
      urgency: formStr(fd, "urgency") || undefined,
      referralDate: formStr(fd, "referralDate") || undefined,
      referenceNo: formStr(fd, "referenceNo") || undefined,
      patientName: formStr(fd, "patientName") || undefined,
      patientAgeYears: formStr(fd, "patientAgeYears") ? Number(formStr(fd, "patientAgeYears")) || null : null,
    });
    revalidatePath("/app/clinics");
    revalidatePath("/app/documents");
    revalidatePath("/app/inbox");
    return okState(`Referral ${referenceNo} created.`);
  } catch (e) {
    return toActionState(e);
  }
}

export async function updateReferralAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const ctx = await authed();
  if (!("user" in ctx)) return ctx;
  const id = formStr(fd, "id");
  if (!id) return { ok: false, message: "Choose a referral first." };
  try {
    await updateReferral(getDb(), ctx, id, {
      referredTo: formStr(fd, "referredTo") || undefined,
      referringPhysician: formStr(fd, "referringPhysician") || undefined,
      reason: formStr(fd, "reason") || undefined,
      urgency: formStr(fd, "urgency") || undefined,
      referralDate: formStr(fd, "referralDate") || undefined,
      targetDate: formStr(fd, "targetDate") || undefined,
    });
  } catch (e) {
    return toActionState(e);
  }
  revalidatePath("/app/clinics");
  revalidatePath(`/app/clinics/referrals/${id}`);
  return okState("Referral updated.");
}

export async function recordFollowUpAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const ctx = await authed();
  if (!("user" in ctx)) return ctx;
  const id = formStr(fd, "id");
  const type = formStr(fd, "type");
  const note = formStr(fd, "note");
  if (!id || !type || !note) return { ok: false, message: "Choose a follow-up type and write a short note." };
  if (!FOLLOW_UP_TYPES.includes(type as (typeof FOLLOW_UP_TYPES)[number])) {
    return { ok: false, message: "Choose a follow-up type from the list." };
  }
  const scheduledRaw = formStr(fd, "scheduledAt");
  let scheduledAt: Date | null = null;
  if (scheduledRaw) {
    scheduledAt = new Date(scheduledRaw);
    if (Number.isNaN(scheduledAt.getTime())) return { ok: false, message: "That appointment date and time does not look right." };
  }
  try {
    await recordFollowUp(getDb(), ctx, id, {
      type,
      note,
      appointment:
        type === "Appointment booked"
          ? { specialistName: formStr(fd, "specialistName"), scheduledAt: scheduledAt as Date, location: formStr(fd, "location") || undefined }
          : undefined,
    });
  } catch (e) {
    return toActionState(e);
  }
  revalidatePath("/app/clinics");
  revalidatePath(`/app/clinics/referrals/${id}`);
  return okState("Follow-up recorded.");
}

export async function completeReferralAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const ctx = await authed();
  if (!("user" in ctx)) return ctx;
  const id = formStr(fd, "id");
  if (!id) return { ok: false, message: "Choose a referral first." };
  try {
    await completeReferral(getDb(), ctx, id);
  } catch (e) {
    return toActionState(e);
  }
  revalidatePath("/app/clinics");
  revalidatePath(`/app/clinics/referrals/${id}`);
  return okState("Referral completed.");
}

export async function cancelReferralAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const ctx = await authed();
  if (!("user" in ctx)) return ctx;
  const id = formStr(fd, "id");
  const reason = formStr(fd, "reason");
  if (!id || !reason) return { ok: false, message: "Say why this referral is cancelled." };
  try {
    await cancelReferral(getDb(), ctx, id, reason);
  } catch (e) {
    return toActionState(e);
  }
  revalidatePath("/app/clinics");
  revalidatePath(`/app/clinics/referrals/${id}`);
  return okState("Referral cancelled.");
}

export async function reopenReferralAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const ctx = await authed();
  if (!("user" in ctx)) return ctx;
  const id = formStr(fd, "id");
  const reason = formStr(fd, "reason");
  if (!id || !reason) return { ok: false, message: "Say why this referral is reopened." };
  try {
    await reopenReferral(getDb(), ctx, id, reason);
  } catch (e) {
    return toActionState(e);
  }
  revalidatePath("/app/clinics");
  revalidatePath(`/app/clinics/referrals/${id}`);
  return okState("Referral reopened.");
}

// ---------- Observations + handovers (Phase 4) ----------

export async function recordObservationAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const ctx = await authed();
  if (!("user" in ctx)) return ctx;
  const residentReferenceId = formStr(fd, "residentReferenceId");
  const topics = fd.getAll("topics").map((v) => String(v));
  const flags = fd.getAll("flags").map((v) => String(v));
  const note = formStr(fd, "note");
  if (!residentReferenceId) return { ok: false, message: "Choose a resident first." };
  const db = getDb();
  try {
    const { id, status } = await recordObservation(db, ctx, {
      residentReferenceId,
      topics,
      flags,
      note: note || undefined,
      shiftLabel: formStr(fd, "shiftLabel") || undefined,
    });
    // Wizard step 3: an optional follow-up task, same save.
    if (formStr(fd, "followUp") === "on") {
      const howSoon = formStr(fd, "howSoon") || "Today";
      const title = formStr(fd, "followUpTitle") || "Follow up on an observation";
      const facilityId = (await db.ltcObservation.findUnique({ where: { id }, select: { facilityId: true } }))?.facilityId;
      await createTask(db, ctx, {
        title,
        description: note ? `Follow-up on an observation: ${note}`.slice(0, 500) : "Follow-up on an observation.",
        priority: flags.includes("Fall") ? "urgent" : "medium",
        module: "ltc",
        facilityId,
        dueAt: dueDateForHowSoon(howSoon),
        assigneeId: formStr(fd, "assigneeId") || undefined,
        relatedEntityType: "observation",
        relatedEntityId: id,
      });
      revalidatePath("/app/tasks");
    }
    revalidatePath("/app/ltc");
    revalidatePath("/app/inbox");
    return okState(
      status === "reviewed"
        ? "Observation saved — routine, no flags, so it is complete. Add another, or open the handover."
        : "Observation saved — it is waiting for a Facility Manager or Organization Admin to review it.",
    );
  } catch (e) {
    return toActionState(e);
  }
}

export async function reviewObservationAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const ctx = await authed();
  if (!("user" in ctx)) return ctx;
  const id = formStr(fd, "id");
  const decision = formStr(fd, "decision");
  if (!id || !decision) return { ok: false, message: "Choose what happens next: no action, create a follow-up task, or escalate." };
  try {
    await reviewObservation(getDb(), ctx, id, {
      decision,
      attentionLevel: formStr(fd, "attentionLevel") || undefined,
      reviewNote: formStr(fd, "reviewNote") || undefined,
    });
  } catch (e) {
    return toActionState(e);
  }
  revalidatePath("/app/ltc");
  revalidatePath(`/app/ltc/observations/${id}`);
  revalidatePath("/app/inbox");
  return okState("Observation reviewed.");
}

export async function updateObservationAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const ctx = await authed();
  if (!("user" in ctx)) return ctx;
  const id = formStr(fd, "id");
  if (!id) return { ok: false, message: "Choose an observation first." };
  try {
    await updateObservation(getDb(), ctx, id, {
      topics: fd.getAll("topics").map((v) => String(v)),
      flags: fd.getAll("flags").map((v) => String(v)),
      note: formStr(fd, "note") || undefined,
      editReason: formStr(fd, "editReason") || undefined,
    });
  } catch (e) {
    return toActionState(e);
  }
  revalidatePath("/app/ltc");
  revalidatePath(`/app/ltc/observations/${id}`);
  return okState("Observation updated.");
}

export async function closeObservationAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const ctx = await authed();
  if (!("user" in ctx)) return ctx;
  const id = formStr(fd, "id");
  if (!id) return { ok: false, message: "Choose an observation first." };
  try {
    await closeObservation(getDb(), ctx, id);
  } catch (e) {
    return toActionState(e);
  }
  revalidatePath("/app/ltc");
  revalidatePath(`/app/ltc/observations/${id}`);
  return okState("Observation closed.");
}

export async function reopenObservationAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const ctx = await authed();
  if (!("user" in ctx)) return ctx;
  const id = formStr(fd, "id");
  const reason = formStr(fd, "reason");
  if (!id || !reason) return { ok: false, message: "Say why this observation is reopened." };
  try {
    await reopenObservation(getDb(), ctx, id, reason);
  } catch (e) {
    return toActionState(e);
  }
  revalidatePath("/app/ltc");
  revalidatePath(`/app/ltc/observations/${id}`);
  return okState("Observation reopened.");
}

export async function compileHandoverAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const ctx = await authed();
  if (!("user" in ctx)) return ctx;
  const facilityId = formStr(fd, "facilityId");
  const shiftDateRaw = formStr(fd, "shiftDate");
  const outgoingShift = formStr(fd, "outgoingShift");
  if (!facilityId || !shiftDateRaw || !outgoingShift) {
    return { ok: false, message: "Choose a facility, a date and the outgoing shift." };
  }
  const shiftDate = new Date(`${shiftDateRaw}T00:00:00.000Z`);
  if (Number.isNaN(shiftDate.getTime())) return { ok: false, message: "That date does not look right." };
  try {
    const { id } = await compileHandover(getDb(), ctx, {
      facilityId,
      shiftDate,
      outgoingShift,
      supervisorNote: formStr(fd, "supervisorNote") || undefined,
    });
    revalidatePath("/app/ltc/handovers");
    redirect(`/app/ltc/handovers/${id}`);
  } catch (e) {
    return toActionState(e);
  }
}

export async function acknowledgeHandoverItemAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const ctx = await authed();
  if (!("user" in ctx)) return ctx;
  const id = formStr(fd, "id");
  const itemKey = formStr(fd, "itemKey");
  if (!id || !itemKey) return { ok: false, message: "Choose a handover item first." };
  try {
    await acknowledgeHandoverItem(getDb(), ctx, id, itemKey);
  } catch (e) {
    return toActionState(e);
  }
  revalidatePath(`/app/ltc/handovers/${id}`);
  return okState("Item acknowledged.");
}

export async function signHandoverOutgoingAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const ctx = await authed();
  if (!("user" in ctx)) return ctx;
  const id = formStr(fd, "id");
  if (!id) return { ok: false, message: "Choose a handover first." };
  try {
    await signHandoverOutgoing(getDb(), ctx, id);
  } catch (e) {
    return toActionState(e);
  }
  revalidatePath(`/app/ltc/handovers/${id}`);
  return okState("Outgoing signature recorded.");
}

export async function signHandoverIncomingAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const ctx = await authed();
  if (!("user" in ctx)) return ctx;
  const id = formStr(fd, "id");
  if (!id) return { ok: false, message: "Choose a handover first." };
  try {
    await signHandoverIncoming(getDb(), ctx, id);
  } catch (e) {
    return toActionState(e);
  }
  revalidatePath(`/app/ltc/handovers/${id}`);
  return okState("Handover signed — it is now locked.");
}

export async function recordHandoverCorrectionAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const ctx = await authed();
  if (!("user" in ctx)) return ctx;
  const id = formStr(fd, "id");
  const residentReferenceId = formStr(fd, "residentReferenceId");
  const note = formStr(fd, "note");
  if (!id || !residentReferenceId || !note) {
    return { ok: false, message: "Choose a resident and write what the correction is." };
  }
  try {
    await recordHandoverCorrection(getDb(), ctx, id, {
      residentReferenceId,
      topics: fd.getAll("topics").map((v) => String(v)),
      flags: fd.getAll("flags").map((v) => String(v)),
      note,
    });
  } catch (e) {
    return toActionState(e);
  }
  revalidatePath(`/app/ltc/handovers/${id}`);
  return okState("Correction recorded as a new observation — the signed handover is unchanged.");
}

// ---------- Create a task from an inbox item ----------

export async function createTaskFromInboxAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const ctx = await authed();
  if (!("user" in ctx)) return ctx;
  const sourceId = formStr(fd, "sourceId");
  const sourceType = formStr(fd, "sourceType");
  if (!sourceId || !sourceType) return { ok: false, message: "Choose an inbox item first." };
  const db = getDb();
  try {
    const items = await getInboxItems(db, ctx, { module: "all" });
    const item = items.find((i) => i.sourceId === sourceId && i.sourceType === sourceType);
    if (!item) return { ok: false, message: "That inbox item is no longer there." };
    const link = relatedLinkForInboxItem(item);
    await createTask(db, ctx, {
      title: `Follow up: ${item.title}`.slice(0, 200),
      description: `From the inbox (${item.kind}): ${item.summary}`.slice(0, 500),
      module: item.module === "shared" ? "shared" : item.module,
      facilityId: item.facilityId ?? undefined,
      relatedEntityType: link?.type,
      relatedEntityId: link?.id,
    });
  } catch (e) {
    return toActionState(e);
  }
  revalidatePath("/app/tasks");
  revalidatePath("/app/inbox");
  return okState("Follow-up task created.");
}
