// Controlled facility form — values survive a failed submit.
"use client";

import { useState } from "react";
import { ActionForm } from "@/components/action-form";
import type { ActionState } from "@/lib/action-helpers";
import { inputCls } from "@/app/auth/ui";

const fieldCls = "mb-3";
const labelCls = "mb-1 block text-sm font-semibold text-ink";

export function FacilityForm({
  action,
  submitLabel,
  initial,
}: {
  action: (prev: ActionState, fd: FormData) => Promise<ActionState>;
  submitLabel: string;
  initial?: { id?: string; name?: string; kind?: string; address?: string; phone?: string };
}) {
  const [name, setName] = useState(initial?.name ?? "");
  const [kind, setKind] = useState(initial?.kind ?? "mixed");
  const [address, setAddress] = useState(initial?.address ?? "");
  const [phone, setPhone] = useState(initial?.phone ?? "");
  return (
    <ActionForm action={action} submitLabel={submitLabel}>
      {initial?.id ? <input type="hidden" name="id" value={initial.id} /> : null}
      <div className={fieldCls}>
        <label htmlFor="fac-name" className={labelCls}>Name</label>
        <input id="fac-name" name="name" value={name} onChange={(e) => setName(e.target.value)} className={inputCls} placeholder="Maple Grove LTC" required />
      </div>
      <div className={fieldCls}>
        <label htmlFor="fac-kind" className={labelCls}>Type</label>
        <select id="fac-kind" name="kind" value={kind} onChange={(e) => setKind(e.target.value)} className={inputCls}>
          <option value="clinic">Clinic</option>
          <option value="ltc">Long-term care home</option>
          <option value="mixed">Clinic + LTC</option>
        </select>
      </div>
      <div className={fieldCls}>
        <label htmlFor="fac-address" className={labelCls}>Address (optional)</label>
        <input id="fac-address" name="address" value={address} onChange={(e) => setAddress(e.target.value)} className={inputCls} />
      </div>
      <div className={fieldCls}>
        <label htmlFor="fac-phone" className={labelCls}>Phone (optional)</label>
        <input id="fac-phone" name="phone" value={phone} onChange={(e) => setPhone(e.target.value)} className={inputCls} />
      </div>
    </ActionForm>
  );
}
