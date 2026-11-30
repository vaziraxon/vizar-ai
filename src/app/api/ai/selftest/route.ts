import { z } from "zod";
import { adminDb, budgetAllows, cancelText, getAccess, getAiSettings, reserveText, spendSummary } from "@/lib/ai/beta";
import { resolveAiMode } from "@/lib/ai/mode";
import { startVoiceCall } from "@/lib/voice/providers";
import { answerFromBook } from "@/lib/ai/text";
import { buildContext } from "@/lib/knowledge/answer";
import { searchKnowledge } from "@/lib/knowledge/search";
import { evaluateInterview } from "@/lib/voice/evaluate";
import { getVoiceStatus, sweepTokenMatches } from "@/lib/voice/sessions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * PREVIEW ONLY — a real-API smoke test of the text AI without a signed-in
 * user: one fixed question per call, so each call's cost is small and
 * bounded. Guarded by the sweep token in ai_settings; 404 on production.
 * Every call is logged in ai_usage (user_id null) and counts towards the
 * budget, which it also respects.
 *   simple   — Uzbek, cheap model (Claude Haiku 5.5)
 *   complex  — Russian refusal question, strong model (Claude Opus 5.5)
 *   fallback — English, Claude skipped → OpenAI gpt-5.4-mini
 *   eval     — a short sample interview evaluated (Opus 5.5, JSON)
 */
const QUESTIONS = {
  simple: "Shengen vizasi uchun qanday hujjatlar kerak?",
  complex: "Мне отказали в визе США по статье 214(b). Что делать перед повторной подачей?",
  fallback: "What documents do I need for a South Korea tourist visa?",
} as const;

const bodySchema = z.object({ case: z.enum(["simple", "complex", "fallback", "eval", "diagnose"]), userId: z.string().uuid().optional() });

export async function POST(request: Request) {
  if (process.env.VERCEL_ENV !== "preview") return new Response("Not found", { status: 404 });
  const db = adminDb();
  if (!db || !(await sweepTokenMatches(db, request.headers.get("x-test-token")))) {
    return Response.json({ error: "forbidden" }, { status: 403 });
  }
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "bad request" }, { status: 400 });
  if (parsed.data.case !== "diagnose" && !(await budgetAllows(db, await getAiSettings(db)))) return Response.json({ error: "budget" }, { status: 429 });

  const started = Date.now();
  const which = parsed.data.case;

  // Replays the server-side decisions for one user (no AI answer is generated;
  // the voice probe sends a dummy offer, which OpenAI rejects without a session)
  if (which === "diagnose" && parsed.data.userId) {
    const userId = parsed.data.userId;
    const out: Record<string, unknown> = { mode: resolveAiMode() };
    out.settings = await getAiSettings(db);
    out.spend = await spendSummary(db);
    out.access = await getAccess(db, userId);
    const ticket = await reserveText(userId, "kb_answer");
    out.textReserve = ticket.ok ? "ok" : ticket.reason;
    if (ticket.ok) await cancelText(ticket);
    out.voiceStatus = await getVoiceStatus(userId);
    try {
      const sdp = ["v=0", "o=- 0 0 IN IP4 127.0.0.1", "s=-", "t=0 0", ""].join("\r\n");
      await startVoiceCall({ model: (out.settings as { voice_model: "gpt-realtime-2.1-mini" }).voice_model, sdp, instructions: "probe", language: "en" });
      out.voiceProbe = "accepted";
    } catch (e) {
      out.voiceProbe = e instanceof Error ? e.message.slice(0, 300) : String(e);
    }
    return Response.json(out);
  }

  if (which === "eval") {
    const r = await evaluateInterview({
      language: "en",
      reportLanguage: "uz",
      countryName: "United States",
      visaLabel: "B1/B2",
      level: "medium",
      transcript: [
        { role: "officer", text: "Good morning. What is the purpose of your trip to the United States?" },
        { role: "applicant", text: "Tourism. I want to visit New York for two weeks." },
        { role: "officer", text: "Who will pay for your trip?" },
        { role: "applicant", text: "Me." },
        { role: "officer", text: "Could you tell me more about how you will pay?" },
        { role: "applicant", text: "I work in a bank in Tashkent, credit specialist, four years. I have savings." },
        { role: "officer", text: "Where will you stay?" },
        { role: "applicant", text: "In Hilton hotel in Man hat and near Times Square, booking is done." },
        { role: "officer", text: "Do you have relatives in the United States?" },
        { role: "applicant", text: "No. Actually my brother lives in Chicago, I will stay with him for three months." },
        { role: "officer", text: "Will you come back to Uzbekistan?" },
        { role: "applicant", text: "Yes, my family is here." },
      ],
    });
    await db.from("ai_usage").insert({ user_id: null, provider: r.provider, feature: "voice_eval", model: r.model, input_tokens: r.inputTokens, output_tokens: r.outputTokens, cost_usd: Number(r.costUsd.toFixed(6)) });
    return Response.json({ case: which, provider: r.provider, model: r.model, inputTokens: r.inputTokens, outputTokens: r.outputTokens, costUsd: r.costUsd, ms: Date.now() - started, evaluation: r.evaluation });
  }

  const question = QUESTIONS[which as keyof typeof QUESTIONS];
  const result = await searchKnowledge(question, 8);
  const { references, blocks } = buildContext(result);
  try {
    const a = await answerFromBook({ question, blocks, references, onDelta: () => undefined, skipClaude: which === "fallback" });
    await db.from("ai_usage").insert({ user_id: null, provider: a.provider, feature: "kb_answer", model: a.model.slice(0, 60), input_tokens: a.inputTokens, output_tokens: a.outputTokens, cost_usd: Number(a.costUsd.toFixed(6)) });
    return Response.json({
      case: which,
      question,
      complexity: a.complexity,
      provider: a.provider,
      model: a.model,
      inputTokens: a.inputTokens,
      outputTokens: a.outputTokens,
      costUsd: a.costUsd,
      ms: Date.now() - started,
      passages: blocks.length,
      cited: a.references.filter((r) => r.cited).length,
      answerStart: a.markdown.slice(0, 700),
    });
  } catch (error) {
    return Response.json({ case: which, error: error instanceof Error ? error.message : "failed", ms: Date.now() - started }, { status: 502 });
  }
}
