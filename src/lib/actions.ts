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
