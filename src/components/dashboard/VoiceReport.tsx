"use client";

import { AudioLines, CheckCircle2, Clock, MessageSquareText, Mic, Printer, Route, TriangleAlert } from "lucide-react";
import { ScoreRing } from "@/components/dashboard/ScoreRing";
import { useL } from "@/components/i18n/L";

/**
 * The report after a live voice interview: score, duration, answers given,
 * voice minutes left, each mistake with its question, the answer, the reason
 * and a better sample answer, likely speech-recognition errors (not counted
 * as mistakes) and a personal preparation plan. Older saved evaluations
 * (plain-text mistakes, improvements, next steps) still render.
 */

type Mistake = { question: string; answer: string; kind: "content" | "clarity" | "consistency" | "risk"; reason: string; better_answer: string };
export type VoiceReportData = {
  overall: number;
  accuracy: number;
  coherence: number;
  summary: string;
  strengths: string[];
  mistakes?: (Mistake | string)[];
  recognition_notes?: { answer: string; note: string }[];
  plan?: { focus: string; action: string }[];
  answered?: number;
  improvements?: string[];
  next_steps?: string[];
};

const KIND_LABEL: Record<Mistake["kind"], string> = {
  content: "Mazmun",
  clarity: "Aniqlik",
  consistency: "Izchillik",
  risk: "Xavfli gap",
};

const mmss = (s: number) => {
  const v = Math.max(0, Math.round(s));
  return `${Math.floor(v / 60)}:${String(v % 60).padStart(2, "0")}`;
};

function Bar({ label, value }: { label: string; value: number }) {
  return (
    <div>
      <div className="mb-1 flex items-baseline justify-between gap-2 text-body-sm">
        <span className="text-ink-700">{label}</span>
        <span className="font-semibold tabular-nums text-ink-950">{value}/100</span>
      </div>
      <div className="h-2 overflow-hidden rounded-full bg-surface-tint" aria-hidden="true">
        <div className="h-full rounded-full bg-brand-600" style={{ width: `${Math.max(2, Math.min(100, value))}%` }} />
      </div>
    </div>
  );
}

function Section({ icon, title, children }: { icon: React.ReactNode; title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-3">
      <h3 className="flex items-center gap-2 text-body font-semibold text-ink-950">
        <span className="text-brand-700">{icon}</span>
        {title}
      </h3>
      {children}
    </section>
  );
}

export function VoiceReport({
  evaluation,
  secondsUsed,
  answered,
  remainingSeconds,
  subtitle,
}: {
  evaluation: VoiceReportData;
  secondsUsed: number;
  answered: number;
  remainingSeconds: number | null;
  subtitle: string;
}) {
  const l = useL();
  const detailed = (evaluation.mistakes ?? []).filter((m): m is Mistake => typeof m === "object" && m !== null);
  const plainMistakes = (evaluation.mistakes ?? []).filter((m): m is string => typeof m === "string");
  const legacyPlan = [...(evaluation.improvements ?? []), ...(evaluation.next_steps ?? [])];
  const stats = [
    { icon: <Clock size={16} />, label: l("Davomiyligi"), value: mmss(secondsUsed) },
    { icon: <MessageSquareText size={16} />, label: l("Javob berilgan savollar"), value: String(evaluation.answered ?? answered) },
    {
      icon: <Mic size={16} />,
      label: l("Qolgan ovozli daqiqalar"),
      value: remainingSeconds === null ? "—" : l("{n} daq", { n: Math.floor(remainingSeconds / 60) }),
    },
  ];

  return (
    <article className="overflow-hidden rounded-3xl border border-surface-border bg-surface shadow-sm print:border-0 print:shadow-none">
      <header className="flex flex-wrap items-start justify-between gap-3 border-b border-surface-border bg-brand-50/60 px-5 py-4 dark:bg-white/5">
        <div className="min-w-0">
          <p className="text-caption font-semibold uppercase tracking-[0.08em] text-brand-700">{l("Jonli intervyu hisoboti")}</p>
          <p className="mt-0.5 text-body-sm text-ink-700">{subtitle}</p>
        </div>
        <button
          type="button"
          onClick={() => window.print()}
          className="inline-flex min-h-[40px] items-center gap-1.5 rounded-full border border-surface-border bg-surface px-3 text-caption font-semibold text-ink-800 hover:bg-surface-tint print:hidden"
        >
          <Printer size={15} /> {l("Chop etish")}
        </button>
      </header>

      <div className="space-y-7 p-5">
        <div className="grid items-center gap-5 sm:grid-cols-[auto_1fr]">
          <div className="flex flex-col items-center gap-1.5">
            <ScoreRing score={evaluation.overall} size={128} />
            <p className="text-caption font-semibold text-ink-600">{l("Umumiy tayyorgarlik")}</p>
          </div>
          <div className="space-y-3">
            <Bar label={l("Javoblar aniqligi")} value={evaluation.accuracy} />
            <Bar label={l("Mantiqiy izchillik")} value={evaluation.coherence} />
            {evaluation.summary && <p className="pt-1 text-body-sm leading-relaxed text-ink-700">{evaluation.summary}</p>}
          </div>
        </div>

        <dl className="grid grid-cols-3 gap-2 sm:gap-3">
          {stats.map((s) => (
            <div key={s.label} className="rounded-2xl bg-surface-tint px-3 py-3 text-center">
              <dt className="flex items-center justify-center gap-1 text-caption text-ink-600">
                <span className="hidden text-brand-700 sm:inline">{s.icon}</span>
                {s.label}
              </dt>
              <dd className="mt-1 font-display text-[1.35rem] font-bold tabular-nums text-ink-950">{s.value}</dd>
            </div>
          ))}
        </dl>

        {evaluation.strengths.length > 0 && (
          <Section icon={<CheckCircle2 size={18} />} title={l("Yaxshi tomonlar")}>
            <ul className="space-y-1.5">
              {evaluation.strengths.map((s) => (
                <li key={s} className="flex gap-2 text-body-sm text-ink-700">
                  <CheckCircle2 size={16} className="mt-0.5 shrink-0 text-emerald-600" />
                  {s}
                </li>
              ))}
            </ul>
          </Section>
        )}

        {(detailed.length > 0 || plainMistakes.length > 0) && (
          <Section icon={<TriangleAlert size={18} />} title={l("Xatolar tahlili")}>
            <ol className="space-y-3">
              {detailed.map((m, i) => (
                <li key={i} className="rounded-2xl border border-surface-border p-4">
                  <div className="mb-2 flex flex-wrap items-center gap-2">
                    <span className="flex h-6 w-6 items-center justify-center rounded-full bg-brand-600 text-caption font-bold text-white">{i + 1}</span>
                    <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-caption font-semibold text-amber-900 dark:bg-amber-400/15 dark:text-amber-200">
                      {l(KIND_LABEL[m.kind] ?? "Mazmun")}
                    </span>
                  </div>
                  <dl className="space-y-2 text-body-sm">
                    {m.question && (
                      <div>
                        <dt className="text-caption font-semibold text-ink-500">{l("Savol")}</dt>
                        <dd className="text-ink-900">{m.question}</dd>
                      </div>
                    )}
                    <div>
                      <dt className="text-caption font-semibold text-ink-500">{l("Sizning javobingiz")}</dt>
                      <dd className="border-l-2 border-surface-border pl-3 italic text-ink-700">{m.answer}</dd>
                    </div>
                    <div>
                      <dt className="text-caption font-semibold text-ink-500">{l("Nega bu xato")}</dt>
                      <dd className="text-ink-800">{m.reason}</dd>
                    </div>
                    {m.better_answer && (
                      <div className="rounded-xl bg-brand-50/70 px-3 py-2.5 dark:bg-white/5">
                        <dt className="text-caption font-semibold text-brand-700">{l("Yaxshiroq javob namunasi (intervyu tilida)")}</dt>
                        <dd className="mt-0.5 text-ink-900">{m.better_answer}</dd>
                      </div>
                    )}
                  </dl>
                </li>
              ))}
              {plainMistakes.map((m) => (
                <li key={m} className="rounded-2xl border border-surface-border p-4 text-body-sm text-ink-700">
                  {m}
                </li>
              ))}
            </ol>
            {detailed.some((m) => m.better_answer.includes("[")) && (
              <p className="text-caption text-ink-500">{l("[qavs] ichidagi joylarga o'zingizning haqiqiy ma'lumotingizni yozing.")}</p>
            )}
          </Section>
        )}

        {(evaluation.recognition_notes ?? []).length > 0 && (
          <Section icon={<AudioLines size={18} />} title={l("Ovozni matnga aylantirishdagi ehtimoliy xatolar")}>
            <p className="text-caption text-ink-500">{l("Bular sizning xatoingiz deb hisoblanmadi va bahoga ta'sir qilmadi.")}</p>
            <ul className="space-y-2">
              {(evaluation.recognition_notes ?? []).map((r, i) => (
                <li key={i} className="rounded-2xl bg-surface-tint px-4 py-3 text-body-sm">
                  <p className="italic text-ink-600">“{r.answer}”</p>
                  <p className="mt-1 text-ink-800">{r.note}</p>
                </li>
              ))}
            </ul>
          </Section>
        )}

        {((evaluation.plan ?? []).length > 0 || legacyPlan.length > 0) && (
          <Section icon={<Route size={18} />} title={l("Shaxsiy tayyorgarlik rejasi")}>
            <ol className="relative space-y-3 border-l-2 border-brand-200 pl-5 dark:border-white/10">
              {(evaluation.plan ?? []).map((s, i) => (
                <li key={i} className="relative">
                  <span className="absolute -left-[1.95rem] top-0 flex h-6 w-6 items-center justify-center rounded-full bg-brand-600 text-caption font-bold text-white">
                    {i + 1}
                  </span>
                  <p className="text-body-sm font-semibold text-ink-950">{s.focus}</p>
                  <p className="text-body-sm text-ink-700">{s.action}</p>
                </li>
              ))}
              {legacyPlan.map((s, i) => (
                <li key={`legacy-${i}`} className="text-body-sm text-ink-700">
                  {s}
                </li>
              ))}
            </ol>
          </Section>
        )}
      </div>
    </article>
  );
}
