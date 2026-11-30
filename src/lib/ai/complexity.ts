/**
 * Which model a text question needs. Complex: visa refusals and appeals,
 * bans, overstays and legal trouble, long multi-part questions — the strong
 * model. Everything else: the cheap model. Keyword rules in uz/ru/en, no
 * paid call to decide. No runtime "@/" imports: Node runs the tests directly.
 */

export type Complexity = "simple" | "complex";

// Word starts (so "bank" never matches "ban", "parad" never matches "rad")
const COMPLEX = new RegExp(
  [
    // uz
    "rad (etil|javob|qilin)", "radd", "apellyatsiya", "shikoyat", "deport", "taqiq", "qora ro'?yxat", "muddatidan oshib", "noqonuniy", "sudlangan", "jinoyat",
    // ru
    "отказ", "апелляц", "обжалов", "депорт", "запрет", "ч[её]рн(ый|ом) спис", "просроч", "нелегал", "судим", "уголов",
    // en
    "refus", "denied", "denial", "reject", "appeal", "214\\(b\\)", "deport", "banned", "entry ban", "blacklist", "overstay", "illegal", "criminal", "convict",
  ]
    .map((k) => `(?<![\\p{L}])${k}`)
    .join("|"),
  "iu"
);

export function classifyQuestion(question: string): Complexity {
  const q = question.toLowerCase().replace(/[‘’ʻʼ`]/g, "'");
  if (q.length > 500) return "complex";
  if ((q.match(/\?/g) ?? []).length >= 3) return "complex";
  return COMPLEX.test(q) ? "complex" : "simple";
}
