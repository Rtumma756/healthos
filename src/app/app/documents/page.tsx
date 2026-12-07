// Documents — upload → parse → file → retention (Phase 2).
// List with ADO single toolbar row: search + status + retention
// filter, count inline. Past-retention documents are flagged for
// review — never auto-deleted.
import Link from "next/link";
import { requireSession } from "@/lib/session";
import { getDb } from "@/lib/db";
import { facilityIdsFor } from "@/lib/access";
import { hasPermission } from "@/lib/permissions";
import { Card, EmptyState, PageHeader } from "@/components/ui";
import { StatusPill } from "@/components/design-system";
import { ListToolbar } from "@/components/list-toolbar";

export const dynamic = "force-dynamic";

const STATUSES = ["received", "classified", "extracted", "verified", "filed"] as const;

function statusPill(status: string) {
  if (status === "filed") return <StatusPill variant="success">Filed</StatusPill>;
  if (status === "verified") return <StatusPill variant="success">Verified</StatusPill>;
  if (status === "extracted") return <StatusPill variant="info">Extracted</StatusPill>;
  if (status === "classified") return <StatusPill variant="info">Classified</StatusPill>;
  return <StatusPill variant="warning">Received</StatusPill>;
}

export default async function DocumentsPage({
  searchParams,
}: {
  searchParams?: Promise<{ status?: string; retention?: string; q?: string; facility?: string }>;
}) {
  const ctx = await requireSession();
  if (!hasPermission(ctx.user.roles, "documents", "read")) {
    return <EmptyState title="You cannot view documents" body="Your role does not allow reading documents. Ask your Organization Admin if you need access." />;
  }
  const db = getDb();
  const allowed = await facilityIdsFor(db, ctx);
  const params = (await searchParams) ?? {};
  const statusFilter = params.status && (STATUSES as readonly string[]).includes(params.status) ? params.status : "";
  const retentionFilter = params.retention === "past" ? "past" : "";
  const facilityFilter = params.facility && allowed.includes(params.facility) ? params.facility : "";
  const q = (params.q ?? "").trim();
  const now = new Date();
  const [documents, facilities] = await Promise.all([
    db.document.findMany({
      where: {
        organizationId: ctx.user.organizationId,
        OR: [{ facilityId: { in: allowed } }, { facilityId: null }],
        ...(statusFilter ? { status: statusFilter } : {}),
        ...(facilityFilter ? { facilityId: facilityFilter } : {}),
        ...(retentionFilter ? { retentionUntil: { lt: now } } : {}),
        ...(q ? { title: { contains: q, mode: "insensitive" } } : {}),
      },
      orderBy: { createdAt: "desc" },
      include: { facility: true, versions: { orderBy: { versionNo: "desc" }, take: 1 } },
    }),
    db.facility.findMany({
      where: { organizationId: ctx.user.organizationId, id: { in: allowed } },
      orderBy: { name: "asc" },
    }),
  ]);
  const canCreate = hasPermission(ctx.user.roles, "documents", "create");
  const filtered = statusFilter || retentionFilter || facilityFilter || q;

  return (
    <div>
      <PageHeader
        title="Documents"
        sub="Upload → read → human review → file. Nothing is filed until a person confirms it. Retention dates are set on upload; past-retention documents are flagged for review, never deleted automatically."
      />
      <ListToolbar
        searchPlaceholder="Search documents by title…"
        searchValue={q}
        filters={[
          {
            name: "status",
            label: "Status",
            value: statusFilter,
            options: [
              { value: "", label: "All statuses" },
              ...STATUSES.map((s) => ({ value: s, label: s[0].toUpperCase() + s.slice(1) })),
            ],
          },
          {
            name: "retention",
            label: "Retention",
            value: retentionFilter,
            options: [
              { value: "", label: "Any retention" },
              { value: "past", label: "Past retention — review" },
            ],
          },
          {
            name: "facility",
            label: "Facility",
            value: facilityFilter,
            options: [
              { value: "", label: "All facilities" },
              ...facilities.map((f) => ({ value: f.id, label: f.name })),
            ],
          },
        ]}
        count={`${documents.length} ${documents.length === 1 ? "document" : "documents"}`}
        action={
          canCreate ? (
            <Link
              href="/app/documents/new"
              className="inline-flex min-h-10 items-center rounded-md bg-accent px-4 py-2 text-sm font-semibold text-white hover:bg-accent-dark"
            >
              + Upload document
            </Link>
          ) : undefined
        }
        clearHref={filtered ? "/app/documents" : undefined}
      />

      {documents.length === 0 ? (
        <EmptyState
          title="No documents here"
          body={
            filtered
              ? "Nothing matches this search or filter. Clear it, or try different words."
              : "No documents yet. Upload the first one — a referral letter, a lab summary, or a form."
          }
          action={canCreate ? <Link href="/app/documents/new" className="font-semibold text-accent">Upload a document →</Link> : undefined}
        />
      ) : (
        <Card className="p-4">
          <table className="hos-responsive w-full text-sm">
            <thead>
              <tr className="border-b border-border text-left text-ink-3">
                <th className="py-2 pr-2 font-semibold">Document</th>
                <th className="py-2 pr-2 font-semibold">Where</th>
                <th className="py-2 pr-2 font-semibold">Type</th>
                <th className="py-2 pr-2 font-semibold">Received</th>
                <th className="py-2 pr-2 font-semibold">Keep until</th>
                <th className="py-2 font-semibold">Status</th>
              </tr>
            </thead>
            <tbody>
              {documents.map((d) => {
                const pastRetention = d.retentionUntil ? d.retentionUntil < now : false;
                return (
                  <tr key={d.id} className="border-b border-border last:border-0">
                    <td data-label="Document" className="py-2 pr-2">
                      <Link href={`/app/documents/${d.id}`} className="font-semibold text-ink hover:text-accent">
                        {d.title}
                      </Link>
                      <span className="block text-xs text-ink-2">
                        {d.versions[0] ? `${d.versions[0].mimeType ?? "file"} · ${Math.round(d.versions[0].byteSize / 1024)} KB` : "No file version"}
                      </span>
                    </td>
                    <td data-label="Where" className="py-2 pr-2 text-ink-2">{d.facility?.name ?? "Organisation"}</td>
                    <td data-label="Type" className="py-2 pr-2">{d.classification ?? "Not classified"}</td>
                    <td data-label="Received" className="py-2 pr-2">{new Date(d.createdAt).toLocaleDateString("en-CA")}</td>
                    <td data-label="Keep until" className="py-2 pr-2">
                      {d.retentionUntil ? new Date(d.retentionUntil).toLocaleDateString("en-CA") : "—"}
                      {pastRetention ? <span className="block text-xs font-semibold text-bad">Past retention — review</span> : null}
                    </td>
                    <td data-label="Status" className="py-2">{statusPill(d.status)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </Card>
      )}
    </div>
  );
}
