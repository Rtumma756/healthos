// Workflows — Phase 2 engine (§5). Templates + running instances in
// one list (ADO single toolbar row: search + status + module, count
// inline). The client renders state; transitions are computed
// server-side in src/lib/services/workflows.ts.
import Link from "next/link";
import { requireSession } from "@/lib/session";
import { getDb } from "@/lib/db";
import { facilityIdsFor } from "@/lib/access";
import { hasPermission } from "@/lib/permissions";
import { Card, EmptyState, PageHeader } from "@/components/ui";
import { StatusPill } from "@/components/design-system";
import { ListToolbar } from "@/components/list-toolbar";
import { templateSteps } from "@/lib/services/workflows";
import { startWorkflowAction } from "@/lib/actions";
import { ActionForm } from "@/components/action-form";

export const dynamic = "force-dynamic";

function instancePill(status: string) {
  if (status === "completed") return <StatusPill variant="success">Completed</StatusPill>;
  if (status === "cancelled") return <StatusPill variant="neutral">Cancelled</StatusPill>;
  if (status === "waiting") return <StatusPill variant="warning">Waiting</StatusPill>;
  if (status === "failed") return <StatusPill variant="danger">Failed</StatusPill>;
  return <StatusPill variant="info">Running</StatusPill>;
}

export default async function WorkflowsPage({
  searchParams,
}: {
  searchParams?: Promise<{ status?: string; module?: string; q?: string }>;
}) {
  const ctx = await requireSession();
  if (!hasPermission(ctx.user.roles, "workflows", "read")) {
    return <EmptyState title="You cannot view workflows" body="Your role does not allow reading workflows. Ask your Organization Admin if you need access." />;
  }
  const db = getDb();
  const allowed = await facilityIdsFor(db, ctx);
  const params = (await searchParams) ?? {};
  const statusFilter = ["running", "waiting", "completed", "failed", "cancelled"].includes(params.status ?? "") ? params.status! : "";
  const moduleFilter = ["clinic", "ltc", "shared"].includes(params.module ?? "") ? params.module! : "";
  const q = (params.q ?? "").trim();
  const [templates, instances, facilities] = await Promise.all([
    db.workflowTemplate.findMany({
      where: {
        organizationId: ctx.user.organizationId,
        ...(moduleFilter ? { module: moduleFilter } : {}),
        ...(q ? { name: { contains: q, mode: "insensitive" } } : {}),
      },
      orderBy: { name: "asc" },
    }),
    db.workflowInstance.findMany({
      where: {
        organizationId: ctx.user.organizationId,
        OR: [{ facilityId: { in: allowed } }, { facilityId: null }],
        ...(statusFilter ? { status: statusFilter } : {}),
      },
      orderBy: { createdAt: "desc" },
      include: { template: true, facility: true, startedBy: true },
      take: 50,
    }),
    db.facility.findMany({
      where: { organizationId: ctx.user.organizationId, id: { in: allowed } },
      orderBy: { name: "asc" },
    }),
  ]);
  const canCreate = hasPermission(ctx.user.roles, "workflows", "create");
  const filtered = statusFilter || moduleFilter || q;

  return (
    <div>
      <PageHeader
        title="Workflows"
        sub="One shared engine for clinic and LTC. Start an instance from a template, move it one step at a time, and let documents and tasks advance it automatically."
      />
      <ListToolbar
        searchPlaceholder="Search workflows…"
        searchValue={q}
        filters={[
          {
            name: "status",
            label: "Status",
            value: statusFilter,
            options: [
              { value: "", label: "All statuses" },
              { value: "running", label: "Running" },
              { value: "waiting", label: "Waiting" },
              { value: "completed", label: "Completed" },
              { value: "cancelled", label: "Cancelled" },
            ],
          },
          {
            name: "module",
            label: "Module",
            value: moduleFilter,
            options: [
              { value: "", label: "All modules" },
              { value: "clinic", label: "Clinic Operations" },
              { value: "ltc", label: "LTC Operations" },
              { value: "shared", label: "Shared" },
            ],
          },
        ]}
        count={`${instances.length} running or finished · ${templates.length} templates`}
        action={
          canCreate ? (
            <Link
              href="/app/workflows/new"
              className="inline-flex min-h-10 items-center rounded-md bg-accent px-4 py-2 text-sm font-semibold text-white hover:bg-accent-dark"
            >
              + New template
            </Link>
          ) : undefined
        }
        clearHref={filtered ? "/app/workflows" : undefined}
      />

      <div className="grid gap-4 min-[840px]:grid-cols-2">
        <Card className="p-4">
          <h2 className="text-h2">Templates</h2>
          {templates.length === 0 ? (
            <p className="mt-2 text-sm text-ink-2">No templates match.</p>
          ) : (
            <ul className="mt-2 space-y-3">
              {templates.map((t) => {
                const steps = templateSteps(t.definition);
                return (
                  <li key={t.id} className="border-b border-border pb-3 last:border-0 last:pb-0">
                    <p className="font-semibold">{t.name}</p>
                    <p className="text-sm text-ink-2">{t.description ?? ""}</p>
                    <p className="mt-1 text-sm text-ink-2">
                      {t.module === "clinic" ? "Clinic Operations" : t.module === "ltc" ? "LTC Operations" : "Shared"}
                      {" · "}Steps: {steps.map((s) => s.label).join(" → ")}
                    </p>
                    {canCreate ? (
                      <div className="mt-2">
                        <ActionForm action={startWorkflowAction} submitLabel="Start an instance" pendingLabel="Starting…">
                          <input type="hidden" name="templateId" value={t.id} />
                          <label htmlFor={`wf-fac-${t.id}`} className="mb-1 block text-xs font-semibold text-ink-2">Facility (optional)</label>
                          <select id={`wf-fac-${t.id}`} name="facilityId" className="mb-2 w-full rounded-md border border-border bg-white px-3 py-2 text-sm" defaultValue="">
                            <option value="">Organisation-wide</option>
                            {facilities.map((f) => (
                              <option key={f.id} value={f.id}>{f.name}</option>
                            ))}
                          </select>
                        </ActionForm>
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
          {!canCreate ? (
            <p className="mt-3 text-sm text-ink-2">
              Starting an instance needs the Facility Manager or Organization Admin role — ask them to start one.
            </p>
          ) : null}
        </Card>

        <Card className="p-4">
          <h2 className="text-h2">Instances</h2>
          {instances.length === 0 ? (
            <p className="mt-2 text-sm text-ink-2">No workflow instances yet. Start one from a template, or classify a referral document and one starts itself.</p>
          ) : (
            <ul className="mt-2 space-y-3">
              {instances.map((w) => {
                const steps = templateSteps(w.template.definition);
                const idx = steps.findIndex((s) => s.id === w.currentStep);
                return (
                  <li key={w.id} className="border-b border-border pb-3 last:border-0 last:pb-0">
                    <p>
                      <Link href={`/app/workflows/${w.id}`} className="font-semibold text-ink hover:text-accent">
                        {w.template.name}
                      </Link>{" "}
                      {instancePill(w.status)}
                    </p>
                    <p className="mt-1 text-sm text-ink-2">
                      Step {idx >= 0 ? idx + 1 : "?"} of {steps.length}: {w.currentStep ?? "—"}
                      {" · "}{w.facility?.name ?? "Organisation-wide"}
                      {" · "}started by {w.startedBy?.name ?? "unknown"}
                    </p>
                  </li>
                );
              })}
            </ul>
          )}
        </Card>
      </div>
    </div>
  );
}
