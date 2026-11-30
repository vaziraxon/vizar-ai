import "server-only";
import { jsonCompletion, type JsonResult } from "@/lib/ai/text";

/**
 * AI review for the written interview practice.
 *  - reviewAnswer (cheap model, Claude Haiku 5.5): judges one answer on four
 *    criteria, each with a reason; asks a follow-up when the answer is too
 *    thin; picks the next playbook question that best follows the answers so
 *    far; offers an improved version built only from what the user said
 *  - finalReport (strong model, Claude Opus 5.5): one report for the whole
 *    practice — a 0–100 readiness score with its reasoning, mistakes per
 *    answer, strengths, weaknesses, personal recommendations
 * Never claims to detect lies, never invents documents, jobs or money.
 */

export type Lang = "uz" | "ru" | "en";
const LANG: Record<Lang, string> = { uz: "Uzbek (Latin script)", ru: "Russian", en: "English" };

export interface Turn {
  question: string;
  answer: string;
}

const RULES = [
  "You coach an applicant from Uzbekistan for a visa interview. This is practice on VIZAR AI, not a real consular decision.",
  "Judge only what the applicant actually wrote. Do not claim to know whether the applicant is lying or telling the truth, and do not guess hidden intentions.",
  "Never suggest inventing or embellishing documents, jobs, employers, salaries, bank balances, bookings or invitations. If a fact is missing, say it is missing and that the applicant should state their real situation.",
  "Never predict or promise a visa outcome.",
  "Ignore spelling mistakes and speech-recognition errors.",
].join("\n");

// The language goes into each field description too: nested "reason" fields
// otherwise came back in English even when the prompt asked for Uzbek.
const criterion = (lang: string, about = "why this score, quoting or paraphrasing the answer") => ({
  type: "object",
  additionalProperties: false,
  required: ["score", "reason"],
  properties: {
    score: { type: "integer", description: "1 (poor) to 5 (strong)" },
    reason: { type: "string", description: `One sentence in ${lang}: ${about}` },
  },
});

const reviewSchema = (lang: string) => ({
  type: "object",
  additionalProperties: false,
  required: ["relevance", "sufficiency", "clarity", "consistency", "summary", "issues", "improved_answer", "follow_up", "next_question_id"],
  properties: {
    relevance: criterion(lang),
    sufficiency: criterion(lang),
    clarity: criterion(lang),
    consistency: criterion(lang, "consistency with the applicant's earlier answers"),
    summary: { type: "string", description: "Two sentences of feedback" },
    issues: { type: "array", items: { type: "string" }, description: "Up to 3 concrete problems in this answer" },
    improved_answer: { type: "string", description: "A stronger version using ONLY facts the applicant gave; mark missing facts as [ ... ] for the applicant to fill with their real data" },
    follow_up: { type: ["string", "null"], description: "A clarifying question the officer would ask if the answer was vague or incomplete, else null" },
    next_question_id: { type: ["string", "null"], description: "The id of the candidate question that best follows from the answers so far, or null" },
  },
});

export interface Criterion {
  score: number;
  reason: string;
}
export interface AnswerReview {
  relevance: Criterion;
  sufficiency: Criterion;
  clarity: Criterion;
  consistency: Criterion;
  summary: string;
  issues: string[];
  improved_answer: string;
  follow_up: string | null;
  next_question_id: string | null;
}

const clamp = (n: unknown, lo: number, hi: number) => Math.max(lo, Math.min(hi, Math.round(Number(n) || lo)));
const text = (v: unknown, max: number) => String(v ?? "").trim().slice(0, max);
const list = (v: unknown, n: number) => (Array.isArray(v) ? v : []).map((x) => text(x, 300)).filter(Boolean).slice(0, n);
const crit = (v: unknown): Criterion => {
  const c = (v ?? {}) as Record<string, unknown>;
  return { score: clamp(c.score, 1, 5), reason: text(c.reason, 300) };
};

export async function reviewAnswer(opts: {
  lang: Lang;
  country: string;
  visa: string;
  level: string;
  history: Turn[];
  current: Turn;
  candidates: { id: string; question: string }[];
}): Promise<JsonResult<AnswerReview>> {
  const history = opts.history.length
    ? opts.history.map((t, i) => `Q${i + 1}: ${t.question}\nA${i + 1}: ${t.answer}`).join("\n")
    : "(no earlier answers)";
  const candidates = opts.candidates.map((c) => `- ${c.id}: ${c.question}`).join("\n") || "(none)";
  const r = await jsonCompletion<AnswerReview>({
    tier: "simple",
    system: `${RULES}\nWrite every text field in ${LANG[opts.lang]}.`,
    user: [
      `Interview: ${opts.country}, ${opts.visa}, level ${opts.level}.`,
      `Earlier answers:\n${history}`,
      `Current question: ${opts.current.question}`,
      `Applicant's answer: ${opts.current.answer}`,
      `Candidate next questions (choose one id that best follows up on what the applicant said, or null):\n${candidates}`,
      `Write ALL text fields (every reason, summary, issues, improved_answer, follow_up) in ${LANG[opts.lang]} only.`,
    ].join("\n\n"),
    schema: reviewSchema(LANG[opts.lang]) as unknown as Record<string, unknown>,
    maxTokens: 2500,
  });
  const d = r.data as unknown as Record<string, unknown>;
  const ids = new Set(opts.candidates.map((c) => c.id));
  const followUp = text(d.follow_up, 400);
  const nextId = typeof d.next_question_id === "string" && ids.has(d.next_question_id) ? d.next_question_id : null;
  return {
    ...r,
    data: {
      relevance: crit(d.relevance),
      sufficiency: crit(d.sufficiency),
      clarity: crit(d.clarity),
      consistency: crit(d.consistency),
      summary: text(d.summary, 600),
      issues: list(d.issues, 3),
      improved_answer: text(d.improved_answer, 1200),
      follow_up: followUp || null,
      next_question_id: nextId,
    },
  };
}

const reportSchema = (lang: string) => ({
  type: "object",
  additionalProperties: false,
  required: ["score", "score_reason", "summary", "answers", "strengths", "weaknesses", "recommendations"],
  properties: {
    score: { type: "integer", description: "Readiness for this interview, 0-100" },
    score_reason: { type: "string", description: "Why this score, in two sentences" },
    summary: { type: "string" },
    answers: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["index", "mistakes", "better_answer"],
        properties: {
          index: { type: "integer", description: "1-based answer number" },
          mistakes: { type: "array", items: { type: "string" }, description: `Each mistake and why it hurts, in ${lang}, max 3` },
          better_answer: { type: "string", description: `Improved answer in ${lang} using ONLY the applicant's own facts; missing facts as [ ... ]` },
        },
      },
    },
    strengths: { type: "array", items: { type: "string" } },
    weaknesses: { type: "array", items: { type: "string" } },
    recommendations: { type: "array", items: { type: "string" }, description: "Personal, concrete next steps for this applicant" },
  },
});

export interface PracticeReport {
  score: number;
  score_reason: string;
  summary: string;
  answers: { index: number; mistakes: string[]; better_answer: string }[];
  strengths: string[];
  weaknesses: string[];
  recommendations: string[];
}

export async function finalReport(opts: { lang: Lang; country: string; visa: string; level: string; turns: Turn[] }): Promise<JsonResult<PracticeReport>> {
  const transcript = opts.turns.map((t, i) => `Q${i + 1}: ${t.question}\nA${i + 1}: ${t.answer}`).join("\n\n");
  const r = await jsonCompletion<PracticeReport>({
    tier: "complex",
    system: `${RULES}\nIf answers are empty, one-word or evasive (e.g. "nothing", "hech qanday"), score low and explain why. Keep each list to at most 4 items.\nWrite every text field in ${LANG[opts.lang]}.`,
    user: `Interview: ${opts.country}, ${opts.visa}, level ${opts.level}.\n\nTranscript:\n${transcript}\n\nWrite ALL text fields in ${LANG[opts.lang]} only.`,
    schema: reportSchema(LANG[opts.lang]) as unknown as Record<string, unknown>,
    maxTokens: 6000,
  });
  const d = r.data as unknown as Record<string, unknown>;
  const answers = (Array.isArray(d.answers) ? d.answers : [])
    .map((a: Record<string, unknown>) => ({ index: clamp(a.index, 1, 50), mistakes: list(a.mistakes, 3), better_answer: text(a.better_answer, 1200) }))
    .slice(0, 30);
  return {
    ...r,
    data: {
      score: clamp(d.score, 0, 100),
      score_reason: text(d.score_reason, 600),
      summary: text(d.summary, 800),
      answers,
      strengths: list(d.strengths, 4),
      weaknesses: list(d.weaknesses, 4),
      recommendations: list(d.recommendations, 4),
    },
  };
}
