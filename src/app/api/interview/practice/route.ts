import { TEXT_DENIED_NOTICE, reserveText } from "@/lib/ai/beta";
import { voiceUserId } from "@/lib/voice/route-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST → { ai: true, practiceId } when the AI review is available for a new
 * practice (counts as one of the day's AI requests), or { ai: false, notice }
 * — the practice then runs without AI scores (no made-up percentages).
 */
export async function POST() {
  const userId = await voiceUserId();
  if (!userId) return Response.json({ error: "Avval tizimga kiring." }, { status: 401 });
  const ticket = await reserveText(userId, "interview_report");
  if (!ticket.ok) return Response.json({ ai: false, notice: TEXT_DENIED_NOTICE[ticket.reason] });
  return Response.json({ ai: true, practiceId: ticket.usageId });
}
