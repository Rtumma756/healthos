// Observation wizard — client component (3 steps + success).
// Step 1 Observe: resident, topics, note (typed or voice-dictated).
// Step 2 Confirm: the summary, checked by the recorder before
// anything saves ("Looks right — continue" / "Go back and edit").
// Step 3 Follow up: optional follow-up task (assignee + "How soon?").
// Voice is capture-only: the transcribed text lands in the note
// field for the recorder to check at the confirm step. Speech
// recognition is push-to-talk on iOS/Safari (one tap = one utterance,
// results accumulate) and continuous on desktop — the vendored
// @shared/voice engine (Care Handover, Dec 1, 2026). A disclosure
// sits under the mic button before first use (Chrome sends audio to
// Google). Nothing here is stored in localStorage.
"use client";

import { useActionState, useState } from "react";
import Link from "next/link";
import { Callout, Card, Stepper } from "@/components/ui";
import { recordObservationAction } from "@/lib/actions";
import type { ActionState } from "@/lib/action-helpers";
import { HOW_SOON_OPTIONS, OBSERVATION_FLAGS, OBSERVATION_TOPICS } from "@/lib/services/observations";
import { useSpeechDictation } from "@/lib/@shared/voice/src/speak";

export interface WizardResident {
  id: string;
  displayName: string;
  roomLabel: string | null;
  facilityId: string;
  facilityName: string;
}

export function ObservationWizard({
  residents,
  assigneesByFacility,
}: {
  residents: WizardResident[];
  assigneesByFacility: Record<string, { id: string; name: string }[]>;
}) {
  const [step, setStep] = useState(1);
  const [saved, setSaved] = useState(false);
  const [residentId, setResidentId] = useState(residents[0]?.id ?? "");
  const [topics, setTopics] = useState<string[]>([]);
  const [flags, setFlags] = useState<string[]>([]);
  const [note, setNote] = useState("");
  const [followUp, setFollowUp] = useState(false);
  const [followUpTitle, setFollowUpTitle] = useState("");
  const [assigneeId, setAssigneeId] = useState("");
  const [howSoon, setHowSoon] = useState<string>("Today");
  const [voiceError, setVoiceError] = useState("");

  const dictation = useSpeechDictation({
    onFinalText: (text) => {
      setNote((prev) => (prev ? `${prev.trim()} ${text}` : text));
    },
    onNote: (message) => setVoiceError(message),
  });

  const [state, formAction, pending] = useActionState(
    async (prev: ActionState, fd: FormData): Promise<ActionState> => {
      const result = await recordObservationAction(prev, fd);
      if (result.ok) setSaved(true);
      return result;
    },
    { ok: false } as ActionState,
  );

  const resident = residents.find((r) => r.id === residentId) ?? residents[0];
  const assignees = resident ? (assigneesByFacility[resident.facilityId] ?? []) : [];
  const canContinueStep1 = !!residentId && (topics.length > 0 || note.trim().length > 0);
  const step1Error =
    residentId && topics.length === 0 && note.trim().length === 0
      ? "An observation needs at least one topic or a note — say what was noticed."
      : "";

  function toggle(list: string[], value: string, set: (v: string[]) => void) {
    set(list.includes(value) ? list.filter((v) => v !== value) : [...list, value]);
  }

  if (saved) {
    return (
      <Card className="p-4">
        <h2 className="text-h2">Observation saved</h2>
        <p className="mt-2 text-sm">
          {state.message ?? "Observation saved."}
          {followUp ? " The follow-up task was created with it." : ""}
        </p>
        <div className="mt-4 flex flex-wrap gap-3 text-sm">
          <Link href="/app/ltc/observations/new" className="font-semibold text-accent" onClick={() => setSaved(false)}>
            Record another →
          </Link>
          <Link href="/app/ltc" className="font-semibold text-accent">See all observations →</Link>
          <Link href="/app/ltc/handovers" className="font-semibold text-accent">Open the handover →</Link>
        </div>
      </Card>
    );
  }

  return (
    <form action={formAction} noValidate>
      <Stepper steps={["Observe", "Confirm", "Follow up"]} current={step} />
      <input type="hidden" name="residentReferenceId" value={residentId} />
      {topics.map((t) => (
        <input key={`t-${t}`} type="hidden" name="topics" value={t} />
      ))}
      {flags.map((f) => (
        <input key={`f-${f}`} type="hidden" name="flags" value={f} />
      ))}
      <input type="hidden" name="note" value={note} />
      <input type="hidden" name="followUp" value={followUp ? "on" : ""} />
      <input type="hidden" name="followUpTitle" value={followUpTitle} />
      <input type="hidden" name="assigneeId" value={assigneeId} />
      <input type="hidden" name="howSoon" value={howSoon} />

      {step === 1 ? (
        <Card className="p-4">
          <h2 className="text-h2">Step 1 — Observe</h2>
          <label htmlFor="wiz-resident" className="mb-1 mt-3 block text-xs font-semibold text-ink-2">Resident</label>
          <select
            id="wiz-resident"
            value={residentId}
            onChange={(e) => {
              setResidentId(e.target.value);
              setAssigneeId("");
            }}
            className="mb-3 w-full rounded-md border border-border bg-white px-3 py-2 text-sm"
          >
            {residents.map((r) => (
              <option key={r.id} value={r.id}>
                {r.displayName}
                {r.roomLabel ? ` — ${r.roomLabel}` : ""} · {r.facilityName}
              </option>
            ))}
          </select>

          <p className="mb-1 text-xs font-semibold text-ink-2">What is this about? (pick at least one, or write a note)</p>
          <div className="mb-3 flex flex-wrap gap-2">
            {OBSERVATION_TOPICS.map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => toggle(topics, t, setTopics)}
                aria-pressed={topics.includes(t)}
                className={`min-h-10 rounded-full border px-3 py-1.5 text-sm font-semibold ${
                  topics.includes(t) ? "border-accent bg-accent-tint text-accent" : "border-border bg-white text-ink"
                }`}
              >
                {t}
              </button>
            ))}
          </div>

          <p className="mb-1 text-xs font-semibold text-ink-2">Flags — needs a person to look (optional)</p>
          <div className="mb-3 flex flex-wrap gap-2">
            {OBSERVATION_FLAGS.map((f) => (
              <button
                key={f}
                type="button"
                onClick={() => toggle(flags, f, setFlags)}
                aria-pressed={flags.includes(f)}
                className={`min-h-10 rounded-full border px-3 py-1.5 text-sm font-semibold ${
                  flags.includes(f) ? "border-accent bg-accent-tint text-accent" : "border-border bg-white text-ink"
                }`}
              >
                {f}
              </button>
            ))}
          </div>
          <p className="mb-3 text-xs text-ink-2">
            A fall flag means a Facility Manager must review this within 4 hours. Flags route to a person — they never diagnose or trigger a clinical action.
          </p>

          <label htmlFor="wiz-note" className="mb-1 block text-xs font-semibold text-ink-2">What was noticed? (plain words)</label>
          <textarea
            id="wiz-note"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            rows={4}
            placeholder="e.g. Ate about half of lunch, seemed tired afterwards"
            className="w-full rounded-md border border-border bg-white px-3 py-2 text-sm"
          />
          <div className="mt-2">
            {dictation.supported ? (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setVoiceError("");
                    if (dictation.listening) dictation.stop();
                    else dictation.start();
                  }}
                  className="inline-flex min-h-10 cursor-pointer items-center rounded-md border border-border bg-white px-4 py-2 text-sm font-semibold text-ink hover:bg-muted-surface"
                >
                  {dictation.listening ? "● Listening… tap to stop" : "🎙 Speak it instead"}
                </button>
                <p className="mt-1 text-xs text-ink-2">
                  Voice input sends audio to your browser’s speech service (in Chrome, Google). Your words appear as text above — check them at the confirm step.
                  {dictation.pushToTalk ? " On this device one tap is one utterance — tap again to add more." : ""}
                </p>
                {dictation.listening && dictation.heardSoFar ? <p className="mt-1 text-sm">Heard: {dictation.heardSoFar}</p> : null}
                {dictation.hint ? <p className="mt-1 text-sm text-ink-2">{dictation.hint}</p> : null}
              </>
            ) : (
              <p className="text-xs text-ink-2">Voice input is not available in this browser — type the note instead.</p>
            )}
            {voiceError ? <p className="mt-1 text-sm text-ink-2">{voiceError}</p> : null}
          </div>

          {step1Error ? (
            <div className="mt-3">
              <Callout tone="warn">{step1Error}</Callout>
            </div>
          ) : null}
          <div className="mt-4">
            <button
              type="button"
              disabled={!canContinueStep1}
              onClick={() => setStep(2)}
              className="inline-flex min-h-10 cursor-pointer items-center rounded-md bg-accent px-4 py-2 text-sm font-semibold text-white hover:bg-accent-dark disabled:cursor-not-allowed disabled:opacity-50"
            >
              Check it →
            </button>
          </div>
        </Card>
      ) : null}

      {step === 2 ? (
        <Card className="p-4">
          <h2 className="text-h2">Step 2 — Check it before it is saved</h2>
          <dl className="mt-3 space-y-2 text-sm">
            <div className="flex justify-between gap-4"><dt className="text-ink-2">Resident</dt><dd className="font-semibold">{resident?.displayName}{resident?.roomLabel ? ` · ${resident.roomLabel}` : ""} · {resident?.facilityName}</dd></div>
            <div className="flex justify-between gap-4"><dt className="text-ink-2">Topics</dt><dd className="font-semibold">{topics.length > 0 ? topics.join(" · ") : "—"}</dd></div>
            <div className="flex justify-between gap-4"><dt className="text-ink-2">Flags</dt><dd>{flags.length > 0 ? flags.join(", ") : "None — routine"}</dd></div>
            <div><dt className="text-ink-2">Note</dt><dd className="mt-1">{note || "—"}</dd></div>
          </dl>
          {flags.includes("Fall") ? (
            <div className="mt-3">
              <Callout tone="warn">This carries a fall flag — a Facility Manager will be notified and must review it within 4 hours. It cannot close unreviewed.</Callout>
            </div>
          ) : flags.length > 0 ? (
            <div className="mt-3">
              <Callout tone="info">This carries flags — a Facility Manager or Organization Admin will review it within 1 day.</Callout>
            </div>
          ) : (
            <div className="mt-3">
              <Callout tone="good">No flags — routine. This observation is complete once you confirm it; it will not sit in a review queue.</Callout>
            </div>
          )}
          <div className="mt-4 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setStep(3)}
              className="inline-flex min-h-10 cursor-pointer items-center rounded-md bg-accent px-4 py-2 text-sm font-semibold text-white hover:bg-accent-dark"
            >
              Looks right — continue →
            </button>
            <button
              type="button"
              onClick={() => setStep(1)}
              className="inline-flex min-h-10 cursor-pointer items-center rounded-md border border-border bg-white px-4 py-2 text-sm font-semibold text-ink hover:bg-muted-surface"
            >
              ← Go back and edit
            </button>
          </div>
        </Card>
      ) : null}

      {step === 3 ? (
        <Card className="p-4">
          <h2 className="text-h2">Step 3 — Does anyone need to act on this?</h2>
          <label className="mt-3 flex items-start gap-2 text-sm">
            <input type="checkbox" checked={followUp} onChange={(e) => setFollowUp(e.target.checked)} className="mt-1" />
            <span>Create a follow-up task for this observation</span>
          </label>
          {followUp ? (
            <div className="mt-3">
              <label htmlFor="wiz-title" className="mb-1 block text-xs font-semibold text-ink-2">Task</label>
              <input
                id="wiz-title"
                value={followUpTitle}
                onChange={(e) => setFollowUpTitle(e.target.value)}
                placeholder={`e.g. Check ${resident?.displayName ?? "the resident"} every 2 hours`}
                className="mb-2 w-full rounded-md border border-border bg-white px-3 py-2 text-sm"
              />
              <label htmlFor="wiz-assignee" className="mb-1 block text-xs font-semibold text-ink-2">Who owns it? (only people with access to {resident?.facilityName})</label>
              <select
                id="wiz-assignee"
                value={assigneeId}
                onChange={(e) => setAssigneeId(e.target.value)}
                className="mb-2 w-full rounded-md border border-border bg-white px-3 py-2 text-sm"
              >
                <option value="">No one yet — assign later</option>
                {assignees.map((a) => (
                  <option key={a.id} value={a.id}>{a.name}</option>
                ))}
              </select>
              <p className="mb-1 text-xs font-semibold text-ink-2">How soon?</p>
              <div className="mb-2 flex flex-wrap gap-2">
                {HOW_SOON_OPTIONS.map((h) => (
                  <button
                    key={h}
                    type="button"
                    onClick={() => setHowSoon(h)}
                    aria-pressed={howSoon === h}
                    className={`min-h-10 rounded-full border px-3 py-1.5 text-sm font-semibold ${
                      howSoon === h ? "border-accent bg-accent-tint text-accent" : "border-border bg-white text-ink"
                    }`}
                  >
                    {h}
                  </button>
                ))}
              </div>
              <p className="text-xs text-ink-2">Today = due by the end of today · Tomorrow = by the end of tomorrow · This week = by the end of Sunday. The due date is shown on the task and can be changed there.</p>
            </div>
          ) : (
            <p className="mt-3 text-sm text-ink-2">No task — the observation is saved on its own. A Facility Manager or Organization Admin can still create a follow-up task from the observation afterwards.</p>
          )}
          {state.message ? (
            <div className="mt-3">
              <Callout tone={state.ok ? "good" : "bad"}>{state.message}</Callout>
            </div>
          ) : null}
          <div className="mt-4 flex flex-wrap gap-2">
            <button
              type="submit"
              disabled={pending}
              className="inline-flex min-h-10 cursor-pointer items-center rounded-md bg-accent px-4 py-2 text-sm font-semibold text-white hover:bg-accent-dark disabled:cursor-not-allowed disabled:opacity-50"
            >
              {pending ? "Saving…" : "Save observation"}
            </button>
            <button
              type="button"
              onClick={() => setStep(2)}
              className="inline-flex min-h-10 cursor-pointer items-center rounded-md border border-border bg-white px-4 py-2 text-sm font-semibold text-ink hover:bg-muted-surface"
            >
              ← Back
            </button>
          </div>
        </Card>
      ) : null}
    </form>
  );
}
