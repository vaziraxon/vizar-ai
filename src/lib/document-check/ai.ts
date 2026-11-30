import "server-only";
import { resolveAiMode } from "@/lib/ai/mode";
import { cancelText, finishText, reserveText } from "@/lib/ai/beta";
import { plainText } from "@/lib/ai/text";
import type { AiPayload } from "@/lib/document-check/score";

/**
 * Optional AI advice on top of the rule-based result of the 4-option
 * readiness test: Claude Haiku 5.5, OpenAI gpt-5.4-mini if Claude fails
 * (src/lib/ai/text.ts). Counts as one of the user's AI answers (plan limits,
 * budget: src/lib/ai/beta.ts). It only ever receives buildAiPayload()'s
 * fields: destination, visa type, document names, the chosen answers and
 * requirement texts from the visa book — never a file.
 */
export function documentCheckAiEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return resolveAiMode(env) === "live";
}

const LANGUAGE: Record<string, string> = { uz: "o'zbek (lotin)", ru: "rus", en: "ingliz" };

const system = (lang: string) =>
  [
    `Sen VIZAR AI hujjat tayyorgarligi bo'yicha maslahatchisisan. ${LANGUAGE[lang] ?? LANGUAGE.uz} tilida, qisqa va aniq yoz.`,
    "Senga faqat foydalanuvchining o'zi tanlagan javoblari beriladi (A tayyor, B muammoli, C tayyorlanmoqda, D yo'q). Hech qanday hujjatni ko'rmagansan va tekshirmagansan.",
    "Hech qachon 'hujjatingizni tekshirdim' dema. 'Siz bergan javoblarga ko'ra' deb yoz.",
    "Faqat berilgan hujjatlar ro'yxati va kitob talablariga tayan; yangi talab o'ylab topma. 'verified: false' bo'lgan kitob talabini aniq talab sifatida emas, tekshirilishi kerak bo'lgan ma'lumot sifatida tilga ol.",
    "Viza berilishi ehtimolini aytma va kafolat berma. Oxirida rasmiy elchixona yoki viza markazi saytini tekshirishni eslat.",
    "Tuzilma: 1) qisqa xulosa, 2) birinchi navbatda qilinadigan 3 ta ish, 3) kitob talablariga nisbatan mumkin bo'lgan kamchiliklar.",
  ].join("\n");

/** Advice as plain text, or null when AI is off, the user is past a limit, or no provider answered */
export async function adviseWithAi(payload: AiPayload, userId: string, lang: string): Promise<string | null> {
  if (!documentCheckAiEnabled()) return null;
  const ticket = await reserveText(userId, "doc_advice");
  if (!ticket.ok) return null;
  try {
    const result = await plainText({ system: system(lang), user: JSON.stringify(payload) });
    await finishText(ticket, result);
    return result.text || null;
  } catch (error) {
    await cancelText(ticket);
    console.error("[document-check] AI advice failed", error instanceof Error ? error.message : error);
    return null;
  }
}
