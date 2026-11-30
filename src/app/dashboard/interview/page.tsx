"use client";

import { useEffect, useRef, useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { ArrowLeft, ArrowRight, BookOpen, Clock, Loader2, Mic, MicOff, UserRound, Printer, RotateCcw, Search, Send, Volume2 } from "lucide-react";
import { DashboardShell } from "@/components/dashboard/DashboardShell";
import { InterviewBookLinks } from "@/components/dashboard/InterviewBookLinks";
import { VoiceInterviewPanel } from "@/components/dashboard/VoiceInterviewPanel";
import { ScoreRing } from "@/components/dashboard/ScoreRing";
import { Button } from "@/components/ui/Button";
import { CountryFlag } from "@/components/knowledge/library/visuals";
import { useFormatDate, useL } from "@/components/i18n/L";
import { useLanguage } from "@/lib/language-context";
import { useLocalState } from "@/lib/dashboard/use-local-state";
import { INTERVIEW_HISTORY_KEY, type InterviewSession } from "@/lib/dashboard/interview-eval";
import {
  PLAYBOOK_COUNTRIES,
  PLAYBOOK_LEVELS,
  type PlaybookEntry,
  type PlaybookLang,
  type PlaybookLevel,
} from "@/data/interview-playbook";
import { cn } from "@/lib/utils";

const SESSION_SIZES = [5, 10, 20];
const PRACTICE_LANGS: { key: PlaybookLang; label: string }[] = [
  { key: "uz", label: "O‘zbekcha" },
  { key: "ru", label: "Русский" },
  { key: "en", label: "English" },
];

const shuffled = <T,>(list: T[]) => {
  const copy = [...list];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j]!, copy[i]!];
  }
  return copy;
};

/** A sample answer with its [placeholders] marked, since those are what the applicant must replace. */
function SampleText({ text }: { text: string }) {
  return (
    <>
      {text.split(/(\[[^\]]*\])/).map((part, i) =>
        part.startsWith("[") ? (
          <mark key={i} className="rounded bg-amber-400/20 px-1 text-inherit dark:bg-amber-300/20">
            {part}
          </mark>
        ) : (
          part
        )
      )}
    </>
  );
}
const SPEECH_LANG: Record<string, string> = { uz: "uz-UZ", ru: "ru-RU", en: "en-US" };

// Minimal typing for the Web Speech API (not in the TS DOM lib)
type RecognitionResult = { isFinal: boolean; 0: { transcript: string } };
type Recognition = {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  start(): void;
  stop(): void;
  onresult: ((e: { resultIndex: number; results: ArrayLike<RecognitionResult> }) => void) | null;
  onend: (() => void) | null;
  onerror: (() => void) | null;
};
function recognitionCtor(): (new () => Recognition) | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

function Waveform() {
  return (
    <span className="flex h-5 items-center gap-0.5" aria-hidden="true">
      {Array.from({ length: 14 }).map((_, i) => (
        <motion.span
          key={i}
          className="w-1 rounded-full bg-red-500"
          animate={{ height: [4, 16, 6, 18, 4] }}
          transition={{ duration: 0.9, repeat: Infinity, delay: i * 0.05, ease: "easeInOut" }}
        />
      ))}
    </span>
  );
}

type Criterion = { score: number; reason: string };
type AnswerReview = {
  relevance: Criterion;
  sufficiency: Criterion;
  clarity: Criterion;
  consistency: Criterion;
  summary: string;
  issues: string[];
  improved_answer: string;
  follow_up: string | null;
  next_question_id: string | null;
};
type PracticeReport = {
  score: number;
  score_reason: string;
  summary: string;
  answers: { index: number; mistakes: string[]; better_answer: string }[];
  strengths: string[];
  weaknesses: string[];
  recommendations: string[];
};

const CRITERIA: { key: "relevance" | "sufficiency" | "clarity" | "consistency"; label: string }[] = [
  { key: "relevance", label: "Savolga mosligi" },
  { key: "sufficiency", label: "Yetarliligi" },
  { key: "clarity", label: "Aniqligi" },
  { key: "consistency", label: "Mantiqiy izchillik" },
];

/** A clarifying question from the AI, shown as the next question */
const followUpEntry = (id: string, text: string): PlaybookEntry => ({
  id,
  question: { uz: text, ru: text, en: text },
  answer: { uz: "", ru: "", en: "" },
  note: "",
});

export default function AiInterviewPage() {
  const l = useL();
  const fmt = useFormatDate();
  const { language } = useLanguage();
  const [countryCode, setCountryCode] = useState(PLAYBOOK_COUNTRIES[0]!.code);
  const [level, setLevel] = useState<PlaybookLevel>("medium");
  const [practiceLang, setPracticeLang] = useState<PlaybookLang | null>(null);
  const [sessionSize, setSessionSize] = useState(10);
  const [countrySearch, setCountrySearch] = useState("");
  const [questions, setQuestions] = useState<PlaybookEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [browsing, setBrowsing] = useState(false);
  const [browseSearch, setBrowseSearch] = useState("");
  const [started, setStarted] = useState(false);
  const [current, setCurrent] = useState(0);
  const [answer, setAnswer] = useState("");
  const [answers, setAnswers] = useState<string[]>([]);
  const [reviews, setReviews] = useState<(AnswerReview | null)[]>([]);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [practiceId, setPracticeId] = useState<number | null>(null);
  const [aiNotice, setAiNotice] = useState<string | null>(null);
  const [report, setReport] = useState<PracticeReport | null>(null);
  const [reportState, setReportState] = useState<"idle" | "loading" | "error">("idle");
  const [showFeedback, setShowFeedback] = useState(false);
  const [analyzing, setAnalyzing] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [finished, setFinished] = useState(false);
  const [recording, setRecording] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [voiceSupported, setVoiceSupported] = useState(false);
  const [history, setHistory] = useLocalState<InterviewSession[]>(INTERVIEW_HISTORY_KEY, []);
  const recognitionRef = useRef<Recognition | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const lang: PlaybookLang = practiceLang ?? language;
  const appLang = language as PlaybookLang;
  const country = PLAYBOOK_COUNTRIES.find((c) => c.code === countryCode)!;
  const levelMeta = PLAYBOOK_LEVELS.find((x) => x.key === level)!;
  const countryName = country.name[appLang];
  const difficulty = levelMeta.label;
  const question = questions[current];
  const review = reviews[current] ?? null;

  // Recording works through MediaRecorder (Android, iPhone, desktop); the browser's own dictation is the fallback
  useEffect(() => setVoiceSupported(typeof window !== "undefined" && ("MediaRecorder" in window || recognitionCtor() !== null)), []);

  // ?country=us from the assistant's "practise for this country" link
  useEffect(() => {
    const code = new URLSearchParams(window.location.search).get("country");
    if (code && PLAYBOOK_COUNTRIES.some((c) => c.code === code)) setCountryCode(code);
  }, []);

  useEffect(() => {
    if (!started || finished || showFeedback) return;
    const t = setInterval(() => setSeconds((s) => s + 1), 1000);
    return () => clearInterval(t);
  }, [current, finished, started, showFeedback]);

  // Stop listening / speaking when leaving the page
  useEffect(
    () => () => {
      recognitionRef.current?.stop();
      if (recorderRef.current?.state === "recording") recorderRef.current.stop();
      audioRef.current?.pause();
      if (typeof window !== "undefined") window.speechSynthesis?.cancel();
    },
    []
  );

  const mm = String(Math.floor(seconds / 60)).padStart(2, "0");
  const ss = String(seconds % 60).padStart(2, "0");

  /** Reads the question aloud: OpenAI voice (all three languages), the browser's voice if that is unavailable */
  async function speakQuestion() {
    if (!question || speaking) return;
    const text = question.question[lang];
    setVoiceError(null);
    setSpeaking(true);
    try {
      const res = await fetch("/api/interview/tts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text, lang }),
      });
      if (!res.ok) throw new Error(String(res.status));
      const url = URL.createObjectURL(await res.blob());
      audioRef.current?.pause();
      const audio = new Audio(url);
      audioRef.current = audio;
      audio.onended = () => {
        URL.revokeObjectURL(url);
        setSpeaking(false);
      };
      audio.onerror = () => setSpeaking(false);
      await audio.play();
    } catch {
      setSpeaking(false);
      if (typeof window !== "undefined" && window.speechSynthesis) {
        window.speechSynthesis.cancel();
        const u = new SpeechSynthesisUtterance(text);
        u.lang = SPEECH_LANG[lang] ?? "en-US";
        u.rate = 0.95;
        window.speechSynthesis.speak(u);
      } else {
        setVoiceError(l("Savolni ovozda o'qib bo'lmadi."));
      }
    }
  }

  /** Records the answer and turns it into text (OpenAI transcription) */
  async function toggleVoice() {
    setVoiceError(null);
    if (recording) {
      recorderRef.current?.stop();
      recognitionRef.current?.stop();
      return;
    }
    if (typeof window !== "undefined" && "MediaRecorder" in window && navigator.mediaDevices?.getUserMedia) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
        const recorder = new MediaRecorder(stream);
        const chunks: Blob[] = [];
        const startedAt = Date.now();
        recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
        recorder.onstop = async () => {
          stream.getTracks().forEach((t) => t.stop());
          setRecording(false);
          const blob = new Blob(chunks, { type: recorder.mimeType || "audio/webm" });
          if (!blob.size) return;
          setTranscribing(true);
          try {
            const ext = blob.type.includes("mp4") ? "m4a" : blob.type.includes("ogg") ? "ogg" : "webm";
            const form = new FormData();
            form.append("audio", new File([blob], `answer.${ext}`, { type: blob.type }));
            form.append("lang", lang);
            form.append("seconds", String(Math.round((Date.now() - startedAt) / 1000)));
            const res = await fetch("/api/interview/stt", { method: "POST", body: form });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.error ?? "");
            if (data.text) setAnswer((a) => (a ? `${a.trim()} ${data.text}` : data.text));
          } catch (e) {
            setVoiceError(e instanceof Error && e.message ? l(e.message) : l("Ovozni matnga aylantirib bo'lmadi. Qayta urinib ko'ring."));
          } finally {
            setTranscribing(false);
          }
        };
        recorderRef.current = recorder;
        recorder.start();
        setRecording(true);
        // Two minutes at most per answer
        setTimeout(() => recorder.state === "recording" && recorder.stop(), 120_000);
        return;
      } catch (e) {
        const denied = e instanceof DOMException && (e.name === "NotAllowedError" || e.name === "SecurityError");
        setVoiceError(denied ? l("Mikrofonga ruxsat berilmadi. Brauzer sozlamalarida mikrofonni yoqing.") : l("Mikrofonni ishga tushirib bo'lmadi."));
        return;
      }
    }
    const Ctor = recognitionCtor();
    if (!Ctor) return;
    const rec = new Ctor();
    rec.lang = SPEECH_LANG[lang] ?? "en-US";
    rec.interimResults = false;
    rec.continuous = true;
    rec.onresult = (e) => {
      let text = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i]!;
        if (r.isFinal) text += r[0].transcript;
      }
      if (text) setAnswer((a) => (a ? `${a.trim()} ${text.trim()}` : text.trim()));
    };
    rec.onend = () => setRecording(false);
    rec.onerror = () => setRecording(false);
    recognitionRef.current = rec;
    rec.start();
    setRecording(true);
  }

  const turnsSoFar = (upTo: number) =>
    questions
      .slice(0, upTo)
      .map((q, i) => ({ question: q.question[lang], answer: answers[i] ?? "" }))
      .filter((t) => t.answer);

  async function submitAnswer() {
    const text = answer.trim();
    if (!text || !question) return;
    recognitionRef.current?.stop();
    if (recorderRef.current?.state === "recording") recorderRef.current.stop();
    setAnswers((prev) => {
      const next = [...prev];
      next[current] = text;
      return next;
    });
    setReviewError(null);
    // No AI for this practice: show the sample answer only, no made-up scores
    if (!practiceId) {
      setShowFeedback(true);
      return;
    }
    setAnalyzing(true);
    try {
      const res = await fetch("/api/interview/review", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          practiceId,
          lang,
          country: country.name.en,
          visa: country.visa,
          level,
          history: turnsSoFar(current),
          current: { question: question.question[lang], answer: text },
          candidates: questions
            .slice(current + 1)
            .filter((q) => !q.id.startsWith("fu-"))
            .slice(0, 15)
            .map((q) => ({ id: q.id, question: q.question[lang] })),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.review) throw new Error(data.error ?? "");
      const r = data.review as AnswerReview;
      setReviews((prev) => {
        const next = [...prev];
        next[current] = r;
        return next;
      });
      // Adapt what comes next: the AI's clarifying question first, then the playbook question that best follows
      setQuestions((prev) => {
        const before = prev.slice(0, current + 1);
        let rest = prev.slice(current + 1);
        if (r.next_question_id) {
          const i = rest.findIndex((q) => q.id === r.next_question_id);
          if (i > 0) rest = [rest[i]!, ...rest.slice(0, i), ...rest.slice(i + 1)];
        }
        const followUps = before.filter((q) => q.id.startsWith("fu-")).length;
        if (r.follow_up && followUps < 3 && !prev[current]!.id.startsWith("fu-")) {
          rest = [followUpEntry(`fu-${current}`, r.follow_up), ...rest];
        }
        return [...before, ...rest];
      });
    } catch (e) {
      setReviewError(e instanceof Error && e.message ? l(e.message) : l("AI tahlilini hozir tayyorlab bo'lmadi. Qayta urinib ko'ring."));
    } finally {
      setAnalyzing(false);
      setShowFeedback(true);
    }
  }

  async function finishPractice() {
    setFinished(true);
    if (!practiceId) return;
    const turns = turnsSoFar(questions.length);
    if (!turns.length) return;
    setReportState("loading");
    try {
      const res = await fetch("/api/interview/report", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ practiceId, lang, country: country.name.en, visa: country.visa, level, turns }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.report) throw new Error(data.error ?? "");
      const r = data.report as PracticeReport;
      setReport(r);
      setReportState("idle");
      setHistory((prev) => [{ at: new Date().toISOString(), country: country.name.uz, difficulty, score: r.score }, ...prev].slice(0, 12));
    } catch {
      setReportState("error");
    }
  }

  function nextQuestion() {
    if (current >= questions.length - 1) {
      void finishPractice();
      return;
    }
    setCurrent((c) => c + 1);
    setAnswer("");
    setShowFeedback(false);
    setReviewError(null);
    setVoiceError(null);
    setSeconds(0);
  }

  /** Questions for the chosen country and level, from the VIZAR AI playbook */
  async function loadQuestions() {
    setLoading(true);
    setLoadError(false);
    try {
      const res = await fetch(`/api/interview/questions?country=${countryCode}&level=${level}`);
      if (!res.ok) throw new Error("load failed");
      const data = (await res.json()) as { questions: PlaybookEntry[] };
      return data.questions;
    } catch {
      setLoadError(true);
      return null;
    } finally {
      setLoading(false);
    }
  }

  async function startPractice() {
    const all = await loadQuestions();
    if (!all) return;
    // One AI review per practice (counts as one of the day's AI requests); without it the practice still runs
    const res = await fetch("/api/interview/practice", { method: "POST" }).catch(() => null);
    const data = res?.ok ? await res.json().catch(() => null) : null;
    setPracticeId(data?.ai ? data.practiceId : null);
    setAiNotice(data?.ai ? null : (data?.notice ?? "AI tahlili hozir mavjud emas."));
    setQuestions(shuffled(all).slice(0, sessionSize));
    setStarted(true);
  }

  async function openBrowse() {
    const all = await loadQuestions();
    if (!all) return;
    setQuestions(all);
    setBrowseSearch("");
    setBrowsing(true);
  }

  function restart() {
    setStarted(false);
    setCurrent(0);
    setFinished(false);
    setAnswer("");
    setAnswers([]);
    setReviews([]);
    setReport(null);
    setReportState("idle");
    setPracticeId(null);
    setAiNotice(null);
    setShowFeedback(false);
    setReviewError(null);
    setVoiceError(null);
    setSeconds(0);
  }

  /* ------------------------------------------------------------ Browse */
  if (browsing) {
    const term = browseSearch.trim().toLowerCase();
    const visible = term
      ? questions.filter((q) => `${q.question[lang]} ${q.answer[lang]}`.toLowerCase().includes(term))
      : questions;
    return (
      <DashboardShell
        title="Suhbat mashqi"
        subtitle={l("{country} — {difficulty} daraja intervyu mashqi.", { country: countryName, difficulty: l(difficulty) })}
      >
        <div className="card mx-auto max-w-2xl rounded-[28px] p-6 sm:p-8">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <button type="button" onClick={() => setBrowsing(false)} className="inline-flex items-center gap-1.5 text-body-sm font-semibold text-brand-700 hover:text-brand-600">
              <ArrowLeft size={15} /> {l("Mashqqa qaytish")}
            </button>
            <span className="rounded-pill bg-surface-tint px-3 py-1 text-caption font-semibold text-ink-700">{l("{n} ta savol-javob", { n: visible.length })}</span>
          </div>
          <label className="relative mt-4 block">
            <span className="sr-only">{l("Savol yoki javob bo'yicha qidiring")}</span>
            <Search size={16} aria-hidden="true" className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-ink-400" />
            <input
              type="search"
              value={browseSearch}
              onChange={(e) => setBrowseSearch(e.target.value)}
              placeholder={l("Savol yoki javob bo'yicha qidiring")}
              className="h-11 w-full rounded-pill border border-surface-border bg-surface pl-10 pr-4 text-body-sm text-ink-900 outline-none transition-colors placeholder:text-ink-400 focus:border-brand-400"
            />
          </label>
          <p className="mt-3 text-caption text-ink-500">{l("Javobni ko'rish uchun savolni bosing.")}</p>
          <ul className="mt-3 space-y-2">
            {visible.map((q) => (
              <li key={q.id} className="overflow-hidden rounded-2xl border border-surface-border bg-surface">
                <details className="group">
                  <summary className="cursor-pointer list-none px-4 py-3 text-body-sm font-semibold text-ink-900 transition-colors hover:bg-surface-tint">{q.question[lang]}</summary>
                  <div className="border-t border-surface-border px-4 py-3 text-body-sm text-ink-700">
                    <p>
                      <SampleText text={q.answer[lang]} />
                    </p>
                    {appLang === "uz" && <p className="mt-2 text-caption text-ink-500">{q.note}</p>}
                  </div>
                </details>
              </li>
            ))}
          </ul>
          {visible.length === 0 && <p className="mt-4 text-center text-body-sm text-ink-500">{l("Hech narsa topilmadi.")}</p>}
          <p className="mt-5 text-caption text-ink-500">
            {l("Savollar konsullikning rasmiy savollari emas, javoblar viza yoki mamlakatga kirishni kafolatlamaydi. Namuna javoblarni o'z haqiqiy ma'lumotingizga moslashtiring.")}
          </p>
        </div>
      </DashboardShell>
    );
  }

  /* ------------------------------------------------------------- Setup */
  if (!started) {
    const term = countrySearch.trim().toLowerCase();
    const countries = term
      ? PLAYBOOK_COUNTRIES.filter((c) => Object.values(c.name).some((name) => name.toLowerCase().includes(term)))
      : PLAYBOOK_COUNTRIES;
    const pill = (active: boolean) =>
      cn(
        "rounded-pill border px-4 py-2 text-body-sm font-semibold transition-colors",
        active ? "border-brand-500 bg-brand-50 text-brand-700" : "border-surface-border bg-surface text-ink-700 hover:bg-surface-tint"
      );
    return (
      <DashboardShell title="Suhbat mashqi" subtitle="Mashqni boshlashdan oldin davlat va qiyinlik darajasini tanlang.">
        {/* AI beta: live voice interview (shown only where the voice service is set up) */}
        <VoiceInterviewPanel />
        <div className="card mx-auto max-w-2xl space-y-6 overflow-hidden rounded-[28px] p-6 sm:p-8">
          <div className="lime-wash grain relative -mx-6 -mt-6 flex items-center gap-4 overflow-hidden px-6 py-6 sm:-mx-8 sm:-mt-8 sm:px-8">
            <span aria-hidden="true" className="flex h-14 w-14 shrink-0 items-center justify-center rounded-[18px] bg-surface text-[28px] shadow-float"><Mic size={26} strokeWidth={1.8} className="text-brand-700" /></span>
            <div>
              <p className="font-display text-body-lg font-bold text-ink-950">{l("Konsul bilan suhbatni mashq qiling")}</p>
              <p className="text-body-sm text-ink-600">{l("Savolga yozib yoki ovoz bilan javob bering — AI javobingizni tahlil qilib, keyingi savolni moslab beradi.")}</p>
            </div>
          </div>

          <div>
            <p className="mb-2 text-body-sm font-medium text-ink-700">{l("Davlat")}</p>
            <label className="relative block">
              <span className="sr-only">{l("Davlatni qidiring")}</span>
              <Search size={16} aria-hidden="true" className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-ink-400" />
              <input
                type="search"
                value={countrySearch}
                onChange={(e) => setCountrySearch(e.target.value)}
                placeholder={l("Davlatni qidiring")}
                className="h-11 w-full rounded-pill border border-surface-border bg-surface pl-10 pr-4 text-body-sm text-ink-900 outline-none transition-colors placeholder:text-ink-400 focus:border-brand-400"
              />
            </label>
            <div className="mt-2 grid max-h-56 grid-cols-1 gap-1.5 overflow-y-auto pr-1 sm:grid-cols-2">
              {countries.map((c) => (
                <button
                  key={c.code}
                  type="button"
                  onClick={() => setCountryCode(c.code)}
                  aria-pressed={countryCode === c.code}
                  className={cn(
                    "flex min-w-0 items-center gap-2.5 rounded-2xl border px-3 py-2 text-left transition-colors",
                    countryCode === c.code ? "border-brand-500 bg-brand-50" : "border-surface-border bg-surface hover:bg-surface-tint"
                  )}
                >
                  <CountryFlag code={c.code} size="sm" />
                  <span className="min-w-0">
                    <span className={cn("block truncate text-body-sm font-semibold", countryCode === c.code ? "text-brand-700" : "text-ink-800")}>{c.name[appLang]}</span>
                    <span className="block truncate text-caption text-ink-500">{c.visa}</span>
                  </span>
                </button>
              ))}
              {countries.length === 0 && <p className="py-3 text-center text-body-sm text-ink-500 sm:col-span-2">{l("Hech narsa topilmadi.")}</p>}
            </div>
          </div>

          <div>
            <p className="mb-2 text-body-sm font-medium text-ink-700">{l("Qiyinlik darajasi")}</p>
            <div className="flex flex-wrap gap-2">
              {PLAYBOOK_LEVELS.map((d) => (
                <button key={d.key} type="button" onClick={() => setLevel(d.key)} aria-pressed={level === d.key} className={pill(level === d.key)}>
                  {l(d.label)} · {d.count}
                </button>
              ))}
            </div>
          </div>

          <div className="grid gap-6 sm:grid-cols-2">
            <div>
              <p className="mb-2 text-body-sm font-medium text-ink-700">{l("Mashq tili")}</p>
              <div className="flex flex-wrap gap-2">
                {PRACTICE_LANGS.map((p) => (
                  <button key={p.key} type="button" onClick={() => setPracticeLang(p.key)} aria-pressed={lang === p.key} className={pill(lang === p.key)}>
                    {p.label}
                  </button>
                ))}
              </div>
            </div>
            <div>
              <p className="mb-2 text-body-sm font-medium text-ink-700">{l("Savollar soni")}</p>
              <div className="flex flex-wrap gap-2">
                {SESSION_SIZES.map((n) => (
                  <button key={n} type="button" onClick={() => setSessionSize(n)} aria-pressed={sessionSize === n} className={pill(sessionSize === n)}>
                    {n}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="grid gap-2 text-caption text-ink-600 sm:grid-cols-3">
            <p className="rounded-2xl bg-surface-tint px-3 py-2.5">{l("{n} ta savol", { n: sessionSize })}</p>
            <p className="rounded-2xl bg-surface-tint px-3 py-2.5">
              {voiceSupported ? l("Ovozli javob mavjud") : l("Matnli javob")}
            </p>
            <p className="rounded-2xl bg-surface-tint px-3 py-2.5">{l("Natija saqlanadi")}</p>
          </div>

          {loadError && <p role="alert" className="rounded-2xl bg-red-500/10 px-4 py-2.5 text-body-sm text-red-600 dark:text-red-300">{l("Savollar yuklanmadi. Qayta urinib ko'ring.")}</p>}

          <div className="grid gap-2 sm:grid-cols-2">
            <Button size="md" className="w-full" disabled={loading} onClick={() => void startPractice()}>
              {loading ? <Loader2 size={16} className="animate-spin" /> : null}
              {l("Mashqni boshlash")} <ArrowRight size={16} />
            </Button>
            <Button size="md" variant="secondary" className="w-full" disabled={loading} onClick={() => void openBrowse()}>
              <BookOpen size={16} /> {l("Barcha savollarni ko'rish")}
            </Button>
          </div>
          <p className="text-caption text-ink-500">
            {l("Savollar konsullikning rasmiy savollari emas, javoblar viza yoki mamlakatga kirishni kafolatlamaydi. Namuna javoblarni o'z haqiqiy ma'lumotingizga moslashtiring.")}
          </p>

          <InterviewBookLinks countryCode={countryCode} countryName={country.name[appLang]} />

          <div className="border-t border-surface-border pt-5">
            <p className="mb-3 flex items-center gap-2 text-body-sm font-semibold text-ink-900">
              {l("Mashqlar tarixi")}
            </p>
            {/* Only the user's own results — no sample scores before the first practice */}
            {history.length === 0 ? (
              <p className="rounded-2xl bg-surface-tint px-4 py-3 text-body-sm text-ink-600">
                {l("Hali mashq qilmadingiz. Birinchi mashqdan keyin natijalaringiz shu yerda ko'rinadi.")}
              </p>
            ) : (
            <ul className="space-y-2">
              {history
                .map((s) => ({
                  key: s.at,
                  label: `${fmt(s.at, "dayMonthShort")} · ${PLAYBOOK_COUNTRIES.find((c) => c.name.uz === s.country)?.name[appLang] ?? l(s.country)} · ${l(s.difficulty)}`,
                  score: s.score,
                }))
                .map((s) => (
                <li key={s.key} className="flex items-center justify-between gap-4 rounded-2xl bg-surface-tint px-4 py-2.5 text-body-sm">
                  <span className="min-w-0 truncate text-ink-600">{s.label}</span>
                  <span className="flex shrink-0 items-center gap-3">
                    <span className="hidden h-1.5 w-24 overflow-hidden rounded-full bg-surface-muted sm:block">
                      <span className="block h-full rounded-full bg-gradient-to-r from-brand-500 to-violet-500" style={{ width: `${s.score}%` }} />
                    </span>
                    <span className="font-semibold text-ink-950">{s.score}/100</span>
                  </span>
                </li>
              ))}
            </ul>
            )}
            {history.length > 0 && (
              <button type="button" onClick={() => setHistory([])} className="-mb-3 py-3 text-caption font-semibold text-ink-500 hover:text-red-600">
                {l("Tarixni tozalash")}
              </button>
            )}
          </div>
        </div>
      </DashboardShell>
    );
  }

  /* ----------------------------------------------------------- Result */
  if (finished) {
    const turns = questions.map((q, i) => ({ q, a: answers[i] ?? "" })).filter((t) => t.a);
    const listBox = (title: string, items: string[], tone: "good" | "bad" | "plain") => (
      <div
        className={cn(
          "rounded-2xl border p-4",
          tone === "good" && "border-emerald-500/20 bg-emerald-500/5",
          tone === "bad" && "border-red-500/20 bg-red-500/5",
          tone === "plain" && "border-surface-border bg-surface-tint"
        )}
      >
        <p className="mb-2 text-body-sm font-semibold text-ink-900">{l(title)}</p>
        <ul className="list-disc space-y-1.5 pl-5 text-body-sm text-ink-700">
          {items.length ? items.map((x) => <li key={x}>{x}</li>) : <li>—</li>}
        </ul>
      </div>
    );

    return (
      <DashboardShell title="Suhbat mashqi — natija" subtitle={l("{country} — {difficulty} daraja intervyu mashqi.", { country: countryName, difficulty: l(difficulty) })}>
        <div id="interview-report" className="card mx-auto max-w-2xl space-y-6 rounded-[28px] p-6 sm:p-8">
          {reportState === "loading" && (
            <p className="flex items-center justify-center gap-2 py-8 text-body-sm text-ink-700" aria-live="polite">
              <Loader2 size={18} className="animate-spin" /> {l("AI butun suhbatni tahlil qilmoqda…")}
            </p>
          )}
          {reportState === "error" && (
            <div className="space-y-3 text-center">
              <p role="alert" className="rounded-2xl bg-red-500/10 px-4 py-3 text-body-sm text-red-700 dark:text-red-300">
                {l("Yakuniy hisobotni hozir tayyorlab bo'lmadi. Qayta urinib ko'ring.")}
              </p>
              <Button size="md" onClick={() => void finishPractice()}>
                <RotateCcw size={16} /> {l("Qayta urinish")}
              </Button>
            </div>
          )}
          {report && (
            <>
              <div className="text-center">
                <div className="flex justify-center">
                  <ScoreRing score={report.score} size={130} strokeWidth={10} label="/ 100" />
                </div>
                <p className="mt-4 text-body font-semibold text-ink-900">{l("Intervyu tayyorgarligi — {country}, {difficulty} daraja", { country: countryName, difficulty: l(difficulty) })}</p>
                {report.score_reason && <p className="mt-2 text-body-sm text-ink-700">{report.score_reason}</p>}
              </div>
              {report.summary && <p className="rounded-2xl bg-surface-tint px-4 py-3 text-body-sm text-ink-700">{report.summary}</p>}
              <div className="grid gap-4 sm:grid-cols-2">
                {listBox("Kuchli tomonlar", report.strengths, "good")}
                {listBox("Zaif tomonlar", report.weaknesses, "bad")}
              </div>
              {listBox("Siz uchun tavsiyalar", report.recommendations, "plain")}
              <div>
                <p className="mb-3 text-body-sm font-semibold text-ink-900">{l("Har bir javob tahlili")}</p>
                <ol className="space-y-3">
                  {turns.map((t, i) => {
                    const a = report.answers.find((x) => x.index === i + 1);
                    return (
                      <li key={t.q.id} className="rounded-2xl border border-surface-border p-4">
                        <p className="text-body-sm font-semibold text-ink-900">
                          {i + 1}. {t.q.question[lang]}
                        </p>
                        <p className="mt-1 text-body-sm text-ink-600">
                          <span className="font-semibold">{l("Javobingiz")}:</span> {t.a}
                        </p>
                        {a && a.mistakes.length > 0 && (
                          <ul className="mt-2 list-disc space-y-1 pl-5 text-body-sm text-red-700 dark:text-red-300">
                            {a.mistakes.map((m) => (
                              <li key={m}>{m}</li>
                            ))}
                          </ul>
                        )}
                        {a?.better_answer && (
                          <p className="mt-2 rounded-xl bg-violet-50/70 px-3 py-2 text-body-sm text-ink-800 dark:bg-white/5">
                            <span className="font-semibold">{l("Yaxshiroq javob")}:</span> <SampleText text={a.better_answer} />
                          </p>
                        )}
                      </li>
                    );
                  })}
                </ol>
              </div>
            </>
          )}
          {!practiceId && (
            <div className="space-y-3">
              <p className="rounded-2xl bg-surface-tint px-4 py-3 text-body-sm text-ink-700">{l(aiNotice ?? "AI tahlili hozir mavjud emas.")}</p>
              <ol className="space-y-3">
                {turns.map((t, i) => (
                  <li key={t.q.id} className="rounded-2xl border border-surface-border p-4 text-body-sm">
                    <p className="font-semibold text-ink-900">
                      {i + 1}. {t.q.question[lang]}
                    </p>
                    <p className="mt-1 text-ink-600">
                      <span className="font-semibold">{l("Javobingiz")}:</span> {t.a}
                    </p>
                    {t.q.answer[lang] && (
                      <p className="mt-2 text-ink-800">
                        <span className="font-semibold">{l("Namuna javob")}:</span> <SampleText text={t.q.answer[lang]} />
                      </p>
                    )}
                  </li>
                ))}
              </ol>
            </div>
          )}
          <p className="text-center text-caption text-ink-500">
            {l("AI tahlili mashq uchun: konsullik qarori emas, viza berilishini kafolatlamaydi va rost-yolg'onni aniqlamaydi.")}
          </p>
          <InterviewBookLinks countryCode={countryCode} countryName={country.name[appLang]} />
          <div className="flex flex-col justify-center gap-2 sm:flex-row">
            <Button size="md" onClick={restart}>
              <RotateCcw size={16} /> {l("Qayta mashq qilish")}
            </Button>
            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-pill border border-surface-border px-6 py-3 text-body-sm font-semibold text-ink-700"
            >
              <Printer size={16} /> {l("Hisobotni chop etish")}
            </button>
          </div>
        </div>
      </DashboardShell>
    );
  }

  /* ---------------------------------------------------------- Session */
  const isFollowUp = question!.id.startsWith("fu-");

  return (
    <DashboardShell
      title="Suhbat mashqi"
      subtitle={l("{country} — {difficulty} daraja intervyu mashqi.", { country: countryName, difficulty: l(difficulty) })}
    >
      <div className="card mx-auto max-w-2xl rounded-[28px] p-6 sm:p-8">
        <div className="flex items-center justify-between gap-3 text-caption text-ink-400">
          <span className="rounded-pill bg-surface-tint px-3 py-1 font-semibold text-ink-700">
            {l("Savol {n} / {total}", { n: current + 1, total: questions.length })}
          </span>
          <span className="flex items-center gap-1.5">
            <Clock size={13} /> {mm}:{ss}
          </span>
        </div>
        <div className="mt-3 flex gap-1" aria-hidden="true">
          {questions.map((q, i) => (
            <span
              key={q.id}
              className={cn(
                "h-1.5 flex-1 rounded-full",
                i < current || (i === current && showFeedback)
                  ? "bg-gradient-to-r from-brand-500 to-violet-500"
                  : i === current
                    ? "bg-brand-200"
                    : "bg-surface-muted"
              )}
            />
          ))}
        </div>
        {aiNotice && current === 0 && !showFeedback && (
          <p className="mt-4 rounded-2xl bg-surface-tint px-4 py-3 text-caption text-ink-600">{l(aiNotice)}</p>
        )}

        <div className="mt-5 flex items-start gap-3">
          <span aria-hidden="true" className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-brand-500 to-violet-600 text-[20px] shadow-button">
            <UserRound size={20} strokeWidth={1.8} className="text-white" />
          </span>
          <div className="min-w-0 flex-1 rounded-2xl rounded-tl-md bg-surface-tint px-4 py-3">
            {isFollowUp && <p className="mb-1 text-caption font-semibold text-brand-700">{l("Aniqlashtiruvchi savol")}</p>}
            <p className="text-body font-medium text-ink-900">{question!.question[lang]}</p>
            <button
              type="button"
              onClick={() => void speakQuestion()}
              disabled={speaking}
              className="mt-2 inline-flex min-h-[36px] items-center gap-1.5 text-caption font-semibold text-brand-700 hover:text-brand-600 disabled:opacity-60"
            >
              {speaking ? <Loader2 size={13} className="animate-spin" /> : <Volume2 size={13} />} {l("Savolni tinglash")}
            </button>
          </div>
        </div>

        <div className="mt-4">
          <textarea
            rows={4}
            value={answer}
            onChange={(e) => setAnswer(e.target.value)}
            disabled={showFeedback}
            placeholder={l("Javobingizni shu yerga yozing...")}
            aria-label={l("Javobingiz")}
            className="w-full resize-none rounded-2xl border border-surface-border bg-surface px-4 py-3 text-body-sm text-ink-900 outline-none transition-colors placeholder:text-ink-400 focus:border-brand-400 disabled:opacity-60"
          />
          <p className="mt-1 text-right text-caption text-ink-400">
            {l("{n} so'z", { n: answer.trim() ? answer.trim().split(/\s+/).length : 0 })}
          </p>
        </div>
        {voiceError && (
          <p role="alert" className="mb-2 rounded-2xl bg-red-500/10 px-4 py-2 text-caption text-red-700 dark:text-red-300">
            {voiceError}
          </p>
        )}

        <div className="mt-2 flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => void toggleVoice()}
            disabled={!voiceSupported || showFeedback || transcribing}
            title={voiceSupported ? undefined : l("Brauzeringiz ovozli kiritishni qo'llab-quvvatlamaydi")}
            className={cn(
              "flex min-h-[44px] items-center gap-2 rounded-pill border px-4 py-2 text-body-sm font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50",
              recording ? "border-red-300 bg-red-500/10 text-red-600" : "border-surface-border text-ink-700 hover:bg-surface-tint"
            )}
          >
            {transcribing ? <Loader2 size={15} className="animate-spin" /> : recording ? <MicOff size={15} /> : <Mic size={15} />}
            {transcribing ? (
              l("Matnga aylantirilmoqda…")
            ) : recording ? (
              <>
                <Waveform /> {l("To'xtatish")}
              </>
            ) : voiceSupported ? (
              l("Ovozli javob")
            ) : (
              l("Ovozli javob mavjud emas")
            )}
          </button>

          {!showFeedback ? (
            <Button size="md" onClick={() => void submitAnswer()} disabled={analyzing || !answer.trim() || recording || transcribing}>
              {analyzing ? <Loader2 size={16} className="animate-spin" /> : <Send size={16} />}
              {analyzing ? l("AI tahlil qilmoqda…") : l("Javobni yuborish")}
            </Button>
          ) : (
            <Button size="md" onClick={nextQuestion}>
              {current >= questions.length - 1 ? l("Natijani ko'rish") : l("Keyingi savol")} <ArrowRight size={16} />
            </Button>
          )}
        </div>

        <AnimatePresence>
          {showFeedback && (
            <motion.div
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: "auto" }}
              exit={{ opacity: 0, height: 0 }}
              className="mt-6 space-y-4 overflow-hidden border-t border-surface-border pt-6"
            >
              {review ? (
                <>
                  <p className="text-body-sm font-semibold text-ink-900">{l("AI tahlili")}</p>
                  <ul className="space-y-2">
                    {/* Consistency needs earlier answers to compare with */}
                    {CRITERIA.filter((c) => c.key !== "consistency" || turnsSoFar(current).length > 0).map((c) => (
                      <li key={c.key} className="rounded-2xl bg-surface-tint px-4 py-3">
                        <p className="flex items-center justify-between gap-3 text-body-sm font-semibold text-ink-900">
                          {l(c.label)}
                          <span className="rounded-pill bg-brand-50 px-2.5 py-0.5 text-caption font-semibold tabular-nums text-brand-700">
                            {review[c.key].score} / 5
                          </span>
                        </p>
                        <p className="mt-1 text-body-sm text-ink-700">{review[c.key].reason}</p>
                      </li>
                    ))}
                  </ul>
                  {review.summary && <p className="text-body-sm text-ink-700">{review.summary}</p>}
                  {review.issues.length > 0 && (
                    <ul className="list-disc space-y-1 pl-5 text-body-sm text-red-700 dark:text-red-300">
                      {review.issues.map((x) => (
                        <li key={x}>{x}</li>
                      ))}
                    </ul>
                  )}
                  {review.improved_answer && (
                    <div className="rounded-2xl border border-violet-200 bg-violet-50/60 px-4 py-3 dark:border-white/10 dark:bg-white/5">
                      <p className="text-caption font-semibold text-violet-800 dark:text-violet-300">{l("Javobingizning yaxshiroq varianti")}</p>
                      <p className="mt-1 text-body-sm text-ink-800">
                        <SampleText text={review.improved_answer} />
                      </p>
                      <p className="mt-1 text-caption text-ink-500">{l("[qavs] ichidagi joylarga o'zingizning haqiqiy ma'lumotingizni yozing.")}</p>
                    </div>
                  )}
                  {review.follow_up && !isFollowUp && (
                    <p className="text-caption text-ink-600">{l("Javob to'liq bo'lmagani uchun keyingi savol — aniqlashtiruvchi savol.")}</p>
                  )}
                </>
              ) : (
                <>
                  {reviewError && (
                    <p role="alert" className="rounded-2xl bg-red-500/10 px-4 py-3 text-body-sm text-red-700 dark:text-red-300">
                      {reviewError}
                    </p>
                  )}
                  {question!.answer[lang] && (
                    <div className="rounded-2xl border border-violet-200 bg-violet-50/60 px-4 py-3 dark:border-white/10 dark:bg-white/5">
                      <p className="text-caption font-semibold text-violet-800 dark:text-violet-300">{l("Namuna javob")}</p>
                      <p className="mt-1 text-body-sm text-ink-800">
                        <SampleText text={question!.answer[lang]} />
                      </p>
                    </div>
                  )}
                </>
              )}
              <p className="text-caption text-ink-400">
                {l("Savollar konsullikning rasmiy savollari emas, javoblar viza yoki mamlakatga kirishni kafolatlamaydi. Namuna javoblarni o'z haqiqiy ma'lumotingizga moslashtiring.")}
              </p>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </DashboardShell>
  );
}
