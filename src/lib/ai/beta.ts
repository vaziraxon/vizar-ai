import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  AI_PLANS,
  DEFAULT_PLAN_LIMITS,
  budgetState,
  resolveAccess,
  tashkentDayStart,
  tashkentMonthStart,
  type AiAccess,
  type AiPlan,
  type PlanLimit,
} from "@/lib/ai/limits";
import { isVoiceModel, type VoiceModel } from "@/lib/ai/pricing";

/**
 * The AI gate, kept on the server (supabase/ai_beta.sql + ai_plans.sql):
 *  - limits come from the user's active subscription plan (ai_plan_limits),
 *    with manual grants (VIP / testers, ai_beta_users) on top
 *  - a daily and a monthly budget for all paid AI calls; the admin is
 *    notified past the alert %, and new AI work stops at 100 %
 *  - every paid call is logged in ai_usage with provider, model and cost
 * Reads and writes use the service role; nothing here trusts the browser.
 */

// The generated database types don't include the AI tables yet
export type AdminDb = SupabaseClient<any, any, any>;

export function adminDb(): AdminDb | null {
  return createAdminClient() as AdminDb | null;
}

export interface AiSettings {
  monthly_budget_usd: number;
  daily_budget_usd: number;
  alert_percent: number;
  alert_day: string | null;
  alert_month: string | null;
  /** AI text answers (Claude, OpenAI as fallback) */
  claude_enabled: boolean;
  voice_enabled: boolean;
  voice_model: VoiceModel;
}

const DEFAULT_SETTINGS: AiSettings = {
  monthly_budget_usd: 0,
  daily_budget_usd: 0,
  alert_percent: 80,
  alert_day: null,
  alert_month: null,
  claude_enabled: false,
  voice_enabled: false,
  voice_model: "gpt-realtime-2.1-mini",
};

/** The admin's settings; everything off when the table isn't there yet */
export async function getAiSettings(db: AdminDb): Promise<AiSettings> {
  const { data } = await db.from("ai_settings").select("*").eq("id", 1).maybeSingle();
  if (!data) return DEFAULT_SETTINGS;
  const monthly = Number(data.monthly_budget_usd) || 0;
  return {
    monthly_budget_usd: monthly,
    // Before ai_plans.sql there is no daily budget: the monthly one applies
    daily_budget_usd: data.daily_budget_usd === undefined ? monthly : Number(data.daily_budget_usd) || 0,
    alert_percent: Number(data.alert_percent) || 80,
    alert_day: data.alert_day ?? null,
    alert_month: data.alert_month ?? null,
    claude_enabled: Boolean(data.claude_enabled),
    voice_enabled: Boolean(data.voice_enabled),
    voice_model: isVoiceModel(data.voice_model) ? data.voice_model : DEFAULT_SETTINGS.voice_model,
  };
}

export async function getPlanLimits(db: AdminDb): Promise<Record<AiPlan, PlanLimit>> {
  const { data } = await db.from("ai_plan_limits").select("plan, text_daily, text_total, voice_seconds");
  const limits = { ...DEFAULT_PLAN_LIMITS };
  for (const row of data ?? []) {
    if ((AI_PLANS as readonly string[]).includes(row.plan)) {
      limits[row.plan as AiPlan] = {
        text_daily: Number(row.text_daily),
        text_total: row.text_total === null ? null : Number(row.text_total),
        voice_seconds: Number(row.voice_seconds),
      };
    }
  }
  return limits;
}

/** The user's plan and limits right now */
export async function getAccess(db: AdminDb, userId: string, now = new Date()): Promise<AiAccess> {
  const iso = now.toISOString();
  const [subRes, grantRes, limits] = await Promise.all([
    db
      .from("subscriptions")
      .select("plan, starts_at, expires_at")
      .eq("user_id", userId)
      .eq("status", "active")
      .lte("starts_at", iso)
      .gt("expires_at", iso)
      .order("expires_at", { ascending: false })
      .limit(1)
      .maybeSingle(),
    db.from("ai_beta_users").select("*").eq("user_id", userId).maybeSingle(),
    getPlanLimits(db),
  ]);
  const grant = grantRes.data
    ? {
        voice_seconds: grantRes.data.voice_seconds ?? null,
        text_daily: grantRes.data.text_daily ?? null,
        added_at: grantRes.data.added_at,
      }
    : null;
  return resolveAccess(subRes.data ?? null, grant, limits);
}

type Spend = { total: number; anthropic: number; openai: number };

/** Spent today and this month (Tashkent), in total and per provider */
export async function spendSummary(db: AdminDb, now = new Date()): Promise<{ day: Spend; month: Spend }> {
  const dayStart = tashkentDayStart(now).toISOString();
  const { data } = await db.from("ai_usage").select("provider, cost_usd, created_at").gte("created_at", tashkentMonthStart(now).toISOString());
  const day: Spend = { total: 0, anthropic: 0, openai: 0 };
  const month: Spend = { total: 0, anthropic: 0, openai: 0 };
  for (const row of data ?? []) {
    const cost = Number(row.cost_usd) || 0;
    const p = row.provider === "openai" ? "openai" : "anthropic";
    month.total += cost;
    month[p] += cost;
    if (row.created_at >= dayStart) {
      day.total += cost;
      day[p] += cost;
    }
  }
  return { day, month };
}

/** Kept for callers that only need the monthly figures */
export async function monthSpend(db: AdminDb, now = new Date()) {
  return (await spendSummary(db, now)).month;
}

/**
 * May new AI work start? Stops at the daily or monthly budget; past the
 * alert % the site editors get a notification (once per day / month).
 * `planned` is the most a new voice session can still cost.
 */
export async function budgetAllows(db: AdminDb, settings: AiSettings, planned = 0, now = new Date()): Promise<boolean> {
  const { day, month } = await spendSummary(db, now);
  const dayState = budgetState(day.total + planned, settings.daily_budget_usd, settings.alert_percent);
  const monthState = budgetState(month.total + planned, settings.monthly_budget_usd, settings.alert_percent);
  if (dayState !== "ok" || monthState !== "ok") {
    const withPlanned = (x: Spend) => ({ ...x, total: x.total + planned });
    await alertEditors(db, settings, { day: withPlanned(day), month: withPlanned(month) }, now);
  }
  return dayState !== "stop" && monthState !== "stop";
}

async function alertEditors(db: AdminDb, settings: AiSettings, spend: { day: Spend; month: Spend }, now: Date) {
  const today = tashkentDayStart(now).toISOString().slice(0, 10);
  const monthKey = tashkentMonthStart(now).toISOString().slice(0, 10);
  const dayHit = budgetState(spend.day.total, settings.daily_budget_usd, settings.alert_percent) !== "ok" && settings.alert_day !== today;
  const monthHit = budgetState(spend.month.total, settings.monthly_budget_usd, settings.alert_percent) !== "ok" && settings.alert_month !== monthKey;
  if (!dayHit && !monthHit) return;
  // Mark first, so two requests don't both send
  const patch: Record<string, string> = {};
  if (dayHit) patch.alert_day = today;
  if (monthHit) patch.alert_month = monthKey;
  const { error } = await db.from("ai_settings").update(patch).eq("id", 1);
  if (error) return; // ai_plans.sql not applied yet: no alert columns
  const { data: editors } = await db.from("site_editors").select("email");
  const emails = new Set((editors ?? []).map((e: { email: string }) => e.email.toLowerCase()));
  if (!emails.size) return;
  const { data: users } = await db.auth.admin.listUsers({ page: 1, perPage: 200 });
  const ids = (users?.users ?? []).filter((u) => u.email && emails.has(u.email.toLowerCase())).map((u) => u.id);
  const usd = (n: number) => `$${n.toFixed(2)}`;
  const message = [
    dayHit ? `Bugun: ${usd(spend.day.total)} / ${usd(settings.daily_budget_usd)}.` : "",
    monthHit ? `Shu oy: ${usd(spend.month.total)} / ${usd(settings.monthly_budget_usd)}.` : "",
    "100% ga yetganda AI avtomatik to‘xtaydi. /admin/ai",
  ]
    .filter(Boolean)
    .join(" ");
  if (ids.length) {
    await db.from("notifications").insert(ids.map((user_id) => ({ user_id, type: "system", title: "AI byudjeti tugashiga yaqin", message })));
  }
}

/** Each counts as one of the day's AI answers; an interview practice (interview_report) counts once */
export type TextFeature = "kb_answer" | "doc_advice" | "interview_report";
export const TEXT_FEATURES: TextFeature[] = ["kb_answer", "doc_advice", "interview_report"];
export type TextDenied = "not_configured" | "disabled" | "budget" | "daily_limit" | "free_limit";

/** Uzbek source text shown instead of an AI answer */
export const TEXT_DENIED_NOTICE: Record<TextDenied, string> = {
  not_configured: "AI javoblari hozircha ulanmagan. Savolingiz bo‘yicha kitobdan eng mos bo‘limlar va rasmiy manbalar ko‘rsatiladi.",
  disabled: "AI maslahatchi vaqtincha to‘xtatilgan. Kitobdan eng mos bo‘limlar ko‘rsatildi.",
  budget: "AI xizmatining limiti vaqtincha tugadi. Kitobdan eng mos bo‘limlar ko‘rsatildi.",
  daily_limit: "Bugungi AI savollar limiti tugadi — ertaga soat 00:00 da (Toshkent) yangilanadi. Kitobdan eng mos bo‘limlar ko‘rsatildi.",
  free_limit: "Bepul 3 ta AI savol ishlatildi. Ko‘proq savol uchun tariflardan birini tanlang. Kitobdan eng mos bo‘limlar ko‘rsatildi.",
};

export type TextTicket = { ok: true; db: AdminDb; usageId: number; access: AiAccess } | { ok: false; reason: TextDenied };

const aiKeysSet = () => Boolean(process.env.ANTHROPIC_API_KEY?.trim() || process.env.OPENAI_API_KEY?.trim());

/**
 * Reserves one AI text answer before any provider is called: a usage row is
 * written first and counted, so parallel requests can't slip past the
 * limit. Call finishText() with the real usage, or cancelText() when no
 * provider answered.
 */
export async function reserveText(userId: string, feature: TextFeature): Promise<TextTicket> {
  const db = adminDb();
  if (!db || !aiKeysSet()) return { ok: false, reason: "not_configured" };
  const [settings, access] = await Promise.all([getAiSettings(db), getAccess(db, userId)]);
  if (!settings.claude_enabled) return { ok: false, reason: "disabled" };
  if (!(await budgetAllows(db, settings))) return { ok: false, reason: "budget" };

  const { data: row, error } = await db
    .from("ai_usage")
    .insert({ user_id: userId, provider: "anthropic", feature, model: "pending" })
    .select("id")
    .single();
  if (error || !row) return { ok: false, reason: "not_configured" };

  const base = () =>
    db.from("ai_usage").select("id", { count: "exact", head: true }).eq("user_id", userId).in("feature", TEXT_FEATURES);
  const { count: today } = await base().gte("created_at", tashkentDayStart(new Date()).toISOString());
  let refused: TextDenied | null = null;
  // The Free trial cap first: it tells the user what to do (choose a plan)
  if (access.textTotal !== null) {
    const { count: total } = await base();
    if ((total ?? 0) > access.textTotal) refused = "free_limit";
  }
  if (!refused && (today ?? 0) > access.textDaily) refused = "daily_limit";
  if (refused) {
    await db.from("ai_usage").delete().eq("id", row.id);
    return { ok: false, reason: refused };
  }
  return { ok: true, db, usageId: row.id, access };
}

export async function finishText(
  ticket: Extract<TextTicket, { ok: true }>,
  result: { provider: "anthropic" | "openai"; model: string; inputTokens: number; outputTokens: number; costUsd: number }
) {
  await ticket.db
    .from("ai_usage")
    .update({
      provider: result.provider,
      model: result.model.slice(0, 60),
      input_tokens: result.inputTokens,
      output_tokens: result.outputTokens,
      cost_usd: Number(result.costUsd.toFixed(6)),
    })
    .eq("id", ticket.usageId);
}

/** No provider answered: give the request back */
export async function cancelText(ticket: Extract<TextTicket, { ok: true }>) {
  await ticket.db.from("ai_usage").delete().eq("id", ticket.usageId);
}

/** Logs a paid call that isn't a daily text answer (voice minutes, voice evaluation) */
export async function recordUsage(
  db: AdminDb,
  row: {
    user_id: string;
    provider: "anthropic" | "openai";
    feature: "voice_session" | "voice_eval" | "interview_turn";
    model: string;
    input_tokens?: number;
    output_tokens?: number;
    seconds?: number;
    cost_usd: number;
  }
) {
  await db.from("ai_usage").insert({ ...row, cost_usd: Number(row.cost_usd.toFixed(6)) });
}

/** For pages: may the signed-in user get AI text answers at all (keys set, switched on) */
export async function aiTextAvailable(userId: string | null | undefined): Promise<boolean> {
  if (!userId || !aiKeysSet()) return false;
  const db = adminDb();
  return db ? (await getAiSettings(db)).claude_enabled : false;
}
