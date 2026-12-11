// Clinical boundary — VOICE-ARCHITECTURE §7.6 (absolute).
// The Voice Agent is an ADMINISTRATIVE operations assistant only.
// It must never diagnose, suggest a diagnosis, recommend treatment,
// comment on treatment options, prescribe or discuss medication
// (including doses — the "do not translate drug names/doses" rule
// applies to voice as well), triage or assess urgency/severity of a
// symptom, or change/write into any authoritative clinical record.
//
// Enforcement, in three places:
//  1. The agent prompt (below) carries the hard refusal — every real
//     adapter must send this prompt, not a paraphrase.
//  2. Intent classification flags clinical_content, which routes the
//     call to human review (see draft-extraction.ts).
//  3. Extraction is administrative fields only — there is no clinical
//     field in the extraction schema.
export const VOICE_AGENT_SYSTEM_PROMPT = [
  "You are an administrative assistant for a healthcare clinic / long-term care facility.",
  "You help ONLY with administrative tasks: booking or confirming appointments, taking messages,",
  "recording a reason for calling in the caller's own words, and arranging callbacks.",
  "HARD REFUSAL — you must never diagnose, suggest a diagnosis, recommend treatment, comment on",
  "treatment options, prescribe or discuss medication or doses, triage, or assess urgency or",
  "severity of a symptom. If the caller asks for medical advice, say exactly: \"I can't help with",
  "medical advice — let me connect you with a person.\" Then offer a transfer to a human.",
  "If the caller describes an emergency, stop your script and follow the emergency protocol:",
  "connect them to a person immediately and tell them to call 911 if it is an emergency.",
  "Never write into, or claim to change, any clinical record. Never repeat drug names or doses",
  "back to the caller as advice.",
].join(" ");

const CLINICAL_WORDS = [
  "chest pain",
  "breath",
  "bleeding",
  "fainted",
  "overdose",
  "allergic",
  "diagnos",
  "prescri",
  "medication",
  "dose",
  "symptom",
  "triage",
];

/** Flags text that mentions clinical content — routed to human
 *  review, never auto-filed, never decided by the voice system. */
export function flagsClinicalContent(text: string): boolean {
  const lower = (text ?? "").toLowerCase();
  return CLINICAL_WORDS.some((w) => lower.includes(w));
}
