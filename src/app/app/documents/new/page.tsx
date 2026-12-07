// Upload page (server wrapper): permission + facility scope + the
// storage-configured flag for the form.
import { requireSession } from "@/lib/session";
import { getDb } from "@/lib/db";
import { facilityIdsFor } from "@/lib/access";
import { hasPermission } from "@/lib/permissions";
import { EmptyState } from "@/components/ui";
import { isStorageConfigured } from "@/lib/storage";
import UploadDocumentForm from "./upload-form";

export const dynamic = "force-dynamic";

export default async function NewDocumentPage() {
  const ctx = await requireSession();
  if (!hasPermission(ctx.user.roles, "documents", "create")) {
    return (
      <EmptyState
        title="You cannot upload documents"
        body="Your role does not allow creating documents. Ask your Organization Admin if you need access."
      />
    );
  }
  const db = getDb();
  const allowed = await facilityIdsFor(db, ctx);
  const facilities = await db.facility.findMany({
    where: { organizationId: ctx.user.organizationId, id: { in: allowed } },
    orderBy: { name: "asc" },
  });
  return (
    <UploadDocumentForm
      storageConfigured={isStorageConfigured()}
      facilities={facilities.map((f) => ({ id: f.id, name: f.name }))}
    />
  );
}
