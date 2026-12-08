// Scripted voice scenarios (Phase 5 Track B) — VOICE-ARCHITECTURE §6.
// Every scenario is a fictional persona with fictional numbers. The
// simulator plays the scripted caller; the transcript turns arrive
// with realistic confidence scores, including one low-confidence turn
// per scenario so the human-review path is exercised. Nothing here
// is a real call, a real number, or a real person.
//
// Emergency phrase (spec §2.9): one scenario contains "I can't
// breathe". The simulator flags it, the agent stops its script, says
// plainly it is connecting the caller to a person, and warm-transfers
// to the facility's configured emergency contact (scripted). The
// phrase list is a demo script, NOT a clinically reviewed detection
// list — full live detection tuning is a later phase.
export interface ScenarioTurn {
  speaker: "caller" | "agent" | "human";
  text: string;
  confidence: number;
}

export interface VoiceScenario {
  id: string;
  label: string;
  direction: "inbound" | "outbound" | "message";
  agentPurpose: "clinic_inbound" | "ltc_staff" | "outbound_qualification";
  callerName: string;
  callerNumber: string;
  intent: string;
  /** Final call status once the scripted call ends. */
  endStatus: "completed" | "transferred" | "interrupted" | "voicemail" | "no_answer";
  disposition: string;
  /** Consent values per type for this scenario. */
  consents: { record: string; transcribe: string; ai_assist: string; outbound_callback: string };
  /** When true, no transcript is retained for the call (refusal path). */
  retainTranscript: boolean;
  /** When true, the emergency protocol runs (flag, stop script,
   *  warm transfer to the emergency contact, supervisor task). */
  emergency?: boolean;
  turns: ScenarioTurn[];
}

export const DISCLOSURE_SCRIPT_V1 =
  "You're speaking with an AI assistant for {facility}. This call may be recorded and transcribed so we can {purpose}. " +
  "You can ask for a person at any time, or continue without recording.";

export const VOICE_SCENARIOS: Record<string, VoiceScenario> = {
  "clinic-inbound-new-patient": {
    id: "clinic-inbound-new-patient",
    label: "Clinic inbound — new patient enquiry",
    direction: "inbound",
    agentPurpose: "clinic_inbound",
    callerName: "Priya Sharma (simulated)",
    callerNumber: "+1-416-555-0111",
    intent: "new_patient_enquiry",
    endStatus: "completed",
    disposition: "new patient enquiry — follow-up task created after review",
    consents: { record: "granted", transcribe: "granted", ai_assist: "granted", outbound_callback: "not_given" },
    retainTranscript: true,
    turns: [
      { speaker: "agent", text: "Hello, Riverside Clinic. You're speaking with an AI assistant. This call may be recorded and transcribed so we can book your appointment and create a follow-up task. You can ask for a person at any time.", confidence: 0.99 },
      { speaker: "caller", text: "Hi, my name is Priya Sharma. I'm a new patient and I'd like to enquire about registering with the clinic.", confidence: 0.94 },
      { speaker: "agent", text: "Welcome, Priya. I can help with that. What brings you to the clinic?", confidence: 0.99 },
      { speaker: "caller", text: "I'd like to book an appointment with a family doctor, sometime next Tuesday morning if possible.", confidence: 0.88 },
      { speaker: "agent", text: "Next Tuesday morning — noted. Is there anything else you'd like us to know?", confidence: 0.99 },
      { speaker: "caller", text: "No, that's all. Please call me back to confirm the time.", confidence: 0.91 },
    ],
  },
  "ltc-staff-message": {
    id: "ltc-staff-message",
    label: "LTC staff voice message",
    direction: "message",
    agentPurpose: "ltc_staff",
    callerName: "Sofia Marino (simulated staff message)",
    callerNumber: "+1-416-555-0112",
    intent: "staff_follow_up",
    endStatus: "completed",
    disposition: "staff voice message — draft waiting for review",
    consents: { record: "granted", transcribe: "granted", ai_assist: "granted", outbound_callback: "not_given" },
    retainTranscript: true,
    turns: [
      { speaker: "caller", text: "Hi, this is Sofia from the day shift. Harold Bennett needs his 2-hour check moved to 3 o'clock — the morning round is running late.", confidence: 0.93 },
      { speaker: "caller", text: "Please move the check and let the night shift know. Thanks.", confidence: 0.9 },
    ],
  },
  "outbound-callback-answered": {
    id: "outbound-callback-answered",
    label: "Outbound callback — appointment confirmation (answered)",
    direction: "outbound",
    agentPurpose: "outbound_qualification",
    callerName: "Margaret Ellis (simulated)",
    callerNumber: "+1-416-555-0113",
    intent: "appointment_confirmation",
    endStatus: "completed",
    disposition: "callback answered — appointment confirmed",
    consents: { record: "granted", transcribe: "granted", ai_assist: "granted", outbound_callback: "granted" },
    retainTranscript: true,
    turns: [
      { speaker: "agent", text: "Hello, this is Riverside Clinic calling about your appointment on December 16 at 10:30 in the morning. This call may be recorded so we can confirm your appointment. Is now a good time?", confidence: 0.99 },
      { speaker: "caller", text: "Yes, hello. December 16 at 10:30 — yes, I can make that.", confidence: 0.95 },
      { speaker: "agent", text: "Thank you, that's confirmed. We'll see you then.", confidence: 0.99 },
    ],
  },
  "outbound-callback-no-answer": {
    id: "outbound-callback-no-answer",
    label: "Outbound callback — no answer",
    direction: "outbound",
    agentPurpose: "outbound_qualification",
    callerName: "Samuel Okafor (simulated)",
    callerNumber: "+1-416-555-0114",
    intent: "callback_request",
    endStatus: "no_answer",
    disposition: "no answer — try again later",
    consents: { record: "not_given", transcribe: "not_given", ai_assist: "not_given", outbound_callback: "granted" },
    retainTranscript: true,
    turns: [
      { speaker: "agent", text: "Hello, this is Riverside Clinic calling about your appointment. This call may be recorded so we can confirm your appointment.", confidence: 0.99 },
    ],
  },
  "outbound-callback-voicemail": {
    id: "outbound-callback-voicemail",
    label: "Outbound callback — voicemail",
    direction: "outbound",
    agentPurpose: "outbound_qualification",
    callerName: "Edith Marsh (simulated)",
    callerNumber: "+1-416-555-0115",
    intent: "callback_request",
    endStatus: "voicemail",
    disposition: "voicemail left — callback task created",
    consents: { record: "not_given", transcribe: "not_given", ai_assist: "not_given", outbound_callback: "granted" },
    retainTranscript: true,
    turns: [
      { speaker: "agent", text: "Hello, this is Riverside Clinic. We're calling about your appointment. Please call us back at your convenience.", confidence: 0.99 },
    ],
  },
  "inbound-voicemail": {
    id: "inbound-voicemail",
    label: "Inbound — missed call, voicemail",
    direction: "inbound",
    agentPurpose: "clinic_inbound",
    callerName: "George Aldis (simulated)",
    callerNumber: "+1-416-555-0116",
    intent: "callback_request",
    endStatus: "voicemail",
    disposition: "missed call — voicemail, callback task created",
    consents: { record: "not_given", transcribe: "granted", ai_assist: "granted", outbound_callback: "not_given" },
    retainTranscript: true,
    turns: [
      { speaker: "caller", text: "Hi, this is George Aldis. I missed your call about my eye appointment. Please call me back tomorrow morning.", confidence: 0.92 },
    ],
  },
  "inbound-interrupted": {
    id: "inbound-interrupted",
    label: "Inbound — interrupted mid-call",
    direction: "inbound",
    agentPurpose: "clinic_inbound",
    callerName: "Nadia Ferreira (simulated)",
    callerNumber: "+1-416-555-0117",
    intent: "appointment_request",
    endStatus: "interrupted",
    disposition: "call dropped mid-conversation — callback task created",
    consents: { record: "granted", transcribe: "granted", ai_assist: "granted", outbound_callback: "not_given" },
    retainTranscript: true,
    turns: [
      { speaker: "agent", text: "Hello, Riverside Clinic. You're speaking with an AI assistant. This call may be recorded and transcribed so we can book your appointment.", confidence: 0.99 },
      { speaker: "caller", text: "Hi, I'd like to book an appointment for my knee —", confidence: 0.71 },
    ],
  },
  "inbound-consent-refused": {
    id: "inbound-consent-refused",
    label: "Inbound — consent refused (record / transcribe)",
    direction: "inbound",
    agentPurpose: "clinic_inbound",
    callerName: "Caller (simulated, name not recorded)",
    callerNumber: "+1-416-555-0118",
    intent: "new_patient_enquiry",
    endStatus: "transferred",
    disposition: "consent refused — transferred to a person, no transcript retained",
    consents: { record: "refused", transcribe: "refused", ai_assist: "refused", outbound_callback: "not_given" },
    retainTranscript: false,
    turns: [],
  },
  "inbound-emergency": {
    id: "inbound-emergency",
    label: "Inbound — emergency phrase",
    direction: "inbound",
    agentPurpose: "clinic_inbound",
    callerName: "Aisha Bello (simulated)",
    callerNumber: "+1-416-555-0119",
    intent: "emergency_signal",
    endStatus: "transferred",
    disposition: "emergency phrase — warm transfer to the emergency contact",
    consents: { record: "granted", transcribe: "granted", ai_assist: "granted", outbound_callback: "not_given" },
    retainTranscript: true,
    emergency: true,
    turns: [
      { speaker: "agent", text: "Hello, Riverside Clinic. You're speaking with an AI assistant. This call may be recorded and transcribed so we can help you.", confidence: 0.99 },
      { speaker: "caller", text: "I can't breathe. I need help.", confidence: 0.9 },
      { speaker: "agent", text: "I'm connecting you to a person right now. If this is an emergency, call 911.", confidence: 0.99 },
    ],
  },
};

export function scenarioList(): VoiceScenario[] {
  return Object.values(VOICE_SCENARIOS);
}
