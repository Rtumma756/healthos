"use client";

import { useState } from "react";
import { ActionForm } from "@/components/action-form";
import type { ActionState } from "@/lib/action-helpers";
import { inputCls } from "@/app/auth/ui";

export function DepartmentForm({
  action,
  facilities,
}: {
  action: (prev: ActionState, fd: FormData) => Promise<ActionState>;
  facilities: { id: string; name: string }[];
}) {
  const [facilityId, setFacilityId] = useState(facilities[0]?.id ?? "");
  const [name, setName] = useState("");
  return (
    <ActionForm action={action} submitLabel="Add department">
      <div className="mb-3">
        <label htmlFor="dep-facility" className="mb-1 block text-sm font-semibold text-ink">Facility</label>
        <select id="dep-facility" name="facilityId" value={facilityId} onChange={(e) => setFacilityId(e.target.value)} className={inputCls}>
          {facilities.map((f) => (
            <option key={f.id} value={f.id}>{f.name}</option>
          ))}
        </select>
      </div>
      <div className="mb-3">
        <label htmlFor="dep-name" className="mb-1 block text-sm font-semibold text-ink">Name</label>
        <input id="dep-name" name="name" value={name} onChange={(e) => setName(e.target.value)} className={inputCls} placeholder="Nursing" required />
      </div>
    </ActionForm>
  );
}
