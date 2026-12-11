// Voice wizard — client component (3 steps + redirect to the call).
// Step 1 Choose: facility + scripted scenario. Step 2 Run: the
// simulator plays the scripted call (turns appear, "Show full
// transcript" skips) — or, for a voice message, dictate via
// @shared/voice (disclosure shown first — Chrome sends audio to
// Google) or use the scripted message. Step 3 Review draft: the
// deterministic draft is previewed with the same keyword rules the
// server runs, so what is shown is what will be filed for review.
// "Send for human review" saves the call and opens its detail —
// nothing is filed before that tap.
"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Callout, Card, Stepper } from "@/components/ui";
import { useSpeechDictation } from "@/lib/@shared/voice/src/speak";
import { extractDraftFromTurns } from "@/lib/voice/draft-extraction";
import type { VoiceScenario, ScenarioTurn } from "@/lib/voice/scenarios";
import type { ActionState } from "@/lib/action-helpers";
import { recordVoiceMessageAction, startSimulatedCallAction } from "@/lib/actions";

export interface WizardFacility {
  id: string;
  name: string;
  kind: string | null;
}

export interface WizardScenario extends VoiceScenario {}

export function VoiceWizard({
  facilities,
  scenarios,
  agentsByFacility,
  transcriptionConfigured,
}: {
  facilities: WizardFacility[];
  scenarios: WizardScenario[];
  agentsByFacility: Record<string, string[]>;
  transcriptionConfigured: boolean;
}) {
  const [step, setStep] = useState(1);
  const [facilityId, setFacilityId] = useState(facilities[0]?.id ?? "");
  const [scenarioId, setScenarioId] = useState("");
  const [visibleTurns, setVisibleTurns] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [messageText, setMessageText] = useState("");
  const [callerName, setCallerName] = useState("");
  const [voiceError, setVoiceError] = useState("");
  const [uploadState, setUploadState] = useState("");

  async function uploadForTranscription(file: File) {
    setUploadState("Transcribing…");
    setVoiceError("");
    try {
      const form = new FormData();
      form.append("file", file);
      const res = await fetch("/api/voice/transcribe", { method: "POST", body: form });
      const json = (await res.json()) as { text?: string; error?: string };
      if (!res.ok) {
        setUploadState("");
        setVoiceError(json.error ?? "Transcription failed — check the text yourself or type the message.");
        return;
      }
      setMessageText((prev) => (prev ? `${prev.trim()} ${json.text ?? ""}` : (json.text ?? "")));
      setUploadState("Transcribed — check the text below before sending it for review.");
    } catch {
      setUploadState("");
      setVoiceError("Transcription failed — the recording could not be sent. Type the message instead.");
    }
  }
  const playTimer = useRef<ReturnType<typeof setInterval> | null>(null);
  // The Phase 5 server actions take (prev, formData); the wizard
  // forms submit through useActionState like ActionForm does.
  const [, submitCall] = useActionState(
    async (prev: ActionState, fd: FormData) => startSimulatedCallAction(prev, fd),
    { ok: false } as ActionState,
  );
  const [, submitMessage] = useActionState(
    async (prev: ActionState, fd: FormData) => recordVoiceMessageAction(prev, fd),
    { ok: false } as ActionState,
  );

  const scenario = scenarios.find((s) => s.id === scenarioId) ?? null;
  const availablePurposes = agentsByFacility[facilityId] ?? [];
  const available = scenarios.filter((s) => availablePurposes.includes(s.agentPurpose));
  const isMessage = scenario?.direction === "message";

  const dictation = useSpeechDictation({
    onFinalText: (text) => {
      setMessageText((prev) => (prev ? `${prev.trim()} ${text}` : text));
    },
    onNote: (message) => setVoiceError(message),
  });

  useEffect(() => {
    return () => {
      if (playTimer.current) clearInterval(playTimer.current);
    };
  }, []);

  useEffect(() => {
    // Switching facility can strand the chosen scenario (no agent
    // for it there) — clear the choice instead of saving a bad call.
    if (scenario && !availablePurposes.includes(scenario.agentPurpose)) {
      setScenarioId("");
      setVisibleTurns(0);
      setPlaying(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [facilityId]);

  function startPlayback() {
    if (!scenario) return;
    setVisibleTurns(0);
    setPlaying(true);
    let shown = 0;
    playTimer.current = setInterval(() => {
      shown += 1;
      setVisibleTurns(shown);
      if (shown >= scenario.turns.length) {
        if (playTimer.current) clearInterval(playTimer.current);
        setPlaying(false);
      }
    }, 1200);
  }

  function showAll() {
    if (playTimer.current) clearInterval(playTimer.current);
    setPlaying(false);
    if (scenario) setVisibleTurns(scenario.turns.length);
  }

  function useScriptedMessage() {
    if (!scenario) return;
    setMessageText(scenario.turns.map((t) => t.text).join(" "));
    setCallerName(scenario.callerName);
  }

  // The draft preview uses the same deterministic rules as the
  // server — what is shown here is exactly what will be filed.
  const previewTurns: ScenarioTurn[] = scenario
    ? isMessage
      ? messageText
          .split(/(?<=[.!?])\s+/)
          .filter(Boolean)
          .map((text) => ({ speaker: "caller" as const, text, confidence: 0.85 }))
      : scenario.turns
    : [];
  const draft = scenario && (isMessage ? messageText.trim().length > 0 : visibleTurns >= scenario.turns.length)
    ? scenario.retainTranscript
      ? extractDraftFromTurns(previewTurns, isMessage ? callerName || scenario.callerName : scenario.callerName)
      : null
    : null;
  const canReview =
    !!scenario &&
    (isMessage ? messageText.trim().length > 0 && callerName.trim().length > 0 : visibleTurns >= scenario.turns.length);

  return (
    <div>
      <Stepper steps={["Choose", "Run", "Review draft"]} current={step} />
      {step === 1 && (
        <Card className="p-4">
          <h2 className="text-h2">Step 1 — Choose a call</h2>
          <p className="mt-1 text-sm text-ink-2">
            Every call here is simulated — no real call is placed, no real number is dialled. Pick a facility, then a scripted scenario.
          </p>
          <label htmlFor="wiz-facility" className="mb-1 mt-3 block text-sm font-semibold">Facility</label>
          <select
            id="wiz-facility"
            value={facilityId}
            onChange={(e) => setFacilityId(e.target.value)}
            className="hos-field max-w-xs"
          >
            {facilities.map((f) => (
              <option key={f.id} value={f.id}>{f.name}</option>
            ))}
          </select>
          {available.length === 0 ? (
            <div className="mt-3"><Callout tone="warn">No voice agent is active at this facility yet — a Facility Manager needs to set one up before a call can be simulated here.</Callout></div>
          ) : (
            <fieldset className="mt-4">
              <legend className="text-sm font-semibold">Scenario</legend>
              <ul className="mt-2 space-y-2">
                {available.map((s) => (
                  <li key={s.id}>
                    <label className="flex cursor-pointer items-start gap-2 rounded-md border border-border p-3 text-sm">
                      <input type="radio" name="scenario" value={s.id} checked={scenarioId === s.id} onChange={() => { setScenarioId(s.id); setVisibleTurns(0); setPlaying(false); setMessageText(""); setCallerName(s.callerName); }} className="mt-1" />
                      <span>
                        <span className="font-semibold">{s.label}</span>
                        <span className="block text-ink-2">{s.direction === "message" ? "Voice message" : s.direction === "inbound" ? "Inbound call" : "Outbound call"} · {s.callerName} · {s.disposition}</span>
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
            </fieldset>
          )}
          <div className="mt-4">
            <button
              type="button"
              disabled={!scenario}
              onClick={() => setStep(2)}
              className="inline-flex min-h-12 cursor-pointer items-center rounded-md bg-accent px-4 py-2 text-sm font-semibold text-white hover:bg-accent-dark disabled:cursor-not-allowed disabled:opacity-50"
            >
              Continue to run →
            </button>
          </div>
        </Card>
      )}

      {step === 2 && scenario && (
        <Card className="p-4">
          <h2 className="text-h2">Step 2 — Run the call</h2>
          <p className="mt-1 text-sm text-ink-2">{scenario.label} · {scenario.callerName} · {scenario.callerNumber}</p>
          {isMessage ? (
            <div className="mt-3">
              <Callout tone="info">
                Before you speak: this uses your browser&apos;s speech recognition, which sends audio to Google (Chrome). Nothing is stored in this browser — the text you dictate lands in the message box below for you to check.
              </Callout>
              {voiceError ? <div className="mt-2"><Callout tone="bad">{voiceError}</Callout></div> : null}
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={!dictation.supported}
                  onClick={() => (dictation.listening ? dictation.stop() : dictation.start())}
                  className="inline-flex min-h-12 cursor-pointer items-center rounded-md bg-accent px-4 py-2 text-sm font-semibold text-white hover:bg-accent-dark disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {dictation.listening ? "Stop — I&apos;m done speaking" : dictation.pushToTalk ? "Hold to speak (one tap = one utterance)" : "Start speaking"}
                </button>
                <button
                  type="button"
                  onClick={useScriptedMessage}
                  className="inline-flex min-h-12 cursor-pointer items-center rounded-md border border-border bg-white px-4 py-2 text-sm font-semibold text-ink"
                >
                  Use the scripted message
                </button>
              </div>
              {dictation.listening && dictation.heardSoFar ? <p className="mt-2 text-sm text-ink-2">Heard: {dictation.heardSoFar}</p> : null}
              {!dictation.supported ? <p className="mt-2 text-sm text-ink-2">Speech recognition is not available in this browser — type the message instead.</p> : null}
              <div className="mt-3">
                <label htmlFor="wiz-upload" className="mb-1 block text-sm font-semibold">Or upload a recording to transcribe (real transcription)</label>
                {transcriptionConfigured ? (
                  <input
                    id="wiz-upload"
                    type="file"
                    accept="audio/*"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) void uploadForTranscription(file);
                    }}
                    className="hos-field max-w-md"
                  />
                ) : (
                  <p className="text-sm text-ink-2">Server transcription is not configured — no Groq key in server env. Record in the browser above, or type the message. An uploaded recording would wait for a person to transcribe it.</p>
                )}
                {uploadState ? <p className="mt-2 text-sm text-ink-2">{uploadState}</p> : null}
              </div>
              <label htmlFor="wiz-caller" className="mb-1 mt-4 block text-sm font-semibold">Caller name (as given)</label>
              <input
                id="wiz-caller"
                value={callerName}
                onChange={(e) => setCallerName(e.target.value)}
                placeholder="e.g. Sofia Marino"
                className="hos-field max-w-md"
              />
              <label htmlFor="wiz-message" className="mb-1 mt-3 block text-sm font-semibold">Message</label>
              <textarea
                id="wiz-message"
                value={messageText}
                onChange={(e) => setMessageText(e.target.value)}
                rows={4}
                placeholder="Say or type the message…"
                className="hos-field"
              />
            </div>
          ) : (
            <div className="mt-3">
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={playing || visibleTurns >= scenario.turns.length}
                  onClick={startPlayback}
                  className="inline-flex min-h-12 cursor-pointer items-center rounded-md bg-accent px-4 py-2 text-sm font-semibold text-white hover:bg-accent-dark disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {visibleTurns === 0 ? "Play the scripted call" : "Continue playing"}
                </button>
                {visibleTurns > 0 && visibleTurns < scenario.turns.length ? (
                  <button
                    type="button"
                    onClick={showAll}
                    className="inline-flex min-h-12 cursor-pointer items-center rounded-md border border-border bg-white px-4 py-2 text-sm font-semibold text-ink"
                  >
                    Show full transcript
                  </button>
                ) : null}
              </div>
              {visibleTurns === 0 ? (
                <p className="mt-3 text-sm text-ink-2">Nothing has played yet — the transcript appears turn by turn, like a real call.</p>
              ) : (
                <ol className="mt-3 space-y-2 text-sm">
                  {scenario.turns.slice(0, visibleTurns).map((turn, i) => (
                    <li key={i} className="rounded-md border border-border p-3">
                      <p className="font-semibold">{turn.speaker === "agent" ? "Assistant (simulated)" : "Caller"}</p>
                      <p className="mt-1">{turn.text}</p>
                    </li>
                  ))}
                </ol>
              )}
              {!scenario.retainTranscript && visibleTurns >= scenario.turns.length ? (
                <div className="mt-3"><Callout tone="warn">The caller refused recording in this scenario — no transcript is retained and no draft is created. The call is transferred to a person instead.</Callout></div>
              ) : null}
            </div>
          )}
          <div className="mt-4 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setStep(1)}
              className="inline-flex min-h-12 cursor-pointer items-center rounded-md border border-border bg-white px-4 py-2 text-sm font-semibold text-ink"
            >
              ← Back
            </button>
            <button
              type="button"
              disabled={!canReview}
              onClick={() => setStep(3)}
              className="inline-flex min-h-12 cursor-pointer items-center rounded-md bg-accent px-4 py-2 text-sm font-semibold text-white hover:bg-accent-dark disabled:cursor-not-allowed disabled:opacity-50"
            >
              Review the draft →
            </button>
          </div>
          {!canReview && isMessage ? (
            <p className="mt-2 text-sm text-ink-2">Give the caller&apos;s name and a message before reviewing the draft.</p>
          ) : null}
        </Card>
      )}

      {step === 3 && scenario && (
        <Card className="p-4">
          <h2 className="text-h2">Step 3 — Review the draft</h2>
          <p className="mt-1 text-sm text-ink-2">
            Nothing is filed yet. This is the draft the review queue will hold — a Facility Manager or Organization Admin still has to confirm it before any task is created.
          </p>
          {draft === null ? (
            <div className="mt-3"><Callout tone="warn">No draft is created for this scenario — the caller refused recording. Sending it for review would create nothing; go back and choose another scenario.</Callout></div>
          ) : (
            <div className="mt-3">
              <dl className="space-y-2 text-sm">
                <div><dt className="text-ink-2">Intent</dt><dd className="font-semibold">{draft.intent} ({Math.round(draft.intentConfidence * 100)}% confident)</dd></div>
                {draft.fields.map((f) => (
                  <div key={f.fieldName}>
                    <dt className="text-ink-2">{f.fieldName.replace("_", " ")}</dt>
                    <dd className="font-semibold">{f.value} <span className="font-normal text-ink-2">({Math.round(f.confidence * 100)}%)</span></dd>
                  </div>
                ))}
                <div><dt className="text-ink-2">Reason</dt><dd>{draft.summary.reason}</dd></div>
                <div><dt className="text-ink-2">Action still needed</dt><dd>{draft.summary.actionStillNeeded}</dd></div>
              </dl>
              {draft.summary.clinicalContent ? (
                <div className="mt-3"><Callout tone="warn">The draft mentions something clinical — a person must review it. Nothing clinical is decided or filed by the voice system.</Callout></div>
              ) : null}
            </div>
          )}
          <div className="mt-4 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setStep(2)}
              className="inline-flex min-h-12 cursor-pointer items-center rounded-md border border-border bg-white px-4 py-2 text-sm font-semibold text-ink"
            >
              ← Back
            </button>
            {draft !== null && (
              isMessage ? (
                <form action={submitMessage}>
                  <input type="hidden" name="facilityId" value={facilityId} />
                  <input type="hidden" name="callerName" value={callerName} />
                  <input type="hidden" name="transcriptText" value={messageText} />
                  <button type="submit" className="inline-flex min-h-12 cursor-pointer items-center rounded-md bg-accent px-4 py-2 text-sm font-semibold text-white hover:bg-accent-dark">
                    Send for human review
                  </button>
                </form>
              ) : (
                <form action={submitCall}>
                  <input type="hidden" name="scenarioId" value={scenario.id} />
                  <input type="hidden" name="facilityId" value={facilityId} />
                  <button type="submit" className="inline-flex min-h-12 cursor-pointer items-center rounded-md bg-accent px-4 py-2 text-sm font-semibold text-white hover:bg-accent-dark">
                    Send for human review
                  </button>
                </form>
              )
            )}
          </div>
          <p className="mt-3 text-sm">
            <Link href="/app/voice" className="font-semibold text-accent">← Back to all calls</Link>
          </p>
        </Card>
      )}
    </div>
  );
}
