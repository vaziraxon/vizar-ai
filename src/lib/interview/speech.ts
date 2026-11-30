import "server-only";
import OpenAI from "openai";

/**
 * Listening and speaking for the written practice, through OpenAI so it
 * works in Uzbek, Russian and English on Android, iPhone and desktop (the
 * browser's own speech tools have no Uzbek voice, and iPhone has no
 * dictation for websites). Audio is not stored.
 *
 * Costs are estimates for the budget (OpenAI price list, 2026-12-01; the
 * provider bills per token): speech ~ $0.015 per minute of audio,
 * transcription ~ $0.003 per minute.
 */
export const TTS_MODEL = "gpt-4o-mini-tts";
export const STT_MODEL = "gpt-4o-mini-transcribe";
const TTS_PER_MINUTE = 0.015;
const STT_PER_MINUTE = 0.003;
/** Roughly how many characters one minute of speech holds */
const CHARS_PER_MINUTE = 850;

export const speechConfigured = () => Boolean(process.env.OPENAI_API_KEY?.trim());
const client = () => new OpenAI({ apiKey: process.env.OPENAI_API_KEY, timeout: 30_000, maxRetries: 1 });

const ACCENT: Record<string, string> = {
  uz: "Speak clear, natural Uzbek (Latin script text), at a calm consular-officer pace.",
  ru: "Speak clear, natural Russian at a calm consular-officer pace.",
  en: "Speak clear, neutral English at a calm consular-officer pace.",
};

export async function speak(text: string, lang: string) {
  const res = await client().audio.speech.create({
    model: TTS_MODEL,
    voice: "marin",
    input: text,
    instructions: ACCENT[lang] ?? ACCENT.en,
    response_format: "mp3",
  });
  const audio = Buffer.from(await res.arrayBuffer());
  return { audio, costUsd: (text.length / CHARS_PER_MINUTE) * TTS_PER_MINUTE };
}

/** The transcriber rejects "uz", so Uzbek is auto-detected; ru / en are pinned */
export async function transcribe(file: File, lang: string, seconds: number) {
  const res = await client().audio.transcriptions.create({
    file,
    model: STT_MODEL,
    ...(lang === "ru" || lang === "en" ? { language: lang } : {}),
  });
  return { text: (res.text ?? "").trim(), costUsd: (Math.max(1, seconds) / 60) * STT_PER_MINUTE };
}
