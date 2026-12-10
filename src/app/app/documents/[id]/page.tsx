// Document detail — P6 + design-pack screen 2. The document on the
// left, what the system read on the right. Extracted fields are
// dashed + "Extracted"; verified fields are solid + "✓ Verified".
// Nothing is filed until a person confirms it. Details live in a
// right-side rail (ADO pattern): retention, versions, provenance,
// linked workflow and tasks, history.
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireSession } from "@/lib/session";
import { getDb } from "@/lib/db";
import { facilityIdsFor, requireFacilityAccess, requireOrgAccess } from "@/lib/access";
import { hasPermission } from "@/lib/permissions";
import { Callout, Card, EmptyState, PageHeader } from "@/components/ui";
import { StatusPill, Timeline } from "@/components/design-system";
import { taskPill } from "@/components/task-pill";
import { PersonCell } from "@/components/avatar";
import { durationLabel } from "@/lib/format";
import { formatDate, formatDateTime } from "@/lib/dates";
import { getSyncOriginForDocument } from "@/lib/services/integrations";
import { ActionForm } from "@/components/action-form";
import { confirmDocumentAction, createReferralAction, createTaskAction, fileDocumentAction, reviewAiResultAction } from "@/lib/actions";
import { getEntityAuditEvents } from "@/lib/services/audit-history";
import { listAssigneesForFacility } from "@/lib/services/assignees";
import { LOCAL_ENGINE } from "@/lib/ai/local-engine";
import type { ExtractedField } from "@/lib/ai/local-engine";

export const dynamic = "force-dynamic";

function statusPill(status: string) {
  if (status === "filed") return <StatusPill variant="success">Filed</StatusPill>;
  if (status === "verified") return <StatusPill variant="success">Verified</StatusPill>;
  if (status === "extracted") return <StatusPill variant="info">Extracted</StatusPill>;
  if (status === "classified") return <StatusPill variant="info">Classified</StatusPill>;
  return <StatusPill variant="warning">Received</StatusPill>;
}

function aiJobPill(status: string) {
  if (status === "succeeded") return <StatusPill variant="success">Succeeded</StatusPill>;
  if (status === "failed") return <StatusPill variant="danger">Failed</StatusPill>;
  if (status === "needs-review") return <StatusPill variant="warning">Needs review</StatusPill>;
  if (status === "running") return <StatusPill variant="info">Running</StatusPill>;
  return <StatusPill variant="neutral">{status}</StatusPill>;
}

function workflowPill(status: string) {
  if (status === "completed") return <StatusPill variant="success">Completed</StatusPill>;
  if (status === "cancelled") return <StatusPill variant="neutral">Cancelled</StatusPill>;
  if (status === "waiting") return <StatusPill variant="warning">Waiting</StatusPill>;
  if (status === "failed") return <StatusPill variant="danger">Failed</StatusPill>;
  return <StatusPill variant="info">Running</StatusPill>;
}

export default async function DocumentDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireSession();
  const db = getDb();
  const { id } = await params;
  const doc = await db.document.findUnique({
    where: { id },
    include: {
      facility: true,
      createdBy: true,
      versions: { orderBy: { versionNo: "desc" } },
      aiJobs: { include: { results: true }, orderBy: { createdAt: "asc" } },
    },
  });
  if (!doc) notFound();
  try {
    requireOrgAccess(ctx, doc.organizationId);
    const allowed = await facilityIdsFor(db, ctx);
    requireFacilityAccess(ctx, allowed, doc.facilityId);
  } catch {
    return <EmptyState title="You cannot view this document" body="This document belongs to another organisation or a facility you do not have access to." />;
  }
  const classificationJob = doc.aiJobs.find((j) => j.kind === "classification");
  const extractionJob = doc.aiJobs.find((j) => j.kind === "extraction");
  const extractionResult = extractionJob?.results[0];
  const output = (extractionResult?.output ?? {}) as {
    fields?: ExtractedField[];
    extractedText?: string | null;
    extractionNote?: string | null;
  };
  const fields = output.fields ?? [];
  const verifiedCount = fields.filter((f) => f.verified).length;
  const needsReview = doc.aiJobs.some((j) => j.status === "needs-review");
  // Phase 5: a synced document shows where it came from — system,
  // job, and time — with a link to the job.
  const syncOrigin = doc.source === "integration" ? await getSyncOriginForDocument(db, doc.id) : null;
  const canUpdate = hasPermission(ctx.user.roles, "documents", "update");
  const canCreateTasks = hasPermission(ctx.user.roles, "tasks", "create");
  // Follow-up form assignees: only people with access to this
  // document's facility (same D8 rule as the task form).
  const followUpPeople = canCreateTasks
    ? await listAssigneesForFacility(db, doc.organizationId, doc.facilityId)
    : [];
  const linkedWorkflows = await db.workflowInstance.findMany({
    where: { organizationId: doc.organizationId },
    include: { template: true },
    orderBy: { createdAt: "desc" },
    take: 5,
  });
  const myWorkflows = linkedWorkflows.filter(
    (w) => (w.context as { documentId?: string } | null)?.documentId === doc.id,
  );
  const linkedTasks = await db.task.findMany({
    where: { organizationId: doc.organizationId, relatedEntityType: "document", relatedEntityId: doc.id },
    orderBy: { createdAt: "desc" },
    take: 5,
    include: { assignee: true },
  });
  const jobIds = doc.aiJobs.map((j) => j.id);
  const history = await getEntityAuditEvents(
    db,
    ctx,
    "Document",
    doc.id,
    [
      ...jobIds.map((jid) => ({ entityType: "AiProcessingJob", entityId: jid })),
      ...(extractionResult ? [{ entityType: "AiProcessingResult", entityId: extractionResult.id }] : []),
    ],
  );
  const pastRetention = doc.retentionUntil ? doc.retentionUntil < new Date() : false;
  const openFor = durationLabel(doc.createdAt, new Date());
  // Phase 3: the referral-record button appears only on a verified /
  // filed referral letter. Otherwise the page names the missing step.
  const canCreateReferral = hasPermission(ctx.user.roles, "referrals", "create");
  const existingReferral =
    doc.classification === "referral"
      ? await db.clinicReferral.findUnique({ where: { documentId: doc.id }, select: { id: true, referenceNo: true } })
      : null;
  const fieldByKey = (key: string) => fields.find((f) => f.key === key);
  const letterDate = fieldByKey("date")?.correctedValue ?? fieldByKey("date")?.value ?? "";
  const letterReference = fieldByKey("reference")?.correctedValue ?? fieldByKey("reference")?.value ?? "";

  return (
    <div>
      <PageHeader
        title={doc.title}
        sub={`${doc.facility?.name ?? "Organisation-wide"} · received ${formatDateTime(doc.createdAt)} · uploaded by ${doc.createdBy?.name ?? "unknown"}`}
        action={<Link href="/app/documents" className="text-sm font-semibold text-accent">← All documents</Link>}
      />

      <div className="grid gap-4 min-[840px]:grid-cols-[minmax(0,1fr)_320px]">
        <div className="min-w-0 space-y-4">
          <Card className="p-4">
            <div className="flex flex-wrap items-center gap-2">
              {statusPill(doc.status)}
              {doc.classification ? <StatusPill variant="neutral">{doc.classification}</StatusPill> : null}
              {needsReview ? <StatusPill variant="warning">Needs human review</StatusPill> : null}
              {pastRetention ? <StatusPill variant="danger">Past retention — review</StatusPill> : null}
            </div>
            <p className="mt-3 text-sm text-ink-2">
              Processed locally — no external AI provider. Engine: {LOCAL_ENGINE.modelId}.{" "}
              {canUpdate
                ? "Nothing is filed until you confirm it."
                : "Nothing is filed until a Facility Manager or Organization Admin confirms it — your role can upload and read, but not verify."}
            </p>
            {syncOrigin ? (
              <p className="mt-3 text-sm">
                Received via sync — {syncOrigin.systemName} ·{" "}
                <Link href={`/app/integrations/${syncOrigin.connectionId}/jobs/${syncOrigin.jobId}`} className="font-semibold text-accent">
                  job {syncOrigin.jobId.slice(0, 8)}
                </Link>{" "}
                · {formatDateTime(syncOrigin.syncedAt)}
              </p>
            ) : null}
            {output.extractionNote ? (
              <div className="mt-3"><Callout tone="warn">{output.extractionNote}</Callout></div>
            ) : null}
            {extractionJob?.error ? (
              <div className="mt-3"><Callout tone="warn">{extractionJob.error}</Callout></div>
            ) : null}
          </Card>

          <Card className="p-4">
            <h2 className="text-h2">What the system read</h2>
            <p className="mt-1 text-sm text-ink-2">
              Category: <b>{classificationJob ? ((classificationJob.results[0]?.output as { classification?: string } | null)?.classification ?? "—") : "—"}</b>
              {" · "}Confidence:{" "}
              <b>
                {classificationJob?.results[0]?.confidence != null
                  ? `${Math.round(classificationJob.results[0].confidence * 100)}%`
                  : "—"}
              </b>
              {needsReview ? " — below the 70% review threshold, so a person must check it." : ""}
            </p>
            {fields.length > 0 ? (
              <p className="mt-2 text-sm font-semibold">
                {verifiedCount} of {fields.length} fields verified
              </p>
            ) : (
              <p className="mt-2 text-sm text-ink-2">No fields were extracted from this document.</p>
            )}
            <div className="mt-3 space-y-3">
              {fields.map((f) => (
                <div
                  key={f.key}
                  className={`rounded-lg border p-3 ${f.verified ? "border-good bg-good-bg" : "border-dashed border-border bg-white"}`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-sm font-semibold">{f.label}</span>
                    {f.verified ? (
                      <span className="inline-flex items-center gap-1 rounded-full border border-good bg-white px-2 py-0.5 text-xs font-bold text-good">✓ Verified</span>
                    ) : (
                      <span className="inline-flex items-center gap-1 rounded-full border border-dashed border-border bg-white px-2 py-0.5 text-xs font-bold text-ink-2">Extracted</span>
                    )}
                  </div>
                  <p className="mt-1 text-sm">{f.value}</p>
                  <p className="mt-1 text-xs text-ink-2">
                    Confidence {Math.round(f.confidence * 100)}% · Source: {f.source}
                    {f.correctedValue && f.correctedValue !== f.value ? ` · Corrected by a reviewer` : ""}
                  </p>
                  {canUpdate && !f.verified && extractionResult ? (
                    <div className="mt-2">
                      <ActionForm action={reviewAiResultAction} submitLabel="Verify this field" pendingLabel="Verifying…">
                        <input type="hidden" name="resultId" value={extractionResult.id} />
                        <input type="hidden" name="fieldKey" value={f.key} />
                        <label htmlFor={`field-${f.key}`} className="hos-label">
                          Correct the value if needed, then verify
                        </label>
                        <input
                          id={`field-${f.key}`}
                          name="value"
                          defaultValue={f.value}
                          className="hos-field mb-2"
                        />
                      </ActionForm>
                    </div>
                  ) : null}
                </div>
              ))}
            </div>
            {output.extractedText ? (
              <details className="mt-4">
                <summary className="cursor-pointer text-sm font-semibold text-accent">Read the extracted text</summary>
                <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap rounded-md bg-muted-surface p-3 text-xs">{output.extractedText}</pre>
              </details>
            ) : null}

            {canUpdate && doc.status !== "filed" && doc.status !== "verified" ? (
              <div className="mt-4 border-t border-border pt-4">
                <ActionForm action={confirmDocumentAction} submitLabel="Confirm and continue" pendingLabel="Confirming…">
                  <input type="hidden" name="id" value={doc.id} />
                </ActionForm>
                <p className="mt-2 text-sm text-ink-2">
                  Confirming needs every extracted field verified first. Low-confidence documents stay here until a person checks them.
                </p>
              </div>
            ) : null}
            {canUpdate && doc.status === "verified" ? (
              <div className="mt-4 border-t border-border pt-4">
                <ActionForm action={fileDocumentAction} submitLabel="File this document" pendingLabel="Filing…">
                  <input type="hidden" name="id" value={doc.id} />
                </ActionForm>
              </div>
            ) : null}
          </Card>

          {myWorkflows.length > 0 || linkedTasks.length > 0 ? (
            <Card className="p-4">
              <h2 className="text-h2">Linked work</h2>
              {myWorkflows.map((w) => (
                <p key={w.id} className="mt-2 flex flex-wrap items-center gap-2 text-sm">
                  Workflow: <Link href={`/app/workflows/${w.id}`} className="font-semibold text-accent">{w.template.name}</Link>
                  {" · "}step {w.currentStep ?? "—"} · {workflowPill(w.status)}
                </p>
              ))}
              {linkedTasks.map((t) => (
                <p key={t.id} className="mt-2 flex flex-wrap items-center gap-2 text-sm">
                  Task: <Link href={`/app/tasks/${t.id}`} className="font-semibold text-accent">{t.title}</Link>
                  {" · "}{t.assignee ? t.assignee.name : "Needs an owner"} · {taskPill(t.status)}
                </p>
              ))}
              {existingReferral ? (
                <p className="mt-2 text-sm">
                  Referral: <Link href={`/app/clinics/referrals/${existingReferral.id}`} className="font-semibold text-accent">{existingReferral.referenceNo}</Link>
                </p>
              ) : null}
            </Card>
          ) : null}

          {doc.classification === "referral" ? (
            <Card className="p-4">
              <h2 className="text-h2">Referral record</h2>
              {existingReferral ? (
                <p className="mt-2 text-sm">
                  This letter already has a referral record:{" "}
                  <Link href={`/app/clinics/referrals/${existingReferral.id}`} className="font-semibold text-accent">{existingReferral.referenceNo} →</Link>
                </p>
              ) : doc.status === "verified" || doc.status === "filed" ? (
                canCreateReferral ? (
                  <div className="mt-3">
                    <p className="text-sm text-ink-2">
                      This letter is verified. Create the referral record from the verified fields below — the record, its workflow link and the audit entry are created together.
                    </p>
                    <div className="mt-3">
                      <ActionForm action={createReferralAction} submitLabel="Create referral record" pendingLabel="Creating…">
                        <input type="hidden" name="documentId" value={doc.id} />
                        <label htmlFor="ref-patient" className="hos-label">Patient</label>
                        <input id="ref-patient" name="patientName" defaultValue={fieldByKey("patient")?.correctedValue ?? fieldByKey("patient")?.value ?? ""} className="hos-field mb-2" />
                        <label htmlFor="ref-referredTo" className="hos-label">Referred to (specialist + specialty)</label>
                        <input id="ref-referredTo" name="referredTo" defaultValue={fieldByKey("referredTo")?.correctedValue ?? fieldByKey("referredTo")?.value ?? ""} className="hos-field mb-2" />
                        <label htmlFor="ref-physician" className="hos-label">Referring physician</label>
                        <input id="ref-physician" name="referringPhysician" defaultValue={fieldByKey("physician")?.correctedValue ?? fieldByKey("physician")?.value ?? ""} className="hos-field mb-2" />
                        <label htmlFor="ref-reason" className="hos-label">Reason</label>
                        <input id="ref-reason" name="reason" placeholder="Short reason from the letter" className="hos-field mb-2" />
                        <label htmlFor="ref-urgency" className="hos-label">Urgency</label>
                        <select id="ref-urgency" name="urgency" defaultValue="routine" className="hos-field mb-2">
                          <option value="routine">Routine — within 14 days</option>
                          <option value="urgent">Urgent — within 2 days</option>
                        </select>
                        <label htmlFor="ref-date" className="hos-label">Referral date (on the letter)</label>
                        <input id="ref-date" name="referralDate" defaultValue={letterDate} className="hos-field mb-2" />
                        <label htmlFor="ref-no" className="hos-label">Reference number</label>
                        <input id="ref-no" name="referenceNo" defaultValue={letterReference} className="hos-field mb-2" />
                        <p className="text-xs text-ink-2">Blank reference number gets a generated one (REF-&lt;year&gt;-&lt;number&gt;). A number already used in this organisation is refused.</p>
                      </ActionForm>
                    </div>
                  </div>
                ) : (
                  <p className="mt-2 text-sm text-ink-2">This letter is verified and ready for a referral record — a Facility Manager or Organization Admin can create it.</p>
                )
              ) : (
                <p className="mt-2 text-sm text-ink-2">
                  Verify every extracted field first — a Facility Manager or Organization Admin can do this — before a referral record can be created from this letter.
                  {needsReview ? " This letter is still waiting for human review." : ""}
                </p>
              )}
            </Card>
          ) : doc.status === "verified" || doc.status === "filed" ? (
            // D2 (Phase 3 QA): a verified/filed document with no referral
            // classification (e.g. a human-confirmed thin letter) can
            // never become a referral record — say so plainly instead of
            // going silent. No re-classify step exists yet (follow-up).
            <Card className="p-4">
              <h2 className="text-h2">Referral record</h2>
              <p className="mt-2 text-sm text-ink-2">
                {doc.classification
                  ? `This document was classified as ${doc.classification}, not as a referral, so no referral record can be created from it.`
                  : "This document was verified without a referral classification, so no referral record can be created from it."}
              </p>
            </Card>
          ) : null}

          {canCreateTasks ? (
            <Card className="p-4">
              <h2 className="text-h2">Create follow-up task</h2>
              <p className="mt-1 text-sm text-ink-2">
                A task linked to this document — it shows under Linked work above, and only after the referral workflow is manually advanced to <code>reviewed</code> does creating it move the workflow on (auto-advancing <code>task-assigned</code>).
              </p>
              <div className="mt-3">
                <ActionForm action={createTaskAction} submitLabel="Create follow-up task" pendingLabel="Creating…">
                  <input type="hidden" name="relatedEntityType" value="document" />
                  <input type="hidden" name="relatedEntityId" value={doc.id} />
                  <input type="hidden" name="facilityId" value={doc.facilityId ?? ""} />
                  <input
                    type="hidden"
                    name="module"
                    value={doc.facility?.kind === "clinic" ? "clinic" : doc.facility?.kind === "ltc" ? "ltc" : "shared"}
                  />
                  <label htmlFor="followup-title" className="hos-label">Title</label>
                  <input
                    id="followup-title"
                    name="title"
                    defaultValue={`Follow up: ${doc.title}`}
                    className="hos-field mb-2"
                  />
                  <label htmlFor="followup-assignee" className="hos-label">Assign to (optional)</label>
                  <select id="followup-assignee" name="assigneeId" className="hos-field mb-2" defaultValue="">
                    <option value="">Needs an owner</option>
                    {followUpPeople.map((p) => (
                      <option key={p.id} value={p.id}>{p.name}</option>
                    ))}
                  </select>
                  <p className="text-xs text-ink-2">Only people with access to this document’s facility are listed.</p>
                </ActionForm>
              </div>
            </Card>
          ) : (
            <Card className="p-4">
              <h2 className="text-h2">Create follow-up task</h2>
              <p className="mt-2 text-sm text-ink-2">Your role cannot create tasks. Ask a Facility Manager or Organization Admin to create the follow-up.</p>
            </Card>
          )}

          <Card className="p-4">
            <h2 className="text-h2">History — what happened, and who did it</h2>
            {history.length === 0 ? (
              <p className="mt-2 text-sm text-ink-2">No history yet.</p>
            ) : (
              <div className="mt-3">
                <Timeline
                  items={history.map((e) => ({
                    id: e.id,
                    time: formatDateTime(e.createdAt),
                    title: e.action,
                    detail: e.actor ? <PersonCell name={e.actor.name} size={22} /> : "System",
                  }))}
                />
              </div>
            )}
            <p className="mt-3 text-sm">
              <Link href="/app/audit" className="font-semibold text-accent">See the full audit log →</Link>
            </p>
          </Card>
        </div>

        <aside className="min-w-0">
          <Card className="p-4">
            <h2 className="text-h2">Details</h2>
            <dl className="mt-3 space-y-3 text-sm">
              <div>
                <dt className="text-ink-2">Uploaded by</dt>
                <dd className="mt-1 font-semibold">
                  {doc.createdBy ? <PersonCell name={doc.createdBy.name} size={32} /> : "Unknown"}
                </dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt className="text-ink-2">Received</dt>
                <dd>{formatDateTime(doc.createdAt)}</dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt className="text-ink-2">Waiting for</dt>
                <dd className="font-semibold">{openFor}</dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt className="text-ink-2">Keep until</dt>
                <dd className="font-semibold">{doc.retentionUntil ? formatDate(doc.retentionUntil) : "—"}</dd>
              </div>
              <div>
                <dt className="text-ink-2">Source</dt>
                <dd>{doc.source}{doc.provenance && typeof doc.provenance === "object" ? ` · ${(doc.provenance as { fileName?: string }).fileName ?? ""}` : ""}</dd>
              </div>
              <div>
                <dt className="text-ink-2">AI jobs</dt>
                <dd className="mt-1 space-y-1">
                  {doc.aiJobs.length === 0 ? (
                    <span className="text-ink-2">No processing jobs yet.</span>
                  ) : (
                    doc.aiJobs.map((j) => (
                      <p key={j.id} className="flex flex-wrap items-center gap-2">
                        {j.kind} · {aiJobPill(j.status)}
                        {j.results[0]?.confidence != null ? ` · ${Math.round(j.results[0].confidence * 100)}% confident` : ""}
                        <span className="block w-full text-xs text-ink-2">Model: {j.modelId ?? "—"} ({j.provider ?? "—"})</span>
                      </p>
                    ))
                  )}
                </dd>
              </div>
              <div>
                <dt className="text-ink-2">Versions</dt>
                <dd className="mt-1 space-y-1">
                  {doc.versions.map((v) => (
                    <p key={v.id}>
                      v{v.versionNo} · {v.mimeType ?? "file"} · {Math.round(v.byteSize / 1024)} KB
                      <span className="block break-all font-mono text-xs text-ink-2">sha256 {v.sha256.slice(0, 16)}…</span>
                      <span className="block text-xs text-ink-2">{v.storagePath ? `Stored: ${v.storagePath}` : "File bytes not stored — storage not set up when seeded."}</span>
                    </p>
                  ))}
                </dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt className="text-ink-2">Facility</dt>
                <dd>{doc.facility?.name ?? "Organisation-wide"}</dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt className="text-ink-2">Last modified</dt>
                <dd>{formatDateTime(doc.updatedAt)}</dd>
              </div>
            </dl>
          </Card>
        </aside>
      </div>
    </div>
  );
}
