import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { rateLimit } from "@/lib/rate-limit";
import { AI_NOTICES, resolveAiMode } from "@/lib/ai/mode";
import { TEXT_DENIED_NOTICE, cancelText, finishText, reserveText } from "@/lib/ai/beta";
import { answerFromBook } from "@/lib/ai/text";
import { searchKnowledge } from "@/lib/knowledge/search";
import { buildContext } from "@/lib/knowledge/answer";
import { buildReferences, mockAnswer, previewAnswer, retrievalAnswer } from "@/lib/knowledge/offline";
import type { AskEvent } from "@/lib/knowledge/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const bodySchema = z.object({ question: z.string().trim().min(3).max(1000) });

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * POST { question } → NDJSON stream of AskEvent:
 *   references (what was retrieved) → delta* (answer text) → final (Markdown
 *   with ⟦n⟧ citation markers + which references were cited).
 * Signed-in users only, 20 questions per 10 minutes.
 *
 * The answer generator follows resolveAiMode() (src/lib/ai/mode.ts):
 *   live — Claude (Haiku 5.5 simple / Opus 5.5 complex), OpenAI if Claude
 *          fails (src/lib/ai/text.ts), within the plan's limits and the
 *          budget (src/lib/ai/beta.ts: Free 3 in total, paid 10 a day); past
 *          a limit, or when both providers fail, the user gets the book
 *          passages with a notice instead of an error
 *   mock — development-only canned answer, streamed like the real one
 *   off  — book passages and official sources only; no paid call is made
 *
 * The book itself is a paid library: without an active subscription
 * kb-search returns previews only, and the answer is the list of matching
 * sections ("preview") whatever the mode — no full text, no AI call.
 */
export async function POST(request: Request) {
  const supabase = createClient();
  if (!supabase) return Response.json({ error: "Supabase sozlanmagan." }, { status: 503 });
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return Response.json({ error: "Avval tizimga kiring." }, { status: 401 });

  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Savol 3–1000 belgidan iborat bo‘lsin." }, { status: 400 });

  const limit = await rateLimit(`kb-ask:${user.id}`, 20, 10 * 60 * 1000);
  if (!limit.allowed) {
    return Response.json({ error: "Juda ko‘p so‘rov. Birozdan keyin qayta urinib ko‘ring." }, { status: 429 });
  }

  const question = parsed.data.question;
  const mode = resolveAiMode();
  const encoder = new TextEncoder();
  const {
    data: { session },
  } = await supabase.auth.getSession();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: AskEvent) => controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
      try {
        const result = await searchKnowledge(question, 8, session?.access_token);

        if (result.access !== "full") {
          send({ type: "references", references: buildReferences(result) });
          send({ type: "final", mode: "preview", notice: AI_NOTICES.locked, ...previewAnswer(result) });
          return;
        }

        if (mode === "off") {
          send({ type: "references", references: buildReferences(result) });
          send({ type: "final", mode: "retrieval", notice: AI_NOTICES.off, ...retrievalAnswer(result) });
          return;
        }

        if (mode === "mock") {
          send({ type: "references", references: buildReferences(result) });
          const answer = mockAnswer(result);
          // Stream in word groups so the UI behaves as it does with the real model.
          const words = answer.markdown.split(/(?<=\s)/);
          for (let i = 0; i < words.length; i += 6) {
            send({ type: "delta", text: words.slice(i, i + 6).join("") });
            await pause(25);
          }
          send({ type: "final", mode: "mock", notice: AI_NOTICES.mock, ...answer });
          return;
        }

        // Nothing in the book or the country rules: no AI call (no cost, nothing to make up)
        if (!result.chunks.length && !result.rules.length) {
          send({ type: "references", references: [] });
          send({ type: "final", mode: "retrieval", notice: AI_NOTICES.off, ...retrievalAnswer(result) });
          return;
        }

        const ticket = await reserveText(user.id, "kb_answer");
        if (!ticket.ok) {
          send({ type: "references", references: buildReferences(result) });
          send({ type: "final", mode: "retrieval", notice: TEXT_DENIED_NOTICE[ticket.reason], ...retrievalAnswer(result) });
          return;
        }

        const { references, blocks } = buildContext(result);
        send({ type: "references", references });
        try {
          // Claude (cheap or strong model by question), OpenAI if Claude fails
          const answer = await answerFromBook({ question, blocks, references, onDelta: (text) => send({ type: "delta", text }) });
          await finishText(ticket, answer);
          send({ type: "final", mode: "ai", markdown: answer.markdown, references: answer.references });
        } catch (error) {
          await cancelText(ticket);
          // Neither provider answered: degrade to the free answer.
          console.error("[kb-ask] no AI provider answered", error instanceof Error ? error.message : error);
          send({ type: "final", mode: "retrieval", notice: AI_NOTICES.liveFailed, ...retrievalAnswer(result) });
        }
      } catch (error) {
        console.error("[kb-ask]", error);
        send({ type: "error", message: "Qidiruvda xatolik yuz berdi. Keyinroq qayta urinib ko‘ring." });
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store" },
  });
}
