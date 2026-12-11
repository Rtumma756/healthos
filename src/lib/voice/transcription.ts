// Real transcription — VOICE-ARCHITECTURE §8.2 Phase 2, real STT.
// Two free paths, in this order:
//  1. Browser Web Speech API (already wired in the voice wizard —
//     @shared/voice dictation, with the §10 disclosure shown before
//     first use: Chrome sends audio to Google). No server, no key.
//  2. Server-side Groq Whisper (free tier): an uploaded/recorded
//     audio file is transcribed by POSTing to Groq's OpenAI-compatible
//     audio endpoint with GROQ_API_KEY from server env only.
//
// ALWAYS-FREE RULE: no key exists in this repo and none is created
// here. When GROQ_API_KEY is absent the route reports honestly —
// `configured: false`, "transcription not configured" — and Layer C
// marks the call `transcription_failed` and creates a human-review
// task from the call log instead of from a transcript. A transcript
// is NEVER faked, and a failed transcription is NEVER presented as
// transcribed (§2.3 degradation rule).

export interface TranscriptionStatus {
  /** Which STT path, if any, is available server-side right now. */
  configured: boolean;
  provider: "groq-whisper" | "none";
  /** Honest user-facing state — shown in the UI when not configured. */
  message: string;
}

export function transcriptionStatus(env: Partial<NodeJS.ProcessEnv> = process.env): TranscriptionStatus {
  if (env.GROQ_API_KEY?.trim()) {
    return {
      configured: true,
      provider: "groq-whisper",
      message: "Server transcription is available (Groq Whisper, free tier).",
    };
  }
  return {
    configured: false,
    provider: "none",
    message:
      "Server transcription is not configured — no GROQ_API_KEY in server env. Record in the browser (speech recognition) or type the message; an uploaded recording will wait for a person to transcribe it.",
  };
}

export interface TranscribeResult {
  text: string;
  language: string | null;
  /** Whisper word/segment confidence is not exposed by the API —
   *  callers must not invent one; null means "not reported". */
  confidence: null;
  provider: "groq-whisper";
  model: string;
}

const GROQ_WHISPER_URL = "https://api.groq.com/openai/v1/audio/transcriptions";
const GROQ_WHISPER_MODEL = "whisper-large-v3-turbo";

/** Transcribe an audio file with Groq Whisper. Throws on any
 *  failure — the caller degrades (transcription_failed + human
 *  review task), never a fake transcript. `fetchFn` is injectable
 *  so tests can prove the degradation path without a network call. */
export async function transcribeAudioWithGroq(
  audio: Blob,
  opts: { filename?: string; language?: string; apiKey?: string; fetchFn?: typeof fetch } = {},
): Promise<TranscribeResult> {
  const apiKey = opts.apiKey ?? process.env.GROQ_API_KEY?.trim();
  if (!apiKey) {
    throw new Error(
      "Transcription is not configured: GROQ_API_KEY is absent from server env. No transcript was produced — mark the call transcription_failed and create a human-review task.",
    );
  }
  const form = new FormData();
  form.append("file", audio, opts.filename ?? "voice-message.webm");
  form.append("model", GROQ_WHISPER_MODEL);
  if (opts.language) form.append("language", opts.language);
  form.append("response_format", "verbose_json");
  const fetchFn = opts.fetchFn ?? fetch;
  const res = await fetchFn(GROQ_WHISPER_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}` },
    body: form,
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`Groq Whisper transcription failed (${res.status}): ${text.slice(0, 200)}`);
  }
  const json = (await res.json()) as { text?: string; language?: string };
  if (!json.text?.trim()) {
    throw new Error("Groq Whisper returned an empty transcript — nothing was transcribed.");
  }
  return { text: json.text.trim(), language: json.language ?? opts.language ?? null, confidence: null, provider: "groq-whisper", model: GROQ_WHISPER_MODEL };
}

/** The browser speech-recognition disclosure (§10) — shown before
 *  first use on every voice surface that uses it. */
export const BROWSER_STT_DISCLOSURE =
  "This uses your browser's speech recognition, which sends audio to Google (Chrome). Nothing is stored in this browser — the text you dictate lands in the message box for you to check.";
