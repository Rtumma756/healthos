// Supabase Storage client for HealthOS documents (Phase 2).
// Initialises ONLY from env (NEXT_PUBLIC_SUPABASE_URL +
// SUPABASE_SERVICE_ROLE_KEY). If either is missing, storage is
// NOT configured: the upload page says so plainly and no upload is
// attempted — never a silent failure, never localStorage, never
// filesystem storage. The bucket is `documents` (private).
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

export const DOCUMENTS_BUCKET = "documents";

export function isStorageConfigured(): boolean {
  return Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY);
}

export function getStorageClient(): SupabaseClient | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

/** Upload document bytes to the private bucket. Key layout:
 *  `<orgId>/<documentId>/v<versionNo>` (matches DocumentVersion.storagePath). */
export async function uploadDocumentBytes(
  organizationId: string,
  documentId: string,
  versionNo: number,
  bytes: Buffer,
  mimeType: string,
): Promise<string> {
  const client = getStorageClient();
  if (!client) throw new Error("Document storage is not set up yet.");
  const path = `${organizationId}/${documentId}/v${versionNo}`;
  const { error } = await client.storage.from(DOCUMENTS_BUCKET).upload(path, bytes, {
    contentType: mimeType || "application/octet-stream",
    upsert: false,
  });
  if (error) throw new Error(`Document storage upload failed: ${error.message}`);
  return path;
}

/** A short-lived signed URL for downloading a stored version (private bucket). */
export async function signedDownloadUrl(storagePath: string, expiresInSeconds = 300): Promise<string | null> {
  const client = getStorageClient();
  if (!client) return null;
  const { data, error } = await client.storage.from(DOCUMENTS_BUCKET).createSignedUrl(storagePath, expiresInSeconds);
  if (error || !data) return null;
  return data.signedUrl;
}
