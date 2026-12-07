// HealthOS local document-processing engine — Phase 2, AI layer (§6).
//
// LOCAL and deterministic only. No external LLM, no OpenRouter/Gemini/
// Groq key, no spend. The engine implements the exact AiProcessingJob /
// AiProcessingResult contract already in the schema: kind
// classification|extraction, status pending|running|succeeded|failed|
// needs-review, modelId/provider recorded as the local engine name,
// confidence, validated structured output only, provenance, errors.
// The UI labels it honestly: "Processed locally — no external AI
// provider". It never diagnoses, prescribes, triages, or writes into
// an authoritative clinical record — it only reads text a person
// uploaded and proposes a classification + fields a person must verify.
export const LOCAL_ENGINE = {
  modelId: "healthos-local-doc-1",
  provider: "local",
} as const;

/** Confidence at or above this means the result may proceed; below it
 *  the job/result goes to needs-review and the document CANNOT be filed
 *  until a human confirms or corrects it. */
export const REVIEW_THRESHOLD = 0.7;

export type DocumentClassification = "referral" | "form" | "lab" | "note" | "other";

export interface ClassificationResult {
  classification: DocumentClassification;
  confidence: number;
  signals: string[];
}

const CLASS_KEYWORDS: Record<DocumentClassification, string[]> = {
  referral: ["referral", "referred to", "referring", "specialist", "cardiology", "dermatology", "consult", "please see", "urgent referral"],
  lab: ["laboratory", "lab result", "cbc", "hemoglobin", "blood count", "test result", "collected", "specimen", "wbc", "platelet"],
  form: ["form", "application", "consent", "intake form", "registration", "please complete", "signature", "applicant"],
  note: ["note", "memo", "summary note", "progress note", "seen today", "follow-up note"],
  other: [],
};

export function classifyDocumentText(text: string): ClassificationResult {
  const lower = (text || "").toLowerCase();
  let best: DocumentClassification = "other";
  let bestScore = 0;
  let bestSignals: string[] = [];
  for (const [cls, keywords] of Object.entries(CLASS_KEYWORDS) as [DocumentClassification, string[]][]) {
    if (cls === "other") continue;
    const signals = keywords.filter((k) => lower.includes(k));
    if (signals.length > bestScore) {
      best = cls;
      bestScore = signals.length;
      bestSignals = signals;
    }
  }
  if (bestScore === 0) return { classification: "other", confidence: 0.35, signals: [] };
  // 0.55 base + 0.09 per distinct keyword hit, capped at 0.98.
  const confidence = Math.min(0.98, 0.55 + bestScore * 0.09);
  return { classification: best, confidence: Math.round(confidence * 100) / 100, signals: bestSignals };
}

export interface ExtractedField {
  key: string;
  label: string;
  value: string;
  confidence: number;
  source: string;
  verified: boolean;
  correctedValue?: string | null;
}

export interface ExtractionResult {
  fields: ExtractedField[];
  confidence: number;
  extractedText: string;
}

const DATE_RE =
  /\b(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+\d{1,2},\s+\d{4}\b|\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2}\/\d{1,2}\/\d{4}\b/;
const REF_RE = /\b(?:REF|DOC|REQ|LAB)[- ]?\d{3,}\b/i;
const NAME_AFTER_LABEL = /\b(?:patient|name|client)\s*[:\-][ \t]*([A-Z][A-Za-z'’-]+(?:[ \t]+[A-Z][A-Za-z'’-]+){0,2})/i;
const PHYSICIAN_RE = /\bDr\.?\s+(?:[A-Z]\.\s+)?[A-Z][A-Za-z'’-]+(?:\s+[A-Z][A-Za-z'’-]+)?/;

/** Rule-based field extraction over the extracted text. Only fields
 *  actually present in the text are returned — nothing is invented.
 *  A document with no recognisable fields has confidence 0.30 and
 *  goes to human review. */
export function extractFields(text: string): ExtractionResult {
  const clean = (text || "").trim();
  const fields: ExtractedField[] = [];
  const push = (key: string, label: string, value: string | null, confidence: number, source: string) => {
    if (value) fields.push({ key, label, value: value.trim(), confidence, source, verified: false, correctedValue: null });
  };
  const nameMatch = clean.match(NAME_AFTER_LABEL);
  push("patient", "Patient", nameMatch ? nameMatch[1] : null, 0.9, nameMatch ? "Labelled 'Patient' in the text" : "");
  const dateMatch = clean.match(DATE_RE);
  push("date", "Date", dateMatch ? dateMatch[0] : null, 0.88, "Date found in the text");
  const refMatch = clean.match(REF_RE);
  push("reference", "Reference number", refMatch ? refMatch[0].toUpperCase() : null, 0.92, "Reference number found in the text");
  const physMatch = clean.match(PHYSICIAN_RE);
  push("physician", "Physician", physMatch ? physMatch[0] : null, 0.85, "Physician name found in the text");
  const lower = clean.toLowerCase();
  if (lower.includes("cardiology")) push("referredTo", "Referred to", "Cardiology", 0.8, "Specialty named in the text");
  if (lower.includes("dermatology")) push("referredTo", "Referred to", "Dermatology", 0.8, "Specialty named in the text");
  const confidence = fields.length === 0 ? 0.3 : Math.min(0.97, 0.55 + fields.length * 0.1);
  return { fields, confidence: Math.round(confidence * 100) / 100, extractedText: clean.slice(0, 8000) };
}
