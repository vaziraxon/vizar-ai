"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { adminDb } from "@/lib/ai/beta";
import { isVoiceModel } from "@/lib/ai/pricing";
import { AI_PLANS } from "@/lib/ai/limits";
import { getTestimonialEditorContext } from "@/lib/testimonials/admin";

const BASE = "/admin/ai";
const UUID = /^[0-9a-f-]{36}$/i;

function back(params: Record<string, string>): never {
  redirect(`${BASE}?${new URLSearchParams(params).toString()}`);
}

/** Admin email (ADMIN_EMAILS) and a site_editors row, then the service-role client */
async function editorDb() {
  const ctx = await getTestimonialEditorContext();
  if (!ctx.userId || !ctx.isAdmin || !ctx.isEditor) back({ error: "AI beta'ni boshqarish huquqi yo‘q." });
  const db = adminDb();
  if (!db) back({ error: "Server kaliti sozlanmagan." });
  return db!;
}

/** Manual AI grant by email (VIP / testers; at most 25): optional voice minutes and daily answers */
export async function addBetaUserAction(form: FormData) {
  const db = await editorDb();
  const email = String(form.get("email") ?? "").trim().toLowerCase();
  const note = String(form.get("note") ?? "").trim().slice(0, 200) || null;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) back({ error: "Email noto‘g‘ri." });

  let userId: string | null = null;
  for (let page = 1; page <= 10 && !userId; page++) {
    const { data, error } = await db.auth.admin.listUsers({ page, perPage: 200 });
    if (error) back({ error: "Foydalanuvchilarni o‘qib bo‘lmadi." });
    userId = data.users.find((u) => u.email?.toLowerCase() === email)?.id ?? null;
    if (data.users.length < 200) break;
  }
  if (!userId) back({ error: "Bu email bilan ro‘yxatdan o‘tgan foydalanuvchi topilmadi." });

  const minutes = String(form.get("voice_minutes") ?? "").trim();
  const daily = String(form.get("text_daily") ?? "").trim();
  const grant: Record<string, unknown> = { user_id: userId, note };
  if (minutes) grant.voice_seconds = Math.max(0, Math.min(6000, Math.round(Number(minutes)))) * 60;
  if (daily) grant.text_daily = Math.max(0, Math.min(1000, Math.round(Number(daily))));
  const { error } = await db.from("ai_beta_users").insert(grant);
  if (error) {
    back({ error: error.code === "23505" ? "Bu foydalanuvchi allaqachon beta'da." : /25/.test(error.message) ? "Beta 25 kishi bilan cheklangan." : "Qo‘shib bo‘lmadi." });
  }
  revalidatePath(BASE);
  back({ ok: "Beta'ga qo‘shildi." });
}

export async function removeBetaUserAction(form: FormData) {
  const db = await editorDb();
  const id = String(form.get("user_id") ?? "");
  if (!UUID.test(id)) back({ error: "Noto‘g‘ri so‘rov." });
  const { error } = await db.from("ai_beta_users").delete().eq("user_id", id);
  if (error) back({ error: "O‘chirib bo‘lmadi." });
  revalidatePath(BASE);
  back({ ok: "Beta'dan chiqarildi." });
}

export async function saveAiSettingsAction(form: FormData) {
  const db = await editorDb();
  const num = (k: string) => Number(String(form.get(k) ?? "").replace(",", "."));
  const budget = num("monthly_budget_usd");
  const daily = num("daily_budget_usd");
  const alert = num("alert_percent");
  const model = String(form.get("voice_model") ?? "");
  if (!Number.isFinite(budget) || budget < 0 || budget > 1000) back({ error: "Byudjet 0–1000 $ oralig‘ida bo‘lsin." });
  if (!Number.isFinite(daily) || daily < 0 || daily > 1000) back({ error: "Kunlik byudjet 0–1000 $ oralig‘ida bo‘lsin." });
  if (!Number.isFinite(alert) || alert < 10 || alert > 100) back({ error: "Ogohlantirish 10–100 % oralig‘ida bo‘lsin." });
  if (!isVoiceModel(model)) back({ error: "Ovoz modeli noto‘g‘ri." });
  const { error } = await db
    .from("ai_settings")
    .update({
      monthly_budget_usd: Math.round(budget * 100) / 100,
      daily_budget_usd: Math.round(daily * 100) / 100,
      alert_percent: Math.round(alert),
      voice_model: model,
      claude_enabled: form.get("claude_enabled") === "on",
      voice_enabled: form.get("voice_enabled") === "on",
      updated_at: new Date().toISOString(),
    })
    .eq("id", 1);
  if (error) back({ error: "Saqlab bo‘lmadi." });
  revalidatePath(BASE);
  back({ ok: "Sozlamalar saqlandi." });
}

/** Plan limits (ai_plan_limits): answers per day, lifetime cap, voice minutes per period */
export async function savePlanLimitsAction(form: FormData) {
  const db = await editorDb();
  const rows = [];
  for (const plan of AI_PLANS) {
    const daily = Number(form.get(`${plan}_text_daily`));
    const totalRaw = String(form.get(`${plan}_text_total`) ?? "").trim();
    const minutes = Number(form.get(`${plan}_voice_minutes`));
    if (![daily, minutes].every((n) => Number.isFinite(n) && n >= 0) || daily > 1000 || minutes > 6000) back({ error: "Limit qiymatlari noto‘g‘ri." });
    const total = totalRaw === "" ? null : Math.round(Number(totalRaw));
    if (total !== null && (!Number.isFinite(total) || total < 0)) back({ error: "Umumiy limit noto‘g‘ri." });
    rows.push({ plan, text_daily: Math.round(daily), text_total: total, voice_seconds: Math.round(minutes) * 60, updated_at: new Date().toISOString() });
  }
  const { error } = await db.from("ai_plan_limits").upsert(rows, { onConflict: "plan" });
  if (error) back({ error: "Saqlab bo‘lmadi (supabase/ai_plans.sql qo‘llanganmi?)." });
  revalidatePath(BASE);
  back({ ok: "Tarif limitlari saqlandi." });
}
