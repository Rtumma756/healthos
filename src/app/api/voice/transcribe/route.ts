// POST /api/voice/transcribe — server-side transcription of an
// uploaded voice recording (VOICE-ARCHITECTURE §8.2 Phase 2, real
// STT: Groq Whisper free tier). The file is transcribed in memory
// and never stored; the transcript text is returned for the caller
// to check and file through the normal voice-message flow (human
// review first, always).
//
// Honest states, never faked:
//  - 503 "Transcription is not configured" when GROQ_API_KEY is
//    absent from server env (no key exists in this repo).
//  - 502 when the provider call itself fails — the caller degrades
//    (transcription_failed + human-review task), never a fake
//    transcript.
import { NextResponse } from "next/server";
import { getCurrentSession } from "@/lib/session";
import { hasPermission } from "@/lib/permissions";
import { transcribeAudioWithGroq, transcriptionStatus } from "@/lib/voice/transcription";
import { isSameOriginRequest } from "@/lib/http-guard";

export async function POST(req: Request) {
  if (!isSameOriginRequest(req)) {
    return NextResponse.json({ error: "Invalid request." }, { status: 403 });
  }
  // Reject oversized uploads before parsing the multipart body.
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > 26 * 1024 * 1024) {
    return NextResponse.json(
      { error: "That recording is larger than 25 MB — keep voice messages short." },
      { status: 413 },
    );
  }
  const ctx = await getCurrentSession();
  if (!ctx) return NextResponse.json({ error: "Sign in first." }, { status: 401 });
  if (!hasPermission(ctx.user.roles, "voice", "create")) {
    return NextResponse.json({ error: "Your role does not allow recording voice messages." }, { status: 403 });
  }
  const status = transcriptionStatus();
  if (!status.configured) {
    return NextResponse.json({ error: status.message, configured: false, provider: "none" }, { status: 503 });
  }
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return NextResponse.json({ error: "Send the recording as multipart form data with a 'file' field." }, { status: 400 });
  }
  const file = form.get("file");
  if (!(file instanceof Blob) || file.size === 0) {
    return NextResponse.json({ error: "Attach a recording first — nothing was uploaded." }, { status: 400 });
  }
  if (file.size > 25 * 1024 * 1024) {
    return NextResponse.json({ error: "That recording is larger than 25 MB — keep voice messages short." }, { status: 413 });
  }
  const language = typeof form.get("language") === "string" ? (form.get("language") as string) : undefined;
  try {
    const result = await transcribeAudioWithGroq(file, {
      filename: (file as File).name || "voice-message.webm",
      language,
    });
    return NextResponse.json({
      text: result.text,
      language: result.language,
      confidence: result.confidence,
      provider: result.provider,
      model: result.model,
      note: "Check the text before filing it — it still needs a person to review it.",
    });
  } catch (err) {
    // Provider error detail stays in the server log; the client gets a
    // plain-words state (audit Dec 21: no internal detail in responses).
    console.error("POST /api/voice/transcribe failed", err);
    const message = err instanceof Error ? err.message : "";
    const configured = !message.includes("not configured");
    return NextResponse.json(
      {
        error: configured
          ? "Transcription failed. Try recording again."
          : "Transcription is not configured.",
        configured,
      },
      { status: configured ? 502 : 503 },
    );
  }
}
