import { z } from "zod";
import { budgetAllows, getAiSettings, recordUsage } from "@/lib/ai/beta";
import { rateLimit } from "@/lib/rate-limit";
import { reviewAnswer } from "@/lib/interview/ai";
import { PRACTICE_MAX_AGE_MS, PRACTICE_MAX_TURNS, ownPractice } from "@/lib/interview/practice";
import { voiceUserId } from "@/lib/voice/route-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const turn = z.object({ question: z.string().trim().min(1).max(600), answer: z.string().trim().max(3000) });
const bodySchema = z.object({
  practiceId: z.number().int().positive(),
  lang: z.enum(["uz", "ru", "en"]),
  country: z.string().trim().min(1).max(80),
  visa: z.string().trim().min(1).max(80),
  level: z.string().trim().min(1).max(20),
  history: z.array(turn).max(PRACTICE_MAX_TURNS),
  current: turn.extend({ answer: z.string().trim().min(1).max(3000) }),
  candidates: z.array(z.object({ id: z.string().max(80), question: z.string().max(600) })).max(20),
});

/** POST one answer → the AI review (cheap model), inside an open practice */
export async function POST(request: Request) {
  const userId = await voiceUserId();
  if (!userId) return Response.json({ error: "Avval tizimga kiring." }, { status: 401 });
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "So'rov noto'g'ri." }, { status: 400 });
  const body = parsed.data;

  const practice = await ownPractice(userId, body.practiceId);
  if (!practice) return Response.json({ error: "Mashq muddati tugagan. Yangi mashq boshlang." }, { status: 410 });
  const limit = await rateLimit(`interview-turn:${body.practiceId}`, PRACTICE_MAX_TURNS, PRACTICE_MAX_AGE_MS);
  if (!limit.allowed) return Response.json({ error: "Bu mashqda tahlil limiti tugadi." }, { status: 429 });
  if (!(await budgetAllows(practice.db, await getAiSettings(practice.db)))) {
    return Response.json({ error: "AI xizmatining limiti vaqtincha tugadi. Keyinroq qayta urinib ko'ring." }, { status: 429 });
  }

  try {
    const r = await reviewAnswer(body);
    await recordUsage(practice.db, {
      user_id: userId,
      provider: r.provider,
      feature: "interview_turn",
      model: r.model,
      input_tokens: r.inputTokens,
      output_tokens: r.outputTokens,
      cost_usd: r.costUsd,
    });
    return Response.json({ review: r.data });
  } catch (error) {
    console.error("[interview] review failed", error instanceof Error ? error.message : error);
    return Response.json({ error: "AI tahlilini hozir tayyorlab bo'lmadi. Qayta urinib ko'ring." }, { status: 502 });
  }
}
