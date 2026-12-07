"use client";

import { useState } from "react";
import { ActionForm } from "@/components/action-form";
import type { ActionState } from "@/lib/action-helpers";
import { inputCls } from "@/app/auth/ui";

export function LocationForm({
  action,
  facilities,
}: {
  action: (prev: ActionState, fd: FormData) => Promise<ActionState>;
  facilities: { id: string; name: string }[];
}) {
  const [facilityId, setFacilityId] = useState(facilities[0]?.id ?? "");
  const [name, setName] = useState("");
  const [kind, setKind] = useState("unit");
  return (
    <ActionForm action={action} submitLabel="Add location">
      <div className="mb-3">
        <label htmlFor="loc-facility" className="mb-1 block text-sm font-semibold text-ink">Facility</label>
        <select id="loc-facility" name="facilityId" value={facilityId} onChange={(e) => setFacilityId(e.target.value)} className={inputCls}>
          {facilities.map((f) => (
            <option key={f.id} value={f.id}>{f.name}</option>
          ))}
        </select>
      </div>
      <div className="mb-3">
        <label htmlFor="loc-name" className="mb-1 block text-sm font-semibold text-ink">Name</label>
        <input id="loc-name" name="name" value={name} onChange={(e) => setName(e.target.value)} className={inputCls} placeholder="Unit 2B" required />
      </div>
      <div className="mb-3">
        <label htmlFor="loc-kind" className="mb-1 block text-sm font-semibold text-ink">Type</label>
        <select id="loc-kind" name="kind" value={kind} onChange={(e) => setKind(e.target.value)} className={inputCls}>
          <option value="unit">Unit</option>
          <option value="wing">Wing</option>
          <option value="floor">Floor</option>
          <option value="room">Room</option>
          <option value="clinic-room">Clinic room</option>
        </select>
      </div>
    </ActionForm>
  );
}
