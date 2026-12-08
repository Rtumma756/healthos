"use client";

import { useState } from "react";
import { ActionForm } from "@/components/action-form";
import type { ActionState } from "@/lib/action-helpers";
import { inputCls } from "@/app/auth/ui";

export function TaskForm({
  action,
  facilities,
  people,
  initial,
}: {
  action: (prev: ActionState, fd: FormData) => Promise<ActionState>;
  facilities: { id: string; name: string }[];
  // Phase 2 (D8 fix): each person carries the facilities they can
  // work at, so the assignee list follows the chosen facility.
  people: { id: string; name: string; facilityIds: string[] }[];
  // Follow-up prefill (from a document / task / workflow / inbox
  // message / referral / observation): the new task is created
  // linked to that record.
  initial?: {
    title?: string;
    facilityId?: string;
    module?: string;
    relatedEntityType?: string;
    relatedEntityId?: string;
    relatedLabel?: string;
  };
}) {
  const [title, setTitle] = useState(initial?.title ?? "");
  const [description, setDescription] = useState("");
  const [priority, setPriority] = useState("medium");
  const [module, setModule] = useState(initial?.module ?? "shared");
  const [facilityId, setFacilityId] = useState(initial?.facilityId ?? "");
  const [assigneeId, setAssigneeId] = useState("");
  // Only people with access to the chosen facility (or an
  // organisation-wide task, where everyone is in scope).
  const scopedPeople = facilityId
    ? people.filter((p) => p.facilityIds.includes(facilityId))
    : people;
  const [dueAt, setDueAt] = useState("");
  return (
    <ActionForm action={action} submitLabel="Add task">
      {initial?.relatedEntityType && initial?.relatedEntityId ? (
        <>
          <input type="hidden" name="relatedEntityType" value={initial.relatedEntityType} />
          <input type="hidden" name="relatedEntityId" value={initial.relatedEntityId} />
          <p className="mb-3 text-sm text-ink-2">
            Linked to: <b>{initial.relatedLabel ?? initial.relatedEntityType}</b>
          </p>
        </>
      ) : null}
      <div className="mb-3">
        <label htmlFor="task-title" className="mb-1 block text-sm font-semibold text-ink">Title</label>
        <input id="task-title" name="title" value={title} onChange={(e) => setTitle(e.target.value)} className={inputCls} placeholder="e.g. Follow up on a referral" required />
      </div>
      <div className="mb-3">
        <label htmlFor="task-desc" className="mb-1 block text-sm font-semibold text-ink">Details (optional)</label>
        <textarea id="task-desc" name="description" value={description} onChange={(e) => setDescription(e.target.value)} className={inputCls} rows={2} />
      </div>
      <div className="grid gap-3 min-[600px]:grid-cols-2">
        <div className="mb-3">
          <label htmlFor="task-priority" className="mb-1 block text-sm font-semibold text-ink">Priority</label>
          <select id="task-priority" name="priority" value={priority} onChange={(e) => setPriority(e.target.value)} className={inputCls}>
            <option value="low">Low</option>
            <option value="medium">Medium</option>
            <option value="high">High</option>
            <option value="urgent">Urgent</option>
          </select>
        </div>
        <div className="mb-3">
          <label htmlFor="task-module" className="mb-1 block text-sm font-semibold text-ink">Module</label>
          <select id="task-module" name="module" value={module} onChange={(e) => setModule(e.target.value)} className={inputCls}>
            <option value="shared">Shared</option>
            <option value="clinic">Clinic Operations</option>
            <option value="ltc">LTC Operations</option>
          </select>
        </div>
        <div className="mb-3">
          <label htmlFor="task-facility" className="mb-1 block text-sm font-semibold text-ink">Facility (optional)</label>
          <select id="task-facility" name="facilityId" value={facilityId} onChange={(e) => setFacilityId(e.target.value)} className={inputCls}>
            <option value="">Organisation-wide</option>
            {facilities.map((f) => (
              <option key={f.id} value={f.id}>{f.name}</option>
            ))}
          </select>
        </div>
        <div className="mb-3">
          <label htmlFor="task-assignee" className="mb-1 block text-sm font-semibold text-ink">Assign to (optional) — only people with access to the facility</label>
          <select id="task-assignee" name="assigneeId" value={assigneeId} onChange={(e) => setAssigneeId(e.target.value)} className={inputCls}>
            <option value="">Needs an owner</option>
            {scopedPeople.map((p) => (
              <option key={p.id} value={p.id}>{p.name}</option>
            ))}
          </select>
        </div>
      </div>
      <div className="mb-3">
        <label htmlFor="task-due" className="mb-1 block text-sm font-semibold text-ink">Due date (optional)</label>
        <input id="task-due" name="dueAt" type="date" value={dueAt} onChange={(e) => setDueAt(e.target.value)} className={inputCls} />
      </div>
    </ActionForm>
  );
}
