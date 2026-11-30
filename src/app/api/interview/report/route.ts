import { z } from "zod";
import { finalReport } from "@/lib/interview/ai";
import { PRACTICE_MAX_TURNS, ownPractice } from "@/lib/interview/practice";
import { voiceUserId } from "@/lib/voice/route-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const bodySchema = z.object({
  practiceId: z.number().int().positive(),
  lang: z.enum(["uz", "ru", "en"]),
  country: z.string().trim().min(1).max(80),
  visa: z.string().trim().min(1).max(80),
  level: z.string().trim().min(1).max(20),
  turns: z
    .array(z.object({ question: z.string().trim().min(1).max(600), answer: z.string().trim().max(3000) }))
    .min(1)
    .max(PRACTICE_MAX_TURNS),
});

/**
 * POST the whole practice → the final report (strong model), once per
 * practice. Its cost is written onto the practice's own usage row, so the
 * practice stays one AI request.
 */
export async function POST(request: Request) {
  const userId = await voiceUserId();
  if (!userId) return Response.json({ error: "Avval tizimga kiring." }, { status: 401 });
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "So'rov noto'g'ri." }, { status: 400 });
  const body = parsed.data;

  const practice = await ownPractice(userId, body.practiceId);
  if (!practice) return Response.json({ error: "Mashq muddati tugagan. Yangi mashq boshlang." }, { status: 410 });
  if (practice.reported) return Response.json({ error: "Bu mashq uchun hisobot allaqachon tayyorlangan." }, { status: 409 });

  try {
    const r = await finalReport(body);
    await practice.db
      .from("ai_usage")
      .update({
        provider: r.provider,
        model: r.model.slice(0, 60),
        input_tokens: r.inputTokens,
        output_tokens: r.outputTokens,
        cost_usd: Number(r.costUsd.toFixed(6)),
      })
      .eq("id", body.practiceId);
    return Response.json({ report: r.data });
  } catch (error) {
    console.error("[interview] report failed", error instanceof Error ? error.message : error);
    return Response.json({ error: "Yakuniy hisobotni hozir tayyorlab bo'lmadi. Qayta urinib ko'ring." }, { status: 502 });
  }
}
