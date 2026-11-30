import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import OpenAI from "openai";
import { CLAUDE_MODEL, TEXT_MODELS, claudeCost, openaiTextCost } from "@/lib/ai/pricing";
import type { VoiceLang } from "@/lib/voice/instructions";

/**
 * After a voice interview the transcript is read once — by Claude Opus 5.5,
 * or OpenAI if Claude fails — and a practice evaluation comes back: a score
 * out of 100, mistakes, strengths, what to improve and next steps. The
 * transcript is used for this call only and is not stored; only the
 * evaluation below is saved with the session.
 */

export interface TranscriptTurn {
  role: "officer" | "applicant";
  text: string;
}

export interface VoiceEvaluation {
  overall: number;
  accuracy: number;
  coherence: number;
  summary: string;
  strengths: string[];
  /** Concrete mistakes in the answers (vague, inconsistent, risky) */
  mistakes?: string[];
  improvements: string[];
  next_steps: string[];
}

const LANGUAGE: Record<VoiceLang, string> = { uz: "Uzbek (Latin script)", ru: "Russian", en: "English" };

const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["overall", "accuracy", "coherence", "summary", "strengths", "mistakes", "improvements", "next_steps"],
  properties: {
    overall: { type: "integer", description: "Overall preparedness for this interview, 0-100" },
    accuracy: { type: "integer", description: "How directly and precisely the questions were answered, 0-100" },
    coherence: { type: "integer", description: "Logical consistency of the answers with each other, 0-100" },
    summary: { type: "string", description: "Two or three sentences" },
    strengths: { type: "array", items: { type: "string" } },
    mistakes: { type: "array", items: { type: "string" }, description: "Concrete mistakes: paraphrase the weak answer and say why it is weak" },
    improvements: { type: "array", items: { type: "string" } },
    next_steps: { type: "array", items: { type: "string" } },
  },
} as const;

const system = (lang: VoiceLang) =>
  [
    "You evaluate a PRACTICE visa interview held on VIZAR AI between an AI consular officer and an applicant from Uzbekistan.",
    "The transcript comes from speech recognition, so ignore small wording and spelling errors.",
    "Judge only what is in the transcript: clarity, directness, consistency, and whether the purpose of the trip, finances, ties to home and return plan were explained convincingly.",
    "Never predict whether a visa will be issued. Never ask for or repeat passport, ID or bank numbers.",
    "If the applicant barely spoke, give low scores and say so honestly.",
    `Write all text in ${LANGUAGE[lang]}. Keep each list to at most 4 short items.`,
  ].join("\n");

const clampScore = (n: unknown) => Math.max(0, Math.min(100, Math.round(Number(n) || 0)));
const cleanList = (v: unknown) =>
  (Array.isArray(v) ? v : [])
    .filter((x): x is string => typeof x === "string")
    .map((x) => x.trim().slice(0, 300))
    .filter(Boolean)
    .slice(0, 4);

function toEvaluation(raw: string): VoiceEvaluation | null {
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  return {
    overall: clampScore(parsed.overall),
    accuracy: clampScore(parsed.accuracy),
    coherence: clampScore(parsed.coherence),
    summary: String(parsed.summary ?? "").trim().slice(0, 800),
    strengths: cleanList(parsed.strengths),
    mistakes: cleanList(parsed.mistakes),
    improvements: cleanList(parsed.improvements),
    next_steps: cleanList(parsed.next_steps),
  };
}

export async function evaluateInterview(opts: {
  transcript: TranscriptTurn[];
  language: VoiceLang;
  countryName: string;
  visaLabel: string;
  level: string;
}): Promise<{ evaluation: VoiceEvaluation | null; provider: "anthropic" | "openai"; model: string; inputTokens: number; outputTokens: number; costUsd: number }> {
  const text = opts.transcript.map((t) => `${t.role === "officer" ? "OFFICER" : "APPLICANT"}: ${t.text}`).join("\n");
  const prompt = `Interview: ${opts.countryName}, ${opts.visaLabel}, level ${opts.level}.\n\nTranscript:\n${text}`;

  if (process.env.ANTHROPIC_API_KEY?.trim()) {
    try {
      const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY, timeout: 50_000, maxRetries: 1 });
      const message = await client.messages.create({
        model: CLAUDE_MODEL,
        max_tokens: 4000,
        output_config: { effort: "low", format: { type: "json_schema", schema: SCHEMA } },
        system: system(opts.language),
        messages: [{ role: "user", content: prompt }],
      });
      const usage = {
        provider: "anthropic" as const,
        model: message.model,
        inputTokens: message.usage.input_tokens,
        outputTokens: message.usage.output_tokens,
        costUsd: claudeCost(message.model, message.usage),
      };
      // Billed either way, so the usage is returned even without an evaluation
      if (message.stop_reason === "refusal") return { ...usage, evaluation: null };
      return { ...usage, evaluation: toEvaluation(message.content.map((b) => (b.type === "text" ? b.text : "")).join("")) };
    } catch (error) {
      console.error("[voice] Claude evaluation failed, trying OpenAI", error instanceof Error ? error.message : error);
    }
  }

  // Fallback: OpenAI with the same JSON schema
  const model = TEXT_MODELS.openai.simple;
  const res = await new OpenAI({ apiKey: process.env.OPENAI_API_KEY, timeout: 50_000, maxRetries: 1 }).responses.create({
    model,
    instructions: system(opts.language),
    input: prompt,
    max_output_tokens: 3000,
    text: { format: { type: "json_schema", name: "interview_evaluation", schema: SCHEMA as unknown as Record<string, unknown>, strict: true } },
  });
  const u = {
    input_tokens: res.usage?.input_tokens ?? 0,
    output_tokens: res.usage?.output_tokens ?? 0,
    cached_tokens: res.usage?.input_tokens_details?.cached_tokens ?? 0,
  };
  return { provider: "openai", model, inputTokens: u.input_tokens, outputTokens: u.output_tokens, costUsd: openaiTextCost(model, u), evaluation: toEvaluation(res.output_text ?? "") };
}
