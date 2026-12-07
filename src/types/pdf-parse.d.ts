// pdf-parse ships no TypeScript declarations. Minimal local typing for
// the one call shape HealthOS uses (buffer in, { text } out).
declare module "pdf-parse" {
  function pdfParse(data: Buffer): Promise<{ text: string; numpages: number; info?: Record<string, unknown> }>;
  export default pdfParse;
}
