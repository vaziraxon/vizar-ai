import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import OpenAI from "openai";
import { classifyQuestion, detectLanguage, type Complexity } from "@/lib/ai/complexity";
import { TEXT_MODELS, claudeCost, openaiTextCost } from "@/lib/ai/pricing";
import { SYSTEM_PROMPT, assembleAnswer, createAnswerStream } from "@/lib/knowledge/answer";
import type { KbReference } from "@/lib/knowledge/types";

/**
 * AI text answers with two providers:
 *   1. Claude — Haiku 5.5 for simple questions, Opus 5.5 for complex ones
 *   2. OpenAI — gpt-5.4-mini / gpt-5.5, only when Claude fails (no key, no
 *      credit, outage, timeout)
 * Both get the same knowledge-base passages and country rules and must cite
 * them, so the fallback answers from the book too. Keys stay on the server.
 */

export interface TextResult {
  markdown: string;
  references: KbReference[];
  provider: "anthropic" | "openai";
  model: string;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  complexity: Complexity;
}

const LANG_NAME = { uz: "Uzbek (Latin script)", ru: "Russian", en: "English" } as const;

const hasClaude = () => Boolean(process.env.ANTHROPIC_API_KEY?.trim());
const hasOpenAI = () => Boolean(process.env.OPENAI_API_KEY?.trim());

const openai = () => new OpenAI({ apiKey: process.env.OPENAI_API_KEY, timeout: 45_000, maxRetries: 1 });

/** The passages as numbered plain text for OpenAI (Claude gets search_result blocks) */
function contextText(blocks: Anthropic.Beta.BetaSearchResultBlockParam[]) {
  return blocks
    .map((b, i) => {
      const text = b.content.map((c) => c.text).join("\n");
      return `[${i + 1}] ${b.title}\nSource: ${b.source}\n${text}`;
    })
    .join("\n\n");
}

/** OpenAI cites as [n]; the site shows ⟦n⟧ markers and marks cited references */
function withMarkers(text: string, references: KbReference[]) {
  const cited = new Set<number>();
  const markdown = text.replace(/\[(\d{1,2})\]/g, (m, n) => {
    const k = Number(n);
    if (k < 1 || k > references.length) return m;
    cited.add(k);
    return `⟦${k}⟧`;
  });
  return { markdown: markdown.trim(), references: references.map((r) => ({ ...r, cited: cited.has(r.n) })) };
}

async function answerWithOpenAI(question: string, blocks: Anthropic.Beta.BetaSearchResultBlockParam[], references: KbReference[], complexity: Complexity) {
  const model = TEXT_MODELS.openai[complexity];
  const res = await openai().responses.create({
    model,
    instructions: `${SYSTEM_PROMPT}\n\nCite the numbered search results you use as [1], [2] right after the sentence they support. Do not cite anything else.\nReply in the language the question is written in (Uzbek, Russian or English), even though the search results are mostly in Uzbek.`,
    input: `Search results:\n\n${contextText(blocks)}\n\nQuestion: ${question}\n\nWrite the whole answer in ${LANG_NAME[detectLanguage(question)]}.`,
    max_output_tokens: complexity === "complex" ? 6000 : 2500,
  });
  const usage = { input_tokens: res.usage?.input_tokens ?? 0, output_tokens: res.usage?.output_tokens ?? 0, cached_tokens: res.usage?.input_tokens_details?.cached_tokens ?? 0 };
  return {
    ...withMarkers(res.output_text ?? "", references),
    provider: "openai" as const,
    model,
    inputTokens: usage.input_tokens,
    outputTokens: usage.output_tokens,
    costUsd: openaiTextCost(model, usage),
  };
}

/**
 * Knowledge-base answer: Claude (streamed through onDelta), then OpenAI if
 * Claude fails. Throws only when neither provider answered.
 */
export async function answerFromBook(opts: {
  question: string;
  blocks: Anthropic.Beta.BetaSearchResultBlockParam[];
  references: KbReference[];
  onDelta: (text: string) => void;
  /** Preview self-test only: skip Claude to exercise the OpenAI fallback */
  skipClaude?: boolean;
}): Promise<TextResult> {
  const complexity = classifyQuestion(opts.question);
  if (hasClaude() && !opts.skipClaude) {
    const model = TEXT_MODELS.anthropic[complexity];
    let streamed = false;
    try {
      const stream = createAnswerStream(new Anthropic({ timeout: 60_000, maxRetries: 1 }), opts.question, opts.blocks, model);
      stream.on("text", (t) => {
        streamed = true;
        opts.onDelta(t);
      });
      const message = await stream.finalMessage();
      return {
        ...assembleAnswer(message, opts.references),
        provider: "anthropic",
        model: message.model,
        inputTokens: message.usage.input_tokens,
        outputTokens: message.usage.output_tokens,
        costUsd: claudeCost(message.model, message.usage),
        complexity,
      };
    } catch (error) {
      console.error("[ai] Claude failed, trying OpenAI", error instanceof Anthropic.APIError ? error.status : error instanceof Error ? error.message : error);
      // Text already shown from a half-finished stream stays; the final answer replaces it
      if (streamed) opts.onDelta("\n\n");
    }
  }
  if (!hasOpenAI()) throw new Error("no AI provider answered");
  const result = await answerWithOpenAI(opts.question, opts.blocks, opts.references, complexity);
  opts.onDelta(result.markdown);
  return { ...result, complexity };
}

/** Plain text (document test advice): Claude Haiku, then OpenAI gpt-5.4-mini */
export async function plainText(opts: { system: string; user: string; maxTokens?: number }) {
  if (hasClaude()) {
    try {
      const model = TEXT_MODELS.anthropic.simple;
      const message = await new Anthropic({ timeout: 45_000, maxRetries: 1 }).messages.create({
        model,
        max_tokens: opts.maxTokens ?? 2000,
        output_config: { effort: "low" },
        system: opts.system,
        messages: [{ role: "user", content: opts.user }],
      });
      if (message.stop_reason !== "refusal") {
        return {
          text: message.content.map((b) => (b.type === "text" ? b.text : "")).join("").trim(),
          provider: "anthropic" as const,
          model: message.model,
          inputTokens: message.usage.input_tokens,
          outputTokens: message.usage.output_tokens,
          costUsd: claudeCost(message.model, message.usage),
        };
      }
    } catch (error) {
      console.error("[ai] Claude failed, trying OpenAI", error instanceof Error ? error.message : error);
    }
  }
  if (!hasOpenAI()) throw new Error("no AI provider answered");
  const model = TEXT_MODELS.openai.simple;
  const res = await openai().responses.create({ model, instructions: opts.system, input: opts.user, max_output_tokens: opts.maxTokens ?? 2000 });
  const usage = { input_tokens: res.usage?.input_tokens ?? 0, output_tokens: res.usage?.output_tokens ?? 0, cached_tokens: res.usage?.input_tokens_details?.cached_tokens ?? 0 };
  return { text: (res.output_text ?? "").trim(), provider: "openai" as const, model, inputTokens: usage.input_tokens, outputTokens: usage.output_tokens, costUsd: openaiTextCost(model, usage) };
}

export interface JsonResult<T> {
  data: T;
  provider: "anthropic" | "openai";
  model: string;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
}

/**
 * Structured JSON answer: Claude (Haiku 5.5 for "simple", Opus 5.5 for
 * "complex") with output_config.format, OpenAI (gpt-5.4-mini / gpt-5.5)
 * with the same strict schema if Claude fails. The schema must be strict:
 * every property required, additionalProperties false.
 */
export async function jsonCompletion<T>(opts: {
  tier: Complexity;
  system: string;
  user: string;
  schema: Record<string, unknown>;
  maxTokens?: number;
}): Promise<JsonResult<T>> {
  const maxTokens = opts.maxTokens ?? (opts.tier === "complex" ? 8000 : 3000);
  if (hasClaude()) {
    try {
      const model = TEXT_MODELS.anthropic[opts.tier];
      const message = await new Anthropic({ timeout: 55_000, maxRetries: 1 }).messages.create({
        model,
        max_tokens: maxTokens,
        output_config: { effort: "low", format: { type: "json_schema", schema: opts.schema } },
        system: opts.system,
        messages: [{ role: "user", content: opts.user }],
      });
      if (message.stop_reason !== "refusal" && message.stop_reason !== "max_tokens") {
        const raw = message.content.map((b) => (b.type === "text" ? b.text : "")).join("");
        return {
          data: JSON.parse(raw) as T,
          provider: "anthropic",
          model: message.model,
          inputTokens: message.usage.input_tokens,
          outputTokens: message.usage.output_tokens,
          costUsd: claudeCost(message.model, message.usage),
        };
      }
    } catch (error) {
      console.error("[ai] Claude JSON failed, trying OpenAI", error instanceof Error ? error.message : error);
    }
  }
  if (!hasOpenAI()) throw new Error("no AI provider answered");
  const model = TEXT_MODELS.openai[opts.tier];
  const res = await openai().responses.create({
    model,
    instructions: opts.system,
    input: opts.user,
    max_output_tokens: maxTokens,
    text: { format: { type: "json_schema", name: "result", schema: opts.schema, strict: true } },
  });
  const usage = { input_tokens: res.usage?.input_tokens ?? 0, output_tokens: res.usage?.output_tokens ?? 0, cached_tokens: res.usage?.input_tokens_details?.cached_tokens ?? 0 };
  return {
    data: JSON.parse(res.output_text ?? "{}") as T,
    provider: "openai",
    model,
    inputTokens: usage.input_tokens,
    outputTokens: usage.output_tokens,
    costUsd: openaiTextCost(model, usage),
  };
}
