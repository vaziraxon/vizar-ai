import "server-only";
import { adminDb, type AdminDb } from "@/lib/ai/beta";

/**
 * An interview practice is one ai_usage row (feature interview_report),
 * reserved when the practice starts — so a whole practice counts as one of
 * the day's AI requests. Per-answer reviews and voice helpers are logged
 * separately (interview_turn) and are allowed only while the practice row
 * is fresh and belongs to the user.
 */
export const PRACTICE_MAX_AGE_MS = 3 * 60 * 60 * 1000;
export const PRACTICE_MAX_TURNS = 25;

export async function ownPractice(userId: string, practiceId: number): Promise<{ db: AdminDb; reported: boolean } | null> {
  const db = adminDb();
  if (!db || !Number.isSafeInteger(practiceId) || practiceId <= 0) return null;
  const { data } = await db
    .from("ai_usage")
    .select("id, model, created_at")
    .eq("id", practiceId)
    .eq("user_id", userId)
    .eq("feature", "interview_report")
    .maybeSingle();
  if (!data || Date.now() - Date.parse(data.created_at) > PRACTICE_MAX_AGE_MS) return null;
  return { db, reported: data.model !== "pending" };
}
