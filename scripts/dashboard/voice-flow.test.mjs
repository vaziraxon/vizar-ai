// Mock end-to-end tests of the AI server logic (src/lib/voice/sessions.ts,
// src/lib/ai/beta.ts): in-memory database, fake OpenAI and Claude — no
// network, no real users, no cost. Run with the other dashboard tests.
import { register } from "node:module";
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

register("./fakes/loader.mjs", import.meta.url);

process.env.ANTHROPIC_API_KEY = "test-not-a-real-key";

const { db } = await import("./fakes/admin.mjs");
const { calls } = await import("./fakes/providers.mjs");
const { evals } = await import("./fakes/evaluate.mjs");
const sessions = await import("../../src/lib/voice/sessions.ts");
const beta = await import("../../src/lib/ai/beta.ts");

const USER = "aaaaaaaa-0000-0000-0000-000000000001";
const FREE = "bbbbbbbb-0000-0000-0000-000000000002";
const EDITOR = "cccccccc-0000-0000-0000-000000000003";
const START = { sdp: "v=0\r\no=offer", country: "us", visaKind: "tourist", language: "en", level: "medium" };
const daysAgo = (d) => new Date(Date.now() - d * 86_400_000).toISOString();
const minutesAgo = (m) => new Date(Date.now() - m * 60_000).toISOString();
const openRow = (user) => db.tables.voice_sessions.find((r) => r.user_id === user && !r.ended_at);

function subscribe(user, plan) {
  db.tables.subscriptions.push({ user_id: user, plan, status: "active", starts_at: daysAgo(2), expires_at: daysAgo(-28) });
}

/** Moves an open session back in time, as if it started `minutes` ago */
function age(row, minutes, { lastSeen = minutes } = {}) {
  const shift = minutes * 60_000;
  row.started_at = new Date(Date.parse(row.started_at) - shift).toISOString();
  row.deadline_at = new Date(Date.parse(row.deadline_at) - shift).toISOString();
  row.last_seen_at = minutesAgo(lastSeen);
}

beforeEach(() => {
  db.reset();
  calls.started.length = 0;
  calls.hungUp.length = 0;
  calls.failNextStart = false;
  evals.count = 0;
  subscribe(USER, "premium"); // 30 voice minutes for the period
  db.tables.interview_questions.push(
    ...Array.from({ length: 20 }, (_, i) => ({ country_code: "us", level: "medium", sort_order: i, question_en: `What is your plan ${i}?` }))
  );
});

test("a Free user has no voice minutes: refused before any OpenAI call", async () => {
  assert.deepEqual(await sessions.startVoiceSession(FREE, START), { ok: false, reason: "no_voice_plan" });
  const status = await sessions.getVoiceStatus(FREE);
  assert.equal(status.plan, "free");
  assert.equal(status.allowanceSeconds, 0);
  assert.equal(calls.started.length, 0);
});

test("Premium: 30:00 for the period, one session at most 15:00; playbook questions and safety rules go in", async () => {
  const status = await sessions.getVoiceStatus(USER);
  assert.deepEqual([status.plan, status.allowanceSeconds, status.remainingSeconds, status.sessionMaxSeconds], ["premium", 1800, 1800, 900]);
  const res = await sessions.startVoiceSession(USER, START);
  assert.equal(res.ok, true);
  assert.equal(res.remainingSeconds, 900);
  assert.match(calls.started[0].instructions, /What is your plan \d+\?/);
  assert.match(calls.started[0].instructions, /Never ask for a passport number/);
});

test("a second tab, a refresh or a reconnect can't open a second session", async () => {
  assert.equal((await sessions.startVoiceSession(USER, START)).ok, true);
  assert.deepEqual(await sessions.startVoiceSession(USER, START), { ok: false, reason: "active_elsewhere" });
  assert.equal(calls.started.length, 1);
});

test("6 minutes used leave 24 of Premium's 30; the call is hung up and its cost logged", async () => {
  const res = await sessions.startVoiceSession(USER, START);
  age(openRow(USER), 6, { lastSeen: 0 });
  const end = await sessions.endVoiceSession(USER, res.sessionId, { transcript: [], usage: null });
  assert.ok(Math.abs(end.secondsUsed - 360) <= 2);
  assert.equal(calls.hungUp.length, 1);
  const status = await sessions.getVoiceStatus(USER);
  assert.ok(Math.abs(status.remainingSeconds - 1440) <= 2, `remaining ${status.remainingSeconds}`);
  assert.equal(db.tables.ai_usage.filter((u) => u.feature === "voice_session" && u.provider === "openai").length, 1);
});

test("at 15:00 the check-in ends the session and hangs up; Standard's 15 minutes are then used up", async () => {
  db.tables.subscriptions.length = 0;
  subscribe(USER, "standard");
  const res = await sessions.startVoiceSession(USER, START);
  assert.equal(res.remainingSeconds, 900);
  age(openRow(USER), 16, { lastSeen: 0 });
  const beat = await sessions.heartbeatVoiceSession(USER, res.sessionId);
  assert.deepEqual([beat.ended, beat.reason], [true, "time_up"]);
  assert.equal(db.tables.voice_sessions[0].seconds_used, 900);
  assert.equal(calls.hungUp.length, 1);
  assert.deepEqual(await sessions.startVoiceSession(USER, START), { ok: false, reason: "time_used" });
});

test("a closed tab is closed by the server and charged only up to its last check-in + 25 s", async () => {
  await sessions.startVoiceSession(USER, START);
  age(openRow(USER), 5, { lastSeen: 3 });
  const status = await sessions.getVoiceStatus(USER);
  assert.equal(status.active, null);
  assert.equal(db.tables.voice_sessions[0].end_reason, "connection_lost");
  assert.ok(Math.abs(db.tables.voice_sessions[0].seconds_used - 145) <= 2);
});

test("VIP / tester: the admin's per-user minutes apply", async () => {
  db.tables.ai_beta_users.push({ user_id: FREE, note: null, added_at: daysAgo(1), voice_seconds: 600, text_daily: null });
  const status = await sessions.getVoiceStatus(FREE);
  assert.deepEqual([status.allowanceSeconds, status.remainingSeconds], [600, 600]);
  const res = await sessions.startVoiceSession(FREE, START);
  assert.equal(res.remainingSeconds, 600);
});

test("plan limits edited in the admin table take effect", async () => {
  db.tables.ai_plan_limits.push({ plan: "premium", text_daily: 10, text_total: null, voice_seconds: 120 });
  assert.equal((await sessions.getVoiceStatus(USER)).allowanceSeconds, 120);
});

test("the daily budget blocks a new session before any OpenAI call, and editors are alerted once", async () => {
  db.users.push({ id: EDITOR, email: "editor@example.com" });
  db.tables.site_editors.push({ email: "editor@example.com" });
  db.tables.ai_settings[0].daily_budget_usd = 0.5; // a 15-minute session is planned at 0.08 $/min = 1.20 $
  assert.deepEqual(await sessions.startVoiceSession(USER, START), { ok: false, reason: "budget" });
  assert.equal(calls.started.length, 0);
  assert.equal(db.tables.notifications.filter((n) => n.user_id === EDITOR).length, 1);
  await sessions.startVoiceSession(USER, START);
  assert.equal(db.tables.notifications.length, 1, "only one alert per day");
});

test("a provider failure closes the session at 0 seconds, so no time is lost", async () => {
  calls.failNextStart = true;
  assert.deepEqual(await sessions.startVoiceSession(USER, START), { ok: false, reason: "provider_error" });
  assert.equal((await sessions.getVoiceStatus(USER)).remainingSeconds, 1800);
});

test("the evaluation runs once, is stored with its provider cost; the transcript is not stored", async () => {
  const res = await sessions.startVoiceSession(USER, START);
  const transcript = [
    { role: "officer", text: "Why are you travelling?" },
    { role: "applicant", text: "For tourism, two weeks in New York." },
    { role: "officer", text: "Who pays?" },
    { role: "applicant", text: "I do, from my salary and savings." },
  ];
  const first = await sessions.endVoiceSession(USER, res.sessionId, { transcript, usage: null });
  assert.equal(first.evaluation.overall, 72);
  await sessions.endVoiceSession(USER, res.sessionId, { transcript, usage: null });
  assert.equal(evals.count, 1);
  assert.equal(db.tables.ai_usage.filter((u) => u.feature === "voice_eval").length, 1);
  assert.equal(JSON.stringify(db.tables.voice_sessions).includes("New York"), false);
});

test("text: Free gets 3 AI answers in total, then free_limit", async () => {
  for (let i = 0; i < 3; i++) {
    const t = await beta.reserveText(FREE, "kb_answer");
    assert.equal(t.ok, true, `answer ${i + 1}`);
    await beta.finishText(t, { provider: "anthropic", model: "claude-haiku-5-5", inputTokens: 8000, outputTokens: 700, costUsd: 0.0012 });
  }
  assert.deepEqual(await beta.reserveText(FREE, "kb_answer"), { ok: false, reason: "free_limit" });
  assert.equal(db.tables.ai_usage.length, 3);
});

test("text: paid plans get 10 a day; the 11th is refused and not counted", async () => {
  for (let i = 0; i < 10; i++) {
    const t = await beta.reserveText(USER, i % 2 ? "doc_advice" : "kb_answer");
    assert.equal(t.ok, true, `answer ${i + 1}`);
    await beta.finishText(t, { provider: i === 3 ? "openai" : "anthropic", model: "x", inputTokens: 1, outputTokens: 1, costUsd: 0.001 });
  }
  assert.deepEqual(await beta.reserveText(USER, "kb_answer"), { ok: false, reason: "daily_limit" });
  assert.equal(db.tables.ai_usage.length, 10);
  // Spend is split by provider
  const { day } = await beta.spendSummary(beta.adminDb());
  assert.ok(Math.abs(day.openai - 0.001) < 1e-9);
  assert.ok(Math.abs(day.anthropic - 0.009) < 1e-9);
});

test("text: AI switched off or budget used up — no request is made; a failed call gives the request back", async () => {
  db.tables.ai_settings[0].claude_enabled = false;
  assert.deepEqual(await beta.reserveText(USER, "kb_answer"), { ok: false, reason: "disabled" });
  db.tables.ai_settings[0].claude_enabled = true;
  db.tables.ai_usage.push({ id: 999, user_id: FREE, provider: "openai", feature: "voice_session", model: "x", cost_usd: 6, created_at: new Date().toISOString() });
  assert.deepEqual(await beta.reserveText(USER, "kb_answer"), { ok: false, reason: "budget" });
  db.tables.ai_usage.length = 0;
  const t = await beta.reserveText(USER, "kb_answer");
  await beta.cancelText(t);
  assert.equal(db.tables.ai_usage.length, 0);
});

test("the sweep endpoint's token check accepts only the stored token", async () => {
  assert.equal(await sessions.sweepTokenMatches(beta.adminDb(), "11111111-2222-3333-4444-555555555555"), true);
  assert.equal(await sessions.sweepTokenMatches(beta.adminDb(), "00000000-0000-0000-0000-000000000000"), false);
});
