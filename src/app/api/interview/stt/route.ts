import { adminDb, budgetAllows, getAiSettings, recordUsage } from "@/lib/ai/beta";
import { rateLimit } from "@/lib/rate-limit";
import { STT_MODEL, speechConfigured, transcribe } from "@/lib/interview/speech";
import { voiceUserId } from "@/lib/voice/route-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

const MAX_BYTES = 4 * 1024 * 1024; // ~2 minutes of compressed audio, under Vercel's request cap

/** POST multipart { audio, lang, seconds } → { text } (OpenAI transcription; the audio is not stored) */
export async function POST(request: Request) {
  const userId = await voiceUserId();
  if (!userId) return Response.json({ error: "Avval tizimga kiring." }, { status: 401 });
  const db = adminDb();
  if (!db || !speechConfigured()) return Response.json({ error: "Ovoz xizmati ulanmagan." }, { status: 503 });
  const form = await request.formData().catch(() => null);
  const file = form?.get("audio");
  const lang = String(form?.get("lang") ?? "uz");
  const seconds = Math.min(120, Math.max(1, Number(form?.get("seconds")) || 30));
  if (!(file instanceof File) || file.size === 0 || file.size > MAX_BYTES) {
    return Response.json({ error: "Ovoz yozuvi juda qisqa yoki juda uzun (2 daqiqagacha)." }, { status: 400 });
  }
  const limit = await rateLimit(`interview-stt:${userId}`, 80, 24 * 60 * 60 * 1000);
  if (!limit.allowed) return Response.json({ error: "Bugungi ovozli javob limiti tugadi." }, { status: 429 });
  if (!(await budgetAllows(db, await getAiSettings(db)))) return Response.json({ error: "AI xizmatining limiti vaqtincha tugadi." }, { status: 429 });
  try {
    const { text, costUsd } = await transcribe(file, lang, seconds);
    await recordUsage(db, { user_id: userId, provider: "openai", feature: "interview_turn", model: STT_MODEL, seconds: Math.round(seconds), cost_usd: costUsd });
    return Response.json({ text });
  } catch (error) {
    console.error("[interview] transcription failed", error instanceof Error ? error.message : error);
    return Response.json({ error: "Ovozni matnga aylantirib bo'lmadi. Qayta urinib ko'ring." }, { status: 502 });
  }
}
