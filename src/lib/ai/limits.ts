/**
 * AI limits, counted on the server in Asia/Tashkent time (UTC+5, no DST):
 *   text answers  — per day by plan (paid 10), Free gets 3 trial answers in total
 *   voice minutes — per plan for the whole subscription period
 *                   (Standard 15, Premium 30, Pro 60, VIP set by the admin);
 *                   one session lasts at most 15:00; wall-clock time counts
 * Plan values live in ai_plan_limits (editable in /admin/ai); the defaults
 * below apply until that table exists. Manual grants (VIP / testers) in
 * ai_beta_users can override voice_seconds and text_daily per user.
 * No runtime "@/" imports: Node runs the tests on this file directly.
 */

export const AI_PLANS = ["free", "standard", "premium", "pro", "vip"] as const;
export type AiPlan = (typeof AI_PLANS)[number];
export const isAiPlan = (v: unknown): v is AiPlan => typeof v === "string" && (AI_PLANS as readonly string[]).includes(v);

export interface PlanLimit {
  text_daily: number;
  text_total: number | null;
  voice_seconds: number;
}

export const DEFAULT_PLAN_LIMITS: Record<AiPlan, PlanLimit> = {
  free: { text_daily: 3, text_total: 3, voice_seconds: 0 },
  standard: { text_daily: 10, text_total: null, voice_seconds: 15 * 60 },
  premium: { text_daily: 10, text_total: null, voice_seconds: 30 * 60 },
  pro: { text_daily: 10, text_total: null, voice_seconds: 60 * 60 },
  vip: { text_daily: 10, text_total: null, voice_seconds: 0 },
};

/** One voice session lasts at most this long */
export const VOICE_SESSION_MAX_SECONDS = 15 * 60;
/** A session needs at least this much left to start */
export const VOICE_MIN_START_SECONDS = 30;
/** The browser checks in every 10 s; after this long without one the session is treated as gone */
export const VOICE_HEARTBEAT_GRACE_MS = 25_000;

const OFFSET_MS = 5 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** 00:00 Tashkent time of the day `now` falls on */
export function tashkentDayStart(now: Date): Date {
  const local = now.getTime() + OFFSET_MS;
  return new Date(Math.floor(local / DAY_MS) * DAY_MS - OFFSET_MS);
}

/** The 1st of the month 00:00 Tashkent time: the monthly budget period */
export function tashkentMonthStart(now: Date): Date {
  const local = new Date(now.getTime() + OFFSET_MS);
  return new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), 1) - OFFSET_MS);
}

export interface ActiveSubscription {
  plan: string;
  starts_at: string;
  expires_at: string;
}
export interface ManualGrant {
  voice_seconds: number | null;
  text_daily: number | null;
  added_at: string;
}

export interface AiAccess {
  plan: AiPlan;
  textDaily: number;
  /** Lifetime cap (Free trial), null = none */
  textTotal: number | null;
  /** Voice time for the current period */
  voiceSeconds: number;
  /** Voice minutes are counted from here (subscription start, or the grant) */
  periodStart: string | null;
  periodEnd: string | null;
}

/** What the user may use now: plan from the active subscription, then a manual grant on top */
export function resolveAccess(
  sub: ActiveSubscription | null,
  grant: ManualGrant | null,
  limits: Record<AiPlan, PlanLimit> = DEFAULT_PLAN_LIMITS
): AiAccess {
  const plan: AiPlan = sub && isAiPlan(sub.plan) ? sub.plan : "free";
  const base = limits[plan] ?? DEFAULT_PLAN_LIMITS[plan];
  const grantVoice = grant?.voice_seconds ?? null;
  return {
    plan,
    textDaily: grant?.text_daily ?? base.text_daily,
    textTotal: grant ? null : base.text_total,
    voiceSeconds: grantVoice ?? base.voice_seconds,
    periodStart: sub?.starts_at ?? (grant ? grant.added_at : null),
    periodEnd: sub?.expires_at ?? null,
  };
}

export interface SessionTimes {
  started_at: string;
  deadline_at: string;
  last_seen_at: string;
  ended_at: string | null;
  seconds_used: number | null;
}

const secondsBetween = (a: number, b: number) => Math.max(0, Math.round((b - a) / 1000));

/** Seconds a session takes: final when ended, running (capped at its deadline) while open */
export function chargedSeconds(s: SessionTimes, now: Date): number {
  if (s.ended_at) return s.seconds_used ?? secondsBetween(Date.parse(s.started_at), Date.parse(s.ended_at));
  const end = Math.min(now.getTime(), Date.parse(s.deadline_at));
  return secondsBetween(Date.parse(s.started_at), end);
}

/** Voice seconds left in the period (sessions that started since periodStart count) */
export function remainingVoiceSeconds(sessions: SessionTimes[], access: Pick<AiAccess, "voiceSeconds" | "periodStart">, now: Date): number {
  if (!access.periodStart || access.voiceSeconds <= 0) return 0;
  const from = Date.parse(access.periodStart);
  const used = sessions.filter((s) => Date.parse(s.started_at) >= from).reduce((sum, s) => sum + chargedSeconds(s, now), 0);
  return Math.max(0, access.voiceSeconds - used);
}

/** The next session's length: what is left, at most 15:00 */
export const sessionLength = (remaining: number) => Math.min(remaining, VOICE_SESSION_MAX_SECONDS);

/** An open session the browser stopped checking in for, or one past its deadline */
export function isStale(s: SessionTimes, now: Date): boolean {
  if (s.ended_at) return false;
  return now.getTime() >= Date.parse(s.deadline_at) || now.getTime() - Date.parse(s.last_seen_at) > VOICE_HEARTBEAT_GRACE_MS;
}

/**
 * When an open session is closed by the server: now, but never past its
 * deadline, and for a browser that went silent no later than its last
 * check-in plus the grace period.
 */
export function closingTime(s: SessionTimes, now: Date): Date {
  const lastSeenLimit = Date.parse(s.last_seen_at) + VOICE_HEARTBEAT_GRACE_MS;
  const end = Math.min(now.getTime(), Date.parse(s.deadline_at), lastSeenLimit);
  return new Date(Math.max(end, Date.parse(s.started_at)));
}

/** Budget state: "ok", "alert" (past the alert %) or "stop" (budget used up) */
export function budgetState(spent: number, budget: number, alertPercent: number): "ok" | "alert" | "stop" {
  if (budget <= 0 || spent >= budget) return "stop";
  return spent >= (budget * alertPercent) / 100 ? "alert" : "ok";
}
