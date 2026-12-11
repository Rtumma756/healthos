// Emergency escalation protocol — VOICE-ARCHITECTURE §7.7.
// Detection runs on the LIVE transcript (keyword + intent signal)
// and on the caller's explicit request ("this is an emergency",
// "get help"). On detection: the agent stops its script, says
// plainly it is connecting the caller to a person, and a warm
// transfer is attempted to the facility's configured emergency
// contacts IN ORDER; if no human answers, the caller is given the
// emergency number verbally ("call 911"). Full audit + supervisor
// notification + an after-action human-review task (due immediately)
// happen even when the transfer succeeds. A missed emergency
// escalation is a critical defect.
//
// ⚠️ CLINICAL REVIEW OWED — the detection phrase list below is ONE
// scripted phrase set that is NOT clinically reviewed. It is explicit
// CONFIG, clearly marked, and must be reviewed with clinical staff
// before any real use. Do NOT invent clinical content, do NOT expand
// this list with medical judgement, and do NOT present it as a
// triage or assessment tool: it only routes the call to a person.
export const EMERGENCY_PHRASES_NOT_CLINICALLY_REVIEWED = [
  "i can't breathe",
  "cannot breathe",
  "can't breathe",
  "chest pain",
  "bleeding",
  "collapsed",
  "unconscious",
  "overdose",
  "suicide",
  "kill myself",
  "fire",
  "someone is hurting me",
  "this is an emergency",
  "get help",
  "i need help",
  "help me",
  "emergency",
] as const;

export const EMERGENCY_PHRASE_SET_NOT_CLINICALLY_REVIEWED =
  "emergency-phrases-v1 — NOT clinically reviewed: clinical review owed before any real use.";

export const EMERGENCY_GUIDANCE = "If this is an emergency, call 911.";

export const EMERGENCY_HANDOFF_LINE = "I'm connecting you to a person right now — please stay on the line.";

export interface EmergencyDetection {
  detected: boolean;
  matchedPhrase: string | null;
  /** The transcript snippet the match came from — kept for audit. */
  evidence: string | null;
}

/** Pure — unit-testable without a database or a call. Keyword +
 *  explicit-request detection over transcript text. */
export function detectEmergency(text: string): EmergencyDetection {
  const lower = (text ?? "").toLowerCase();
  for (const phrase of EMERGENCY_PHRASES_NOT_CLINICALLY_REVIEWED) {
    if (lower.includes(phrase)) {
      const idx = lower.indexOf(phrase);
      return {
        detected: true,
        matchedPhrase: phrase,
        evidence: text.slice(Math.max(0, idx - 40), idx + phrase.length + 40).trim(),
      };
    }
  }
  return { detected: false, matchedPhrase: null, evidence: null };
}

export interface EmergencyContact {
  name: string;
  target: string;
}

export interface EmergencyAttempt {
  contact: EmergencyContact;
  attempted: boolean;
  answered: boolean;
  error?: string;
}

export interface EmergencyProtocolResult {
  detection: EmergencyDetection;
  attempts: EmergencyAttempt[];
  transferred: boolean;
  transferredTo: string | null;
  guidanceGiven: string;
}

/** Attempt the warm transfer to each configured emergency contact in
 *  order, stopping at the first answer. `attemptTransfer` is the
 *  adapter's transferCall wrapped by the caller so this stays
 *  provider-independent and testable. When nobody answers, the
 *  result carries transferred: false and the caller must be given
 *  the emergency number verbally (and by SMS where possible). */
export async function runEmergencyProtocol(input: {
  transcriptText: string;
  contacts: EmergencyContact[];
  attemptTransfer: (contact: EmergencyContact) => Promise<boolean>;
}): Promise<EmergencyProtocolResult> {
  const detection = detectEmergency(input.transcriptText);
  const attempts: EmergencyAttempt[] = [];
  let transferredTo: string | null = null;
  for (const contact of input.contacts) {
    try {
      const answered = await input.attemptTransfer(contact);
      attempts.push({ contact, attempted: true, answered });
      if (answered) {
        transferredTo = contact.name;
        break;
      }
    } catch (err) {
      attempts.push({
        contact,
        attempted: true,
        answered: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return {
    detection,
    attempts,
    transferred: transferredTo !== null,
    transferredTo,
    guidanceGiven: EMERGENCY_GUIDANCE,
  };
}
