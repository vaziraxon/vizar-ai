import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_PLAN_LIMITS,
  VOICE_SESSION_MAX_SECONDS,
  budgetState,
  chargedSeconds,
  closingTime,
  isStale,
  remainingVoiceSeconds,
  resolveAccess,
  sessionLength,
  tashkentDayStart,
  tashkentMonthStart,
} from "../../src/lib/ai/limits.ts";
import { classifyQuestion } from "../../src/lib/ai/complexity.ts";
import { claudeCost, openaiTextCost, realtimeMiniTokenCost, voicePlanPerMinute, voiceSessionCost } from "../../src/lib/ai/pricing.ts";

const iso = (s) => new Date(s).toISOString();

test("days and months start at 00:00 Tashkent (19:00 UTC the day before)", () => {
  assert.equal(iso(tashkentDayStart(new Date("2026-11-11T10:00:00Z"))), "2026-11-10T19:00:00.000Z");
  assert.equal(iso(tashkentDayStart(new Date("2026-11-11T20:30:00Z"))), "2026-11-11T19:00:00.000Z");
  assert.equal(iso(tashkentMonthStart(new Date("2026-11-11T10:00:00Z"))), "2026-10-31T19:00:00.000Z");
});

test("plan limits: Free 3 trial answers, paid 10 a day; voice 15 / 30 / 60 min, VIP individual", () => {
  assert.deepEqual(DEFAULT_PLAN_LIMITS.free, { text_daily: 3, text_total: 3, voice_seconds: 0 });
  assert.equal(DEFAULT_PLAN_LIMITS.standard.voice_seconds, 900);
  assert.equal(DEFAULT_PLAN_LIMITS.premium.voice_seconds, 1800);
  assert.equal(DEFAULT_PLAN_LIMITS.pro.voice_seconds, 3600);
  assert.equal(DEFAULT_PLAN_LIMITS.vip.voice_seconds, 0);
  for (const p of ["standard", "premium", "pro", "vip"]) assert.equal(DEFAULT_PLAN_LIMITS[p].text_daily, 10);
});

const sub = (plan) => ({ plan, starts_at: "2026-11-01T00:00:00Z", expires_at: "2026-12-01T00:00:00Z" });

test("access comes from the active subscription; a manual grant overrides voice and daily answers", () => {
  assert.equal(resolveAccess(null, null).plan, "free");
  assert.equal(resolveAccess(null, null).voiceSeconds, 0);
  const premium = resolveAccess(sub("premium"), null);
  assert.deepEqual([premium.plan, premium.voiceSeconds, premium.textDaily, premium.textTotal, premium.periodStart], ["premium", 1800, 10, null, "2026-11-01T00:00:00Z"]);
  // VIP: minutes set per user by the admin
  const vip = resolveAccess(sub("vip"), { voice_seconds: 7200, text_daily: 30, added_at: "2026-11-05T00:00:00Z" });
  assert.deepEqual([vip.voiceSeconds, vip.textDaily, vip.periodStart], [7200, 30, "2026-11-01T00:00:00Z"]);
  // A tester without a subscription: counted from the grant
  const tester = resolveAccess(null, { voice_seconds: 900, text_daily: null, added_at: "2026-11-05T00:00:00Z" });
  assert.deepEqual([tester.plan, tester.voiceSeconds, tester.textDaily, tester.textTotal, tester.periodStart], ["free", 900, 3, null, "2026-11-05T00:00:00Z"]);
});

const session = (start, minutes) => ({
  started_at: start,
  deadline_at: new Date(Date.parse(start) + 15 * 60_000).toISOString(),
  last_seen_at: start,
  ended_at: new Date(Date.parse(start) + minutes * 60_000).toISOString(),
  seconds_used: Math.round(minutes * 60),
});

test("voice minutes count over the whole subscription period, never negative; one session at most 15:00", () => {
  const now = new Date("2026-11-20T10:00:00Z");
  const premium = resolveAccess(sub("premium"), null);
  assert.equal(remainingVoiceSeconds([], premium, now), 1800);
  assert.equal(remainingVoiceSeconds([session("2026-11-03T08:00:00Z", 6), session("2026-11-15T08:00:00Z", 10)], premium, now), 1800 - 960);
  // Sessions before the period don't count
  assert.equal(remainingVoiceSeconds([session("2026-10-25T08:00:00Z", 15)], premium, now), 1800);
  const standard = resolveAccess(sub("standard"), null);
  assert.equal(remainingVoiceSeconds([session("2026-11-03T08:00:00Z", 15), session("2026-11-04T08:00:00Z", 3)], standard, now), 0);
  assert.equal(remainingVoiceSeconds([], resolveAccess(null, null), now), 0);
  assert.equal(sessionLength(3600), VOICE_SESSION_MAX_SECONDS);
  assert.equal(sessionLength(400), 400);
});

test("an open session counts wall-clock time, capped at its deadline; silent browsers are closed fairly", () => {
  const open = { started_at: "2026-11-11T10:00:00Z", deadline_at: "2026-11-11T10:15:00Z", last_seen_at: "2026-11-11T10:03:00Z", ended_at: null, seconds_used: null };
  assert.equal(chargedSeconds(open, new Date("2026-11-11T10:02:00Z")), 120);
  assert.equal(chargedSeconds(open, new Date("2026-11-11T11:00:00Z")), 900);
  assert.equal(isStale(open, new Date("2026-11-11T10:03:20Z")), false);
  assert.equal(isStale(open, new Date("2026-11-11T10:03:30Z")), true);
  assert.equal(iso(closingTime(open, new Date("2026-11-11T10:09:00Z"))), "2026-11-11T10:03:25.000Z");
});

test("budget: ok, alert past the threshold, stop at 100 % (or with no budget)", () => {
  assert.equal(budgetState(10, 100, 80), "ok");
  assert.equal(budgetState(80, 100, 80), "alert");
  assert.equal(budgetState(100, 100, 80), "stop");
  assert.equal(budgetState(0, 0, 80), "stop");
});

test("routing: refusals, appeals and long questions go to the strong model; simple ones to the cheap one", () => {
  for (const q of [
    "Menga AQSH vizasi rad etildi, 214(b) nima?",
    "Мне отказали в шенгенской визе, что делать?",
    "My UK visa was refused twice, how should I appeal?",
    "Kanada vizasidan rad javobi oldim",
    "a?b?c? d?",
  ]) {
    assert.equal(classifyQuestion(q), "complex", q);
  }
  for (const q of [
    "Shengen vizasi uchun bank ko'chirmasi kerakmi?",
    "Сколько стоит виза в Японию?",
    "What documents do I need for a Korean tourist visa?",
    "Parad kuni elchixona ishlaydimi?",
  ]) {
    assert.equal(classifyQuestion(q), "simple", q);
  }
  assert.equal(classifyQuestion("x".repeat(600)), "complex");
});

test("costs: Claude Haiku / Opus, OpenAI fallback, voice", () => {
  const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} ≈ ${b}`);
  // 8k in + 700 out
  near(claudeCost("claude-haiku-5-5", { input_tokens: 8000, output_tokens: 700 }), 0.0008 + 0.00035);
  near(claudeCost("claude-opus-5-5", { input_tokens: 8000, output_tokens: 700 }), 0.032 + 0.014);
  near(openaiTextCost("gpt-5.4-mini", { input_tokens: 8000, output_tokens: 700 }), 0.006 + 0.00315);
  // 4k fresh + 4k cached + 700 out at $5 / $0.50 / $30
  near(openaiTextCost("gpt-5.5", { input_tokens: 8000, output_tokens: 700, cached_tokens: 4000 }), 0.02 + 0.002 + 0.021);
  assert.equal(voiceSessionCost("gpt-live-1", 15 * 60).toFixed(2), "0.75");
  assert.equal(voicePlanPerMinute("gpt-live-1"), 0.05);
  const usage = { audio_in: 6000, audio_cached: 40000, audio_out: 9000, text_in: 3000, text_cached: 0, text_out: 500 };
  assert.equal(voiceSessionCost("gpt-realtime-2.1-mini", 15 * 60, usage), realtimeMiniTokenCost(usage));
  assert.equal(voiceSessionCost("gpt-realtime-2.1-mini", 60, { ...usage, audio_out: 1e9 }).toFixed(2), "0.20");
});

test("the question's language is detected for the OpenAI fallback", async () => {
  const { detectLanguage } = await import("../../src/lib/ai/complexity.ts");
  assert.equal(detectLanguage("What documents do I need for a South Korea tourist visa?"), "en");
  assert.equal(detectLanguage("Мне отказали в визе"), "ru");
  assert.equal(detectLanguage("Shengen vizasi uchun qanday hujjatlar kerak?"), "uz");
  assert.equal(detectLanguage("Koreya vizasini qanday olsa bo‘ladi"), "uz");
});
