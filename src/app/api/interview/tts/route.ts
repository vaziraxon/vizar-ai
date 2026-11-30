import { z } from "zod";
import { adminDb, budgetAllows, getAiSettings, recordUsage } from "@/lib/ai/beta";
import { rateLimit } from "@/lib/rate-limit";
import { TTS_MODEL, speak, speechConfigured } from "@/lib/interview/speech";
import { voiceUserId } from "@/lib/voice/route-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

const bodySchema = z.object({ text: z.string().trim().min(1).max(600), lang: z.enum(["uz", "ru", "en"]) });

/** POST { text, lang } → MP3 of the question read aloud (OpenAI), or 503 to use the browser's voice */
export async function POST(request: Request) {
  const userId = await voiceUserId();
  if (!userId) return Response.json({ error: "Avval tizimga kiring." }, { status: 401 });
  const db = adminDb();
  if (!db || !speechConfigured()) return Response.json({ error: "Ovoz xizmati ulanmagan." }, { status: 503 });
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "So'rov noto'g'ri." }, { status: 400 });
  const limit = await rateLimit(`interview-tts:${userId}`, 80, 24 * 60 * 60 * 1000);
  if (!limit.allowed) return Response.json({ error: "Bugungi tinglash limiti tugadi." }, { status: 429 });
  if (!(await budgetAllows(db, await getAiSettings(db)))) return Response.json({ error: "AI xizmatining limiti vaqtincha tugadi." }, { status: 429 });
  try {
    const { audio, costUsd } = await speak(parsed.data.text, parsed.data.lang);
    await recordUsage(db, { user_id: userId, provider: "openai", feature: "interview_turn", model: TTS_MODEL, cost_usd: costUsd });
    return new Response(new Uint8Array(audio), { headers: { "Content-Type": "audio/mpeg", "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("[interview] tts failed", error instanceof Error ? error.message : error);
    return Response.json({ error: "Savolni ovozga aylantirib bo'lmadi." }, { status: 502 });
  }
}
