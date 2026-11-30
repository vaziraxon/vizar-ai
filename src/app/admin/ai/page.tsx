import type { Metadata } from "next";
import type { ReactNode } from "react";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { Notice, Stat, formatDate } from "@/components/knowledge/admin-ui";
import { addBetaUserAction, removeBetaUserAction, saveAiSettingsAction, savePlanLimitsAction } from "@/lib/actions/ai-beta";
import { adminDb, getAiSettings, getPlanLimits, spendSummary } from "@/lib/ai/beta";
import { AI_PLANS, budgetState, tashkentMonthStart } from "@/lib/ai/limits";
import { TEXT_MODELS, VOICE_MODELS, voicePlanPerMinute } from "@/lib/ai/pricing";
import { getTestimonialEditorContext } from "@/lib/testimonials/admin";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "AI boshqaruvi", robots: { index: false } };

const usd = (n: number) => `$${n.toFixed(n < 1 ? 4 : 2)}`;
const minutes = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`;
const PLAN_NAME: Record<string, string> = { free: "Free", standard: "Standard", premium: "Premium", pro: "Pro", vip: "VIP" };

/**
 * AI control: budgets (daily / monthly, alert %), plan limits, manual grants,
 * spend per provider and per user. Figures are read fresh on every load.
 */
export default async function AiAdminPage({ searchParams }: { searchParams: { ok?: string; error?: string } }) {
  const ctx = await getTestimonialEditorContext();
  const db = adminDb();

  let body: ReactNode;
  if (!ctx.isAdmin || !ctx.isEditor) {
    body = <p className="card p-5 text-body text-ink-700">Bu sahifa faqat sayt muharrirlari uchun.</p>;
  } else if (!db) {
    body = <p className="card p-5 text-body text-ink-700">Server kaliti (SUPABASE_SERVICE_ROLE_KEY) sozlanmagan.</p>;
  } else {
    const now = new Date();
    const [settings, limits, spend, grantsRes, usageRes, monthRows] = await Promise.all([
      getAiSettings(db),
      getPlanLimits(db),
      spendSummary(db, now),
      db.from("ai_beta_users").select("*").order("added_at"),
      db.from("ai_usage").select("provider, feature, model, cost_usd, seconds, created_at").order("created_at", { ascending: false }).limit(25),
      db.from("ai_usage").select("user_id, provider, feature, cost_usd").gte("created_at", tashkentMonthStart(now).toISOString()),
    ]);
    const { data: usersPage } = await db.auth.admin.listUsers({ page: 1, perPage: 200 });
    const emailOf = new Map((usersPage?.users ?? []).map((u) => [u.id, u.email ?? "—"]));
    const grants = grantsRes.data ?? [];
    const keys = { anthropic: Boolean(process.env.ANTHROPIC_API_KEY?.trim()), openai: Boolean(process.env.OPENAI_API_KEY?.trim()) };

    // Per user this month: text vs voice
    const perUser = new Map<string, { text: number; voice: number }>();
    for (const r of monthRows.data ?? []) {
      if (!r.user_id) continue;
      const e = perUser.get(r.user_id) ?? { text: 0, voice: 0 };
      const cost = Number(r.cost_usd) || 0;
      if (r.feature === "voice_session" || r.feature === "voice_eval") e.voice += cost;
      else e.text += cost;
      perUser.set(r.user_id, e);
    }
    const topUsers = [...perUser.entries()].sort((a, b) => b[1].text + b[1].voice - (a[1].text + a[1].voice)).slice(0, 15);
    const dayState = budgetState(spend.day.total, settings.daily_budget_usd, settings.alert_percent);
    const monthState = budgetState(spend.month.total, settings.monthly_budget_usd, settings.alert_percent);

    body = (
      <>
        {(dayState !== "ok" || monthState !== "ok") && (
          <p role="alert" className="mb-6 rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-body-sm text-red-800 dark:border-red-400/20 dark:bg-red-400/10 dark:text-red-200">
            {dayState === "stop" || monthState === "stop"
              ? "Byudjet tugadi — yangi AI so‘rov va ovozli suhbatlar to‘xtatilgan."
              : `Byudjetning ${settings.alert_percent}% dan ko‘pi ishlatildi.`}
          </p>
        )}
        <div className="grid gap-3 sm:grid-cols-4">
          <Stat label="Bugun" value={usd(spend.day.total)} hint={`Kunlik byudjet ${usd(settings.daily_budget_usd)}`} />
          <Stat label="Shu oy" value={usd(spend.month.total)} hint={`Oylik byudjet ${usd(settings.monthly_budget_usd)}`} />
          <Stat label="Claude (Anthropic)" value={usd(spend.month.anthropic)} hint={`bugun ${usd(spend.day.anthropic)} · kalit ${keys.anthropic ? "bor" : "yo‘q"}`} />
          <Stat label="OpenAI" value={usd(spend.month.openai)} hint={`bugun ${usd(spend.day.openai)} · kalit ${keys.openai ? "bor" : "yo‘q"}`} />
        </div>

        <section className="card mt-6 p-5">
          <h2 className="font-semibold text-ink-950">Byudjet va sozlamalar</h2>
          <form action={saveAiSettingsAction} className="mt-4 grid gap-4 sm:grid-cols-3">
            <label className="text-body-sm text-ink-700">
              Oylik byudjet ($)
              <input name="monthly_budget_usd" type="number" min={0} max={1000} step="0.01" defaultValue={settings.monthly_budget_usd} className="input mt-1 h-11" />
            </label>
            <label className="text-body-sm text-ink-700">
              Kunlik byudjet ($)
              <input name="daily_budget_usd" type="number" min={0} max={1000} step="0.01" defaultValue={settings.daily_budget_usd} className="input mt-1 h-11" />
            </label>
            <label className="text-body-sm text-ink-700">
              Ogohlantirish (% dan keyin)
              <input name="alert_percent" type="number" min={10} max={100} defaultValue={settings.alert_percent} className="input mt-1 h-11" />
            </label>
            <label className="text-body-sm text-ink-700 sm:col-span-3">
              Ovoz modeli
              <select name="voice_model" defaultValue={settings.voice_model} className="input mt-1 h-11">
                {VOICE_MODELS.map((m) => (
                  <option key={m} value={m}>
                    {m} — ~{usd(voicePlanPerMinute(m))}/daq
                  </option>
                ))}
              </select>
            </label>
            <label className="flex min-h-[44px] items-center gap-2 text-body-sm text-ink-800">
              <input type="checkbox" name="claude_enabled" defaultChecked={settings.claude_enabled} className="h-5 w-5" /> AI matnli javoblar yoqilgan
            </label>
            <label className="flex min-h-[44px] items-center gap-2 text-body-sm text-ink-800">
              <input type="checkbox" name="voice_enabled" defaultChecked={settings.voice_enabled} className="h-5 w-5" /> Ovozli suhbat yoqilgan
            </label>
            <p className="text-caption text-ink-500 sm:col-span-3">
              Matn: oddiy savol — {TEXT_MODELS.anthropic.simple}, murakkab — {TEXT_MODELS.anthropic.complex}; Claude ishlamasa — {TEXT_MODELS.openai.simple} / {TEXT_MODELS.openai.complex}.
              Ogohlantirish muharrirlarga bildirishnoma bo‘lib boradi; 100% da AI avtomatik to‘xtaydi.
            </p>
            <button type="submit" className="btn-primary btn-md w-fit">Saqlash</button>
          </form>
        </section>

        <section className="card mt-6 p-5">
          <h2 className="font-semibold text-ink-950">Tarif limitlari</h2>
          <form action={savePlanLimitsAction} className="mt-4 space-y-3">
            <div className="hidden grid-cols-4 gap-3 text-caption font-semibold text-ink-500 sm:grid">
              <span>Tarif</span>
              <span>AI savol / kun</span>
              <span>Umumiy savol (bo‘sh = cheksiz)</span>
              <span>Ovoz, daqiqa (obuna muddatiga)</span>
            </div>
            {AI_PLANS.map((plan) => (
              <div key={plan} className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <span className="col-span-2 self-center font-semibold text-ink-900 sm:col-span-1">{PLAN_NAME[plan]}</span>
                <input name={`${plan}_text_daily`} aria-label={`${PLAN_NAME[plan]}: AI savol / kun`} type="number" min={0} max={1000} defaultValue={limits[plan].text_daily} className="input h-11" />
                <input name={`${plan}_text_total`} aria-label={`${PLAN_NAME[plan]}: umumiy savol`} type="number" min={0} defaultValue={limits[plan].text_total ?? ""} className="input h-11" />
                <input name={`${plan}_voice_minutes`} aria-label={`${PLAN_NAME[plan]}: ovoz daqiqasi`} type="number" min={0} max={6000} defaultValue={limits[plan].voice_seconds / 60} className="input h-11" />
              </div>
            ))}
            <p className="text-caption text-ink-500">VIP uchun individual daqiqalar pastdagi “Qo‘lda ruxsat” orqali beriladi. Bitta suhbat ko‘pi bilan 15:00.</p>
            <button type="submit" className="btn-primary btn-md">Limitlarni saqlash</button>
          </form>
        </section>

        <section className="card mt-6 p-5">
          <h2 className="font-semibold text-ink-950">Qo‘lda ruxsat — VIP va sinovchilar ({grants.length}/25)</h2>
          <form action={addBetaUserAction} className="mt-4 grid gap-3 sm:grid-cols-5">
            <input name="email" type="email" required placeholder="Email" aria-label="Email" className="input h-11 sm:col-span-2" />
            <input name="voice_minutes" type="number" min={0} max={6000} placeholder="Ovoz, daqiqa" aria-label="Ovoz, daqiqa" className="input h-11" />
            <input name="text_daily" type="number" min={0} max={1000} placeholder="Savol / kun" aria-label="Savol / kun" className="input h-11" />
            <button type="submit" className="btn-primary btn-md" disabled={grants.length >= 25}>
              Qo‘shish
            </button>
            <input name="note" maxLength={200} placeholder="Izoh (ixtiyoriy)" aria-label="Izoh" className="input h-11 sm:col-span-5" />
          </form>
          <ul className="mt-4 space-y-2">
            {grants.length === 0 ? <li className="text-body-sm text-ink-600">Hali hech kim yo‘q.</li> : null}
            {grants.map((g) => (
              <li key={g.user_id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-surface-tint px-4 py-2.5 text-body-sm">
                <span className="min-w-0 break-all text-ink-900">
                  {emailOf.get(g.user_id) ?? g.user_id}
                  <span className="text-ink-500">
                    {" "}
                    · ovoz {g.voice_seconds ? minutes(g.voice_seconds) : "tarif bo‘yicha"} · savol {g.text_daily ?? "tarif bo‘yicha"}
                    {g.note ? ` · ${g.note}` : ""}
                  </span>
                </span>
                <form action={removeBetaUserAction}>
                  <input type="hidden" name="user_id" value={g.user_id} />
                  <button type="submit" className="min-h-[44px] px-2 text-caption font-semibold text-red-600 hover:underline">
                    Olib tashlash
                  </button>
                </form>
              </li>
            ))}
          </ul>
        </section>

        <section className="card mt-6 p-5">
          <h2 className="font-semibold text-ink-950">Foydalanuvchilar sarfi (shu oy)</h2>
          <ul className="mt-3 space-y-1.5 text-body-sm">
            {topUsers.length === 0 ? <li className="text-ink-600">Hali sarf yo‘q.</li> : null}
            {topUsers.map(([id, e]) => (
              <li key={id} className="flex flex-wrap justify-between gap-2 rounded-xl bg-surface-tint px-4 py-2">
                <span className="min-w-0 break-all text-ink-700">{emailOf.get(id) ?? id}</span>
                <span className="tabular-nums text-ink-950">
                  matn {usd(e.text)} · ovoz {usd(e.voice)}
                </span>
              </li>
            ))}
          </ul>
        </section>

        <section className="card mt-6 p-5">
          <h2 className="font-semibold text-ink-950">So‘nggi AI chaqiruvlari</h2>
          <ul className="mt-3 space-y-1.5 text-body-sm">
            {(usageRes.data ?? []).length === 0 ? <li className="text-ink-600">Hali chaqiruv yo‘q.</li> : null}
            {(usageRes.data ?? []).map((u, i) => (
              <li key={i} className="flex flex-wrap justify-between gap-2 rounded-xl bg-surface-tint px-4 py-2">
                <span className="text-ink-700">
                  {formatDate(u.created_at)} · {u.provider} · {u.model} · {u.feature}
                  {u.seconds ? ` · ${minutes(u.seconds)}` : ""}
                </span>
                <span className="font-semibold tabular-nums text-ink-950">{usd(Number(u.cost_usd) || 0)}</span>
              </li>
            ))}
          </ul>
          <p className="mt-3 text-caption text-ink-500">Bu bizning hisobimiz (narxlar ro‘yxati bo‘yicha). Aniq hisobni Anthropic va OpenAI kabinetidan tekshiring. Sahifani yangilasangiz, raqamlar yangilanadi.</p>
        </section>
      </>
    );
  }

  return (
    <div className="min-h-screen bg-surface-tint dark:bg-navy-950">
      <header className="border-b border-surface-border bg-surface">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center gap-3 px-4 py-4 sm:px-6">
          <Link href="/admin" className="inline-flex items-center gap-1 text-body-sm font-medium text-ink-600 hover:text-ink-900">
            <ArrowLeft size={16} /> Admin
          </Link>
          <span className="text-ink-300">/</span>
          <h1 className="font-display text-[20px] font-bold text-ink-950">AI boshqaruvi</h1>
          <Link href="/admin/ai" className="ml-auto text-body-sm font-semibold text-brand-700 hover:underline">
            Yangilash
          </Link>
        </div>
      </header>
      <main className="mx-auto max-w-5xl px-4 py-8 sm:px-6">
        <Notice ok={searchParams.ok} error={searchParams.error} />
        <p className="mb-6 max-w-3xl text-body-sm text-ink-600">
          Claude va OpenAI matnli javoblari hamda ovozli suhbat: limitlar obuna tarifidan olinadi, xarajat har bir chaqiruvda yoziladi.
          Ovoz va suhbat matni saqlanmaydi.
        </p>
        {body}
      </main>
    </div>
  );
}
