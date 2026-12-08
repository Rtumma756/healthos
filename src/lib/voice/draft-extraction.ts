// Deterministic voice-draft extraction — Phase 5 Track B.
// Keyword rules over transcript turns, same approach as the Phase 2
// local document engine (healthos-local-doc-1): intent + administrative
// fields only (caller name as given, reason in the caller's words,
// preferred time, document requested), each with a confidence, plus
// the standardized summary fields (VOICE-ARCHITECTURE §10: caller,
// reason, intent, key facts, action taken, action still needed +
// owner, follow-up due). NO external LLM is used for extraction in
// this phase. A draft creates nothing until a Manager/Admin confirms
// it — human review first, always.
//
// Clinical boundary (VOICE-ARCHITECTURE §7.6): extraction is
// administrative only. A clinical mention is flagged
// (clinicalContent: true) for human review; nothing clinical is
// decided, diagnosed, or filed by this code.
import type { ScenarioTurn } from "./scenarios";

export interface DraftField {
  fieldName: string;
  value: string;
  confidence: number;
  sourceTurnRef: string | null;
}

export interface DraftSummary {
  caller: string;
  reason: string;
  intent: string;
  keyFacts: string[];
  actionTaken: string;
  actionStillNeeded: string;
  actionOwner: string | null;
  followUpDue: string | null;
  clinicalContent: boolean;
}

export interface DraftExtraction {
  intent: string;
  intentConfidence: number;
  fields: DraftField[];
  summary: DraftSummary;
}

const EMERGENCY_PHRASES = ["can't breathe", "cannot breathe", "i can't breathe", "help me", "emergency"];
const CLINICAL_WORDS = ["chest pain", "breath", "bleeding", "fainted", "overdose", "allergic"];

function callerTurns(turns: ScenarioTurn[]): ScenarioTurn[] {
  return turns.filter((t) => t.speaker === "caller");
}

function detectIntent(text: string): { intent: string; confidence: number } {
  const lower = text.toLowerCase();
  if (EMERGENCY_PHRASES.some((p) => lower.includes(p))) return { intent: "emergency_signal", confidence: 0.95 };
  if (/new patient|register|first time|enquir/.test(lower)) return { intent: "new_patient_enquiry", confidence: 0.9 };
  if (/confirm.*appointment|appointment.*confirm/.test(lower)) return { intent: "appointment_confirmation", confidence: 0.9 };
  if (/book.*appointment|appointment/.test(lower)) return { intent: "appointment_request", confidence: 0.9 };
  if (/check|moved|shift|round is running|2-hour/.test(lower)) return { intent: "staff_follow_up", confidence: 0.88 };
  if (/call (me )?back|missed your call|call us back/.test(lower)) return { intent: "callback_request", confidence: 0.88 };
  return { intent: "general_enquiry", confidence: 0.6 };
}

const NEXT_ACTION_BY_INTENT: Record<string, string> = {
  new_patient_enquiry: "Call the caller back to confirm registration and book the first appointment.",
  appointment_request: "Book the appointment at the preferred time and confirm it with the caller.",
  appointment_confirmation: "Record the confirmation and file the appointment.",
  staff_follow_up: "Move the check to the requested time and tell the next shift.",
  callback_request: "Call the caller back.",
  emergency_signal: "A person is handling this call now — the supervisor reviews it immediately.",
  general_enquiry: "Call the caller back and answer the enquiry.",
};

/** Pure — unit-testable without a database. */
export function extractDraftFromTurns(turns: ScenarioTurn[], callerName: string): DraftExtraction {
  const callers = callerTurns(turns);
  const joined = callers.map((t) => t.text).join(" ");
  const detected = detectIntent(joined);
  const fields: DraftField[] = [];
  const firstCaller = callers[0];

  fields.push({
    fieldName: "caller_name",
    value: callerName,
    confidence: 0.9,
    sourceTurnRef: firstCaller ? "turn-1" : null,
  });

  const reason = firstCaller ? firstCaller.text.slice(0, 200) : "";
  fields.push({
    fieldName: "reason",
    value: reason,
    confidence: firstCaller ? 0.9 : 0.4,
    sourceTurnRef: firstCaller ? "turn-1" : null,
  });

  const timeMatch = joined.match(
    /(tomorrow(?: morning| afternoon| evening)?|next (monday|tuesday|wednesday|thursday|friday|saturday|sunday)(?: morning| afternoon| evening)?|3 o'clock|\d{1,2}(:\d{2})?\s?(am|pm))/i,
  );
  if (timeMatch) {
    fields.push({ fieldName: "preferred_time", value: timeMatch[0], confidence: 0.85, sourceTurnRef: "turns" });
  }

  const docMatch = joined.match(/(referral letter|prescription|form|results)/i);
  if (docMatch) {
    fields.push({ fieldName: "document_requested", value: docMatch[0], confidence: 0.85, sourceTurnRef: "turns" });
  }

  const keyFacts: string[] = [];
  if (timeMatch) keyFacts.push(`Preferred time: ${timeMatch[0]}`);
  if (docMatch) keyFacts.push(`Document requested: ${docMatch[0]}`);
  if (detected.intent === "staff_follow_up") keyFacts.push("Staff message — shift handover context");
  if (detected.intent === "emergency_signal") keyFacts.push("Emergency phrase spoken — transferred to a person");

  const clinicalContent = CLINICAL_WORDS.some((w) => joined.toLowerCase().includes(w));

  return {
    intent: detected.intent,
    intentConfidence: detected.confidence,
    fields,
    summary: {
      caller: callerName,
      reason,
      intent: detected.intent,
      keyFacts,
      actionTaken: "Call received and transcribed (simulated). Nothing has been filed yet.",
      actionStillNeeded: NEXT_ACTION_BY_INTENT[detected.intent] ?? NEXT_ACTION_BY_INTENT.general_enquiry,
      actionOwner: null,
      followUpDue: timeMatch ? timeMatch[0] : null,
      clinicalContent,
    },
  };
}
