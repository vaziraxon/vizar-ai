import "server-only";
import { createClient } from "@/lib/supabase/server";

/** The signed-in user's id for the voice API routes, or null */
export async function voiceUserId(): Promise<string | null> {
  const supabase = createClient();
  if (!supabase) return null;
  const {
    data: { user },
  } = await supabase.auth.getUser();
  return user?.id ?? null;
}

/** Uzbek source text for each refusal (translated in the UI) */
export const VOICE_DENIED_MESSAGE: Record<string, string> = {
  not_configured: "Ovozli suhbat hozircha ulanmagan.",
  no_voice_plan: "Ovozli suhbat Standard, Premium va Pro tariflarida mavjud.",
  disabled: "Ovozli suhbat vaqtincha to'xtatilgan.",
  budget: "AI xizmatining limiti vaqtincha tugadi. Keyinroq qayta urinib ko'ring.",
  time_used: "Tarifingizdagi ovozli suhbat vaqti tugadi. Yangi obuna bilan yana vaqt qo‘shiladi.",
  active_elsewhere: "Sizda boshqa oynada ochiq suhbat bor. Avval uni tugating yoki 30 soniya kuting.",
  bad_request: "So'rov noto'g'ri.",
  provider_error: "Ovozli xizmatga ulanib bo'lmadi. Birozdan keyin qayta urinib ko'ring.",
  not_found: "Suhbat topilmadi.",
};

export const VOICE_DENIED_STATUS: Record<string, number> = {
  not_configured: 503,
  no_voice_plan: 403,
  disabled: 503,
  budget: 429,
  time_used: 429,
  active_elsewhere: 409,
  bad_request: 400,
  provider_error: 502,
  not_found: 404,
};
