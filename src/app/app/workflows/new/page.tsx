// New workflow template — name + module + description + steps list
// (one step per line). Admin / Facility Manager only.
import Link from "next/link";
import { requireSession } from "@/lib/session";
import { hasPermission } from "@/lib/permissions";
import { Card, EmptyState, PageHeader } from "@/components/ui";
import { ActionForm } from "@/components/action-form";
import { createWorkflowTemplateAction } from "@/lib/actions";
import { inputCls } from "@/app/auth/ui";

export const dynamic = "force-dynamic";

export default async function NewTemplatePage() {
  const ctx = await requireSession();
  if (!hasPermission(ctx.user.roles, "workflows", "create")) {
    return <EmptyState title="You cannot create workflow templates" body="Your role does not allow creating workflows. Ask your Organization Admin if you need access." />;
  }
  return (
    <div>
      <PageHeader
        title="New workflow template"
        sub="Name it, pick the module, and list the steps — one per line, in order."
        action={<Link href="/app/workflows" className="text-sm font-semibold text-accent">← All workflows</Link>}
      />
      <Card className="max-w-2xl p-4">
        <ActionForm action={createWorkflowTemplateAction} submitLabel="Create template" pendingLabel="Creating…">
          <div className="mb-3">
            <label htmlFor="tpl-name" className="mb-1 block text-sm font-semibold text-ink">Name</label>
            <input id="tpl-name" name="name" className={inputCls} placeholder="e.g. Referral intake" required />
          </div>
          <div className="mb-3">
            <label htmlFor="tpl-module" className="mb-1 block text-sm font-semibold text-ink">Module</label>
            <select id="tpl-module" name="module" className={inputCls} defaultValue="clinic">
              <option value="clinic">Clinic Operations</option>
              <option value="ltc">LTC Operations</option>
              <option value="shared">Shared</option>
            </select>
          </div>
          <div className="mb-3">
            <label htmlFor="tpl-desc" className="mb-1 block text-sm font-semibold text-ink">Description (optional)</label>
            <textarea id="tpl-desc" name="description" className={inputCls} rows={2} />
          </div>
          <div className="mb-3">
            <label htmlFor="tpl-steps" className="mb-1 block text-sm font-semibold text-ink">Steps — one per line, in order</label>
            <textarea id="tpl-steps" name="steps" className={inputCls} rows={5} placeholder={"received\nclassified\nreviewed\ntask-assigned\nfollow-up-done"} required />
          </div>
        </ActionForm>
      </Card>
    </div>
  );
}
