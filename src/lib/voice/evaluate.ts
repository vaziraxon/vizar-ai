import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import OpenAI from "openai";
import { CLAUDE_MODEL, TEXT_MODELS, claudeCost, openaiTextCost } from "@/lib/ai/pricing";
import type { VoiceLang } from "@/lib/voice/instructions";

/**
 * After a voice interview the transcript is read once — by Claude Opus 5.5,
 * or OpenAI if Claude fails — and a practice report comes back in the SITE
 * language (the interview itself may be in another one): scores, each real
 * mistake with its question, the answer, why it is weak and a better sample
 * answer (in the interview language, built only from the applicant's own
 * facts), likely speech-recognition errors kept apart from real mistakes,
 * and a personal preparation plan. The question and answer text of each
 * mistake is copied from the transcript here, not written by the model.
 * The transcript is used for this call only and is not stored.
 */

export interface TranscriptTurn {
  role: "officer" | "applicant";
  text: string;
}

export type MistakeKind = "content" | "clarity" | "consistency" | "risk";
export interface VoiceMistake {
  question: string;
  answer: string;
  kind: MistakeKind;
  reason: string;
  better_answer: string;
}
export interface RecognitionNote {
  answer: string;
  note: string;
}
export interface PlanStep {
  focus: string;
  action: string;
}

export interface VoiceEvaluation {
  overall: number;
  accuracy: number;
  coherence: number;
  summary: string;
  strengths: string[];
  /** Objects since 2026-12; older sessions stored plain strings */
  mistakes?: (VoiceMistake | string)[];
  recognition_notes?: RecognitionNote[];
  plan?: PlanStep[];
  /** Answers given (applicant turns) */
  answered?: number;
  report_language?: VoiceLang;
  /** Older sessions only */
  improvements?: string[];
  next_steps?: string[];
}

const LANGUAGE: Record<VoiceLang, string> = { uz: "Uzbek (Latin script)", ru: "Russian", en: "English" };
const KINDS: MistakeKind[] = ["content", "clarity", "consistency", "risk"];

const schema = (report: string, interview: string) => ({
  type: "object",
  additionalProperties: false,
  required: ["overall", "accuracy", "coherence", "summary", "strengths", "mistakes", "recognition_notes", "plan"],
  properties: {
    overall: { type: "integer", description: "Overall preparedness for this interview, 0-100" },
    accuracy: { type: "integer", description: "How directly and precisely the questions were answered, 0-100" },
    coherence: { type: "integer", description: "Logical consistency of the answers with each other, 0-100" },
    summary: { type: "string", description: `Two or three sentences in ${report}` },
    strengths: { type: "array", items: { type: "string" }, description: `Up to 4 short items in ${report}` },
    mistakes: {
      type: "array",
      description: "Up to 5 REAL mistakes of the applicant (not speech-recognition errors), most important first; at most ONE entry per answer — put all problems of that answer in its reason",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["answer_no", "kind", "reason", "better_answer"],
        properties: {
          answer_no: { type: "integer", description: "The A-number of the answer in the transcript" },
          kind: {
            type: "string",
            enum: KINDS,
            description: "content = missing/wrong facts or off-topic; clarity = too short or vague; consistency = contradicts another answer; risk = a statement that raises the officer's concern",
          },
          reason: { type: "string", description: `One or two sentences in ${report}: what is wrong and why it hurts` },
          better_answer: {
            type: "string",
            description: `A better sample answer in ${interview}, using ONLY facts the applicant actually said; every missing fact as a [ ... ] placeholder`,
          },
        },
      },
    },
    recognition_notes: {
      type: "array",
      description: "Up to 3 places that look like speech-recognition errors rather than the applicant's mistakes, only when they affected understanding",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["answer_no", "note"],
        properties: {
          answer_no: { type: "integer" },
          note: { type: "string", description: `In ${report}: what was probably misheard` },
        },
      },
    },
    plan: {
      type: "array",
      description: `Personal preparation plan in ${report}: 3 to 5 steps in order, each tied to this applicant's weak points`,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["focus", "action"],
        properties: {
          focus: { type: "string", description: "Short title of the step" },
          action: { type: "string", description: "What exactly to prepare or practise" },
        },
      },
    },
  },
});

const system = (report: VoiceLang, interview: VoiceLang) =>
  [
    "You evaluate a PRACTICE visa interview held on VIZAR AI between an AI consular officer and an applicant from Uzbekistan.",
    "APPLICANT lines come from automatic speech recognition of spoken answers. They may contain recognition errors: misheard or wrong-language words, garbled names, numbers or places, broken fragments. Do NOT count those as the applicant's mistakes. If such an error affected understanding, put it in recognition_notes instead.",
    "Count as mistakes only real problems: not answering the question, answers that are too short or vague, contradictions between answers, statements that raise concern, missing key facts (purpose, finances, ties to home, return plan).",
    "Sample answers must use ONLY facts the applicant actually said. Never invent names, employers, jobs, salaries, amounts, dates, relatives, bookings or documents; write each missing fact as a [ ... ] placeholder.",
    "Judge only what is in the transcript. Do not claim to know whether the applicant is lying. Never predict whether a visa will be issued. Never repeat passport, ID or bank numbers.",
    "If the applicant barely spoke, give low scores and say so honestly.",
    "The A-numbers are only for answer_no: never write them (A1, A5…) in any text field; describe the answer instead.",
    `The interview was in ${LANGUAGE[interview]}. Write every explanation (summary, strengths, reason, note, focus, action) in ${LANGUAGE[report]}; write better_answer in ${LANGUAGE[interview]}.`,
  ].join("\n");

const clampScore = (n: unknown) => Math.max(0, Math.min(100, Math.round(Number(n) || 0)));
const str = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const cleanList = (v: unknown, n = 4) =>
  (Array.isArray(v) ? v : [])
    .map((x) => str(x, 300))
    .filter(Boolean)
    .slice(0, n);
const objects = (v: unknown) =>
  (Array.isArray(v) ? v : []).filter((x): x is Record<string, unknown> => Boolean(x) && typeof x === "object");
const squash = (s: string) => s.replace(/\s+/g, " ").trim();

/**
 * The question itself, without the greeting before it: an officer turn like
 * "Hello, this is a practice interview… First question: why…? Tell me…"
 * becomes "First question: why…? Tell me…"
 */
export function questionPart(text: string): string {
  const q = text.indexOf("?");
  if (text.length <= 140 || q < 0) return text;
  const before = text.slice(0, q);
  const cut = Math.max(before.lastIndexOf(". "), before.lastIndexOf("! "), before.lastIndexOf("… "));
  return cut >= 0 ? text.slice(cut + 2).trim() : text;
}

/** Numbered answers, each with the officer question before it */
export function answerPairs(transcript: TranscriptTurn[]): { question: string; answer: string }[] {
  const pairs: { question: string; answer: string }[] = [];
  let question = "";
  for (const t of transcript) {
    const text = squash(t.text);
    if (!text) continue;
    if (t.role === "officer") question = questionPart(text);
    else pairs.push({ question, answer: text });
  }
  return pairs;
}

/** OFFICER lines as they are; answers numbered A1, A2… so mistakes can point at them */
export function transcriptForPrompt(transcript: TranscriptTurn[]): string {
  let n = 0;
  return transcript
    .map((t) => ({ role: t.role, text: squash(t.text) }))
    .filter((t) => t.text)
    .map((t) => (t.role === "officer" ? `OFFICER: ${t.text}` : `A${++n} APPLICANT: ${t.text}`))
    .join("\n");
}

export function toEvaluation(raw: string, pairs: { question: string; answer: string }[], report: VoiceLang): VoiceEvaluation | null {
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  const pair = (n: unknown) => pairs[Math.round(Number(n)) - 1];
  const mistakes: VoiceMistake[] = [];
  const byAnswer = new Map<number, VoiceMistake>();
  for (const m of objects(parsed.mistakes)) {
    const no = Math.round(Number(m.answer_no));
    const p = pair(no);
    const reason = str(m.reason, 400);
    if (!p || !reason) continue;
    // One card per answer: a second mistake on the same answer joins the first
    const same = byAnswer.get(no);
    if (same) {
      same.reason = `${same.reason} ${reason}`.slice(0, 700);
      continue;
    }
    if (mistakes.length >= 5) continue;
    const entry: VoiceMistake = {
      question: p.question.slice(0, 400),
      answer: p.answer.slice(0, 600),
      kind: KINDS.includes(m.kind as MistakeKind) ? (m.kind as MistakeKind) : "content",
      reason,
      better_answer: str(m.better_answer, 800),
    };
    byAnswer.set(no, entry);
    mistakes.push(entry);
  }
  const recognition_notes = objects(parsed.recognition_notes)
    .map((r) => ({ answer: pair(r.answer_no)?.answer.slice(0, 300) ?? "", note: str(r.note, 300) }))
    .filter((r) => r.answer && r.note)
    .slice(0, 3);
  const plan = objects(parsed.plan)
    .map((s) => ({ focus: str(s.focus, 120), action: str(s.action, 400) }))
    .filter((s) => s.focus && s.action)
    .slice(0, 5);
  return {
    overall: clampScore(parsed.overall),
    accuracy: clampScore(parsed.accuracy),
    coherence: clampScore(parsed.coherence),
    summary: str(parsed.summary, 800),
    strengths: cleanList(parsed.strengths),
    mistakes,
    recognition_notes,
    plan,
    answered: pairs.length,
    report_language: report,
  };
}

export async function evaluateInterview(opts: {
  transcript: TranscriptTurn[];
  /** The language the interview was held in */
  language: VoiceLang;
  /** The site language: the report is written in it */
  reportLanguage: VoiceLang;
  countryName: string;
  visaLabel: string;
  level: string;
}): Promise<{ evaluation: VoiceEvaluation | null; provider: "anthropic" | "openai"; model: string; inputTokens: number; outputTokens: number; costUsd: number }> {
  const pairs = answerPairs(opts.transcript);
  const prompt = `Interview: ${opts.countryName}, ${opts.visaLabel}, level ${opts.level}.\n\nTranscript:\n${transcriptForPrompt(opts.transcript)}`;
  const jsonSchema = schema(LANGUAGE[opts.reportLanguage], LANGUAGE[opts.language]);
  const instructions = system(opts.reportLanguage, opts.language);

  if (process.env.ANTHROPIC_API_KEY?.trim()) {
    try {
      const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY, timeout: 50_000, maxRetries: 1 });
      const message = await client.messages.create({
        model: CLAUDE_MODEL,
        max_tokens: 5000,
        output_config: { effort: "low", format: { type: "json_schema", schema: jsonSchema } },
        system: instructions,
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
      const raw = message.content.map((b) => (b.type === "text" ? b.text : "")).join("");
      return { ...usage, evaluation: toEvaluation(raw, pairs, opts.reportLanguage) };
    } catch (error) {
      console.error("[voice] Claude evaluation failed, trying OpenAI", error instanceof Error ? error.message : error);
    }
  }

  // Fallback: OpenAI with the same JSON schema
  const model = TEXT_MODELS.openai.simple;
  const res = await new OpenAI({ apiKey: process.env.OPENAI_API_KEY, timeout: 50_000, maxRetries: 1 }).responses.create({
    model,
    instructions,
    input: prompt,
    max_output_tokens: 4000,
    text: { format: { type: "json_schema", name: "interview_evaluation", schema: jsonSchema as unknown as Record<string, unknown>, strict: true } },
  });
  const u = {
    input_tokens: res.usage?.input_tokens ?? 0,
    output_tokens: res.usage?.output_tokens ?? 0,
    cached_tokens: res.usage?.input_tokens_details?.cached_tokens ?? 0,
  };
  return {
    provider: "openai",
    model,
    inputTokens: u.input_tokens,
    outputTokens: u.output_tokens,
    costUsd: openaiTextCost(model, u),
    evaluation: toEvaluation(res.output_text ?? "", pairs, opts.reportLanguage),
  };
}
