// Upload a document — Phase 2. Files go to the private Supabase
// `documents` bucket (never localStorage, never the filesystem).
// When storage is not configured the page says so plainly and offers
// no upload form — never a silent failure. 10 MB per-file limit.
// .txt/.md are read fully; readable PDFs are read with a free pure-JS
// reader; anything else is stored with its metadata and labelled
// honestly as "text extraction unavailable".
"use client";

import { useState } from "react";
import Link from "next/link";
import { ActionForm } from "@/components/action-form";
import { Callout, Card, PageHeader } from "@/components/ui";
import { uploadDocumentAction } from "@/lib/actions";
import type { ActionState } from "@/lib/action-helpers";
import { inputCls } from "@/app/auth/ui";

export default function UploadDocumentForm({
  storageConfigured,
  facilities,
}: {
  storageConfigured: boolean;
  facilities: { id: string; name: string }[];
}) {
  const [title, setTitle] = useState("");
  const [facilityId, setFacilityId] = useState("");
  if (!storageConfigured) {
    return (
      <div>
        <PageHeader
          title="Upload a document"
          sub="Upload → read → human review → file."
          action={<Link href="/app/documents" className="text-sm font-semibold text-accent">← All documents</Link>}
        />
        <Card className="max-w-2xl p-4">
          <Callout tone="warn">
            Document storage is not set up yet. The private documents bucket and its keys still need to be created — see HOSTED-DB-WIRING.md
            (Supabase dashboard: create the private <b>documents</b> bucket, then set NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY
            on the Vercel project). Uploads are paused until then — nothing is stored anywhere else.
          </Callout>
          <p className="mt-3 text-sm text-ink-2">
            Meanwhile, the seeded demo documents on the Documents page show the full review flow: classification, extracted fields, human
            verification, and filing.
          </p>
        </Card>
      </div>
    );
  }
  return (
    <div>
      <PageHeader
        title="Upload a document"
        sub="Upload → read → human review → file. The file is stored in the private documents bucket; the text is read by the local engine only — no external AI provider."
        action={<Link href="/app/documents" className="text-sm font-semibold text-accent">← All documents</Link>}
      />
      <Card className="max-w-2xl p-4">
        <ActionForm action={uploadDocumentAction as (prev: ActionState, fd: FormData) => Promise<ActionState>} submitLabel="Upload and read document" pendingLabel="Uploading…">
          <div className="mb-3">
            <label htmlFor="doc-title" className="mb-1 block text-sm font-semibold text-ink">Title</label>
            <input id="doc-title" name="title" value={title} onChange={(e) => setTitle(e.target.value)} className={inputCls} placeholder="e.g. Referral letter — cardiology" required />
          </div>
          <div className="mb-3">
            <label htmlFor="doc-facility" className="mb-1 block text-sm font-semibold text-ink">Facility</label>
            <select id="doc-facility" name="facilityId" value={facilityId} onChange={(e) => setFacilityId(e.target.value)} className={inputCls}>
              <option value="">Organisation-wide</option>
              {facilities.map((f) => (
                <option key={f.id} value={f.id}>{f.name}</option>
              ))}
            </select>
          </div>
          <div className="mb-3">
            <label htmlFor="doc-file" className="mb-1 block text-sm font-semibold text-ink">File (max 10 MB)</label>
            <input id="doc-file" name="file" type="file" accept=".txt,.md,.pdf,.doc,.docx" className={inputCls} required />
            <p className="mt-1 text-sm text-ink-2">.txt and .md files are read fully. Readable PDFs are read too. Other files are stored with their details and labelled honestly.</p>
          </div>
        </ActionForm>
      </Card>
    </div>
  );
}
