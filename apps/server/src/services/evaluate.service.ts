import { fuzzy } from "fast-fuzzy";
import type {
  Diagnosis,
  Extraction,
  FieldScores,
  Hallucination,
  Medication,
  Tokens,
} from "@test-evals/shared";

/**
 * HEALOSBENCH evaluator.
 *
 * Design notes:
 *   - Each field uses a metric appropriate to its shape. The README is explicit that
 *     "exact match everything" is a fail; this file is the answer to that requirement.
 *   - Numbers in [0,1]. F1 fields decompose into precision/recall so the dashboard
 *     can show *how* something failed (over-extraction vs missing items).
 *   - Hallucination detection is a separate pass: it doesn't penalise the score (the
 *     primary metrics already do), but flags values that aren't grounded so the
 *     reviewer can see "this looked accurate but was made up".
 */

// -- Normalisation helpers ----------------------------------------------------

const PUNCT = /[.,;:!?'"()\[\]{}<>\\\/]/g;
const WS = /\s+/g;

export function normalizeText(s: string | null | undefined): string {
  if (!s) return "";
  return s.toLowerCase().replace(PUNCT, " ").replace(WS, " ").trim();
}

/** Token-set similarity in [0,1]. */
export function tokenSetRatio(a: string, b: string): number {
  const A = new Set(normalizeText(a).split(" ").filter(Boolean));
  const B = new Set(normalizeText(b).split(" ").filter(Boolean));
  if (A.size === 0 && B.size === 0) return 1;
  if (A.size === 0 || B.size === 0) return 0;
  let inter = 0;
  for (const t of A) if (B.has(t)) inter++;
  return (2 * inter) / (A.size + B.size);
}

/** Fuzzy similarity for short strings (med name, diagnosis description). */
export function fuzzySim(a: string, b: string): number {
  if (!a && !b) return 1;
  if (!a || !b) return 0;
  return fuzzy(normalizeText(a), normalizeText(b));
}

/**
 * Order matters: collapse "twice daily" / "three times daily" / "four times daily" FIRST
 * so the catch-all `\bdaily\b -> once daily` rule below doesn't double-rewrite them.
 *
 * The goal: any equivalent frequency (BID, twice daily, every 12 hours) → same canonical
 * string after normalisation, so set-F1 doesn't penalise harmless rephrasings.
 */
const FREQ_NORMAL: Array<[RegExp, string]> = [
  [/\bq6h\b|\bevery 6 hours?\b/i, "four times daily"],
  [/\bq8h\b|\bevery 8 hours?\b/i, "three times daily"],
  [/\bq12h\b|\bevery 12 hours?\b/i, "twice daily"],
  [/\bbid\b|\btwice a day\b/i, "twice daily"],
  [/\btid\b|\bthree times a day\b/i, "three times daily"],
  [/\bqid\b|\bfour times a day\b/i, "four times daily"],
  [/\bqhs\b|\bat bedtime\b|\bnightly\b/i, "at bedtime"],
  [/\bprn\b|\bas needed\b/i, "as needed"],
  [/\bq(\d+)h\b/i, "every $1 hours"],
  // Final catch-all — only after the multi-times-daily forms have been absorbed.
  [/\bqd\b|\bonce a day\b/i, "once daily"],
];

export function normalizeFrequency(f: string | null | undefined): string {
  if (!f) return "";
  let s = f.trim();
  for (const [re, repl] of FREQ_NORMAL) s = s.replace(re, repl);
  return normalizeText(s);
}

export function normalizeDose(d: string | null | undefined): string {
  if (!d) return "";
  return normalizeText(
    d
      .replace(/(\d)\s*mg/gi, "$1 mg")
      .replace(/(\d)\s*mcg/gi, "$1 mcg")
      .replace(/(\d)\s*g\b/gi, "$1 g")
      .replace(/(\d)\s*ml/gi, "$1 ml")
      .replace(/(\d)\s*units?/gi, "$1 units"),
  );
}

// -- Field scorers ------------------------------------------------------------

export function scoreChiefComplaint(pred: string, gold: string): number {
  const t = tokenSetRatio(pred, gold);
  const f = fuzzySim(pred, gold);
  // Average token-set with edit-distance fuzzy: token-set is robust to reordering,
  // edit-distance catches paraphrases that share a token but read differently.
  return (t + f) / 2;
}

export function scoreVitals(pred: Extraction["vitals"], gold: Extraction["vitals"]): number {
  const fields: Array<keyof Extraction["vitals"]> = ["bp", "hr", "temp_f", "spo2"];
  let total = 0;
  for (const f of fields) {
    const p = pred?.[f];
    const g = gold?.[f];
    if (g === null && p === null) {
      total += 1;
    } else if (g === null || p === null) {
      total += 0; // missed null vs value, or invented value
    } else if (f === "temp_f" && typeof p === "number" && typeof g === "number") {
      total += Math.abs(p - g) <= 0.2 ? 1 : 0;
    } else if (f === "bp" && typeof p === "string" && typeof g === "string") {
      total += p.replace(/\s/g, "") === g.replace(/\s/g, "") ? 1 : 0;
    } else {
      total += p === g ? 1 : 0;
    }
  }
  return total / fields.length;
}

const MED_NAME_THRESHOLD = 0.75;

export function medicationsMatch(a: Medication, b: Medication): boolean {
  if (fuzzySim(a.name, b.name) < MED_NAME_THRESHOLD) return false;
  // Dose AND frequency must agree (after normalisation) for a positive match.
  // If either side is null/empty, allow if both sides are null/empty for that sub-field.
  const da = normalizeDose(a.dose);
  const db_ = normalizeDose(b.dose);
  if ((da || db_) && da !== db_ && fuzzySim(da, db_) < 0.85) return false;
  const fa = normalizeFrequency(a.frequency);
  const fb = normalizeFrequency(b.frequency);
  if ((fa || fb) && fa !== fb && fuzzySim(fa, fb) < 0.8) return false;
  return true;
}

export interface PRF1 {
  precision: number;
  recall: number;
  f1: number;
}

function prf1(tp: number, fp: number, fn: number): PRF1 {
  const precision = tp + fp === 0 ? 1 : tp / (tp + fp);
  const recall = tp + fn === 0 ? 1 : tp / (tp + fn);
  const f1 = precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall);
  return { precision, recall, f1 };
}

export function scoreMedications(pred: Medication[], gold: Medication[]): PRF1 {
  // Greedy bipartite match: each gold can match at most one pred, picking the best name match.
  const usedPred = new Set<number>();
  let tp = 0;
  for (const g of gold) {
    let best = -1;
    let bestScore = -1;
    for (let i = 0; i < pred.length; i++) {
      if (usedPred.has(i)) continue;
      const score = fuzzySim(g.name, pred[i]!.name);
      if (score > bestScore) {
        bestScore = score;
        best = i;
      }
    }
    if (best >= 0 && medicationsMatch(g, pred[best]!)) {
      tp++;
      usedPred.add(best);
    }
  }
  const fp = pred.length - usedPred.size;
  const fn = gold.length - tp;
  return prf1(tp, fp, fn);
}

const DIAG_THRESHOLD = 0.7;

export interface DiagScore extends PRF1 {
  icd10_bonus: number;
}

export function scoreDiagnoses(pred: Diagnosis[], gold: Diagnosis[]): DiagScore {
  const usedPred = new Set<number>();
  let tp = 0;
  let icd10Hits = 0;
  let icd10Possible = 0;
  for (const g of gold) {
    let best = -1;
    let bestScore = -1;
    for (let i = 0; i < pred.length; i++) {
      if (usedPred.has(i)) continue;
      const s = fuzzySim(g.description, pred[i]!.description);
      if (s > bestScore) {
        bestScore = s;
        best = i;
      }
    }
    if (best >= 0 && bestScore >= DIAG_THRESHOLD) {
      tp++;
      usedPred.add(best);
      if (g.icd10) {
        icd10Possible++;
        if (pred[best]!.icd10 && pred[best]!.icd10!.toUpperCase() === g.icd10.toUpperCase()) {
          icd10Hits++;
        }
      }
    }
  }
  const fp = pred.length - usedPred.size;
  const fn = gold.length - tp;
  return {
    ...prf1(tp, fp, fn),
    icd10_bonus: icd10Possible === 0 ? 0 : icd10Hits / icd10Possible,
  };
}

const PLAN_THRESHOLD = 0.6;

export function scorePlan(pred: string[], gold: string[]): PRF1 {
  const usedPred = new Set<number>();
  let tp = 0;
  for (const g of gold) {
    let best = -1;
    let bestScore = -1;
    for (let i = 0; i < pred.length; i++) {
      if (usedPred.has(i)) continue;
      const s = Math.max(tokenSetRatio(g, pred[i]!), fuzzySim(g, pred[i]!));
      if (s > bestScore) {
        bestScore = s;
        best = i;
      }
    }
    if (best >= 0 && bestScore >= PLAN_THRESHOLD) {
      tp++;
      usedPred.add(best);
    }
  }
  const fp = pred.length - usedPred.size;
  const fn = gold.length - tp;
  return prf1(tp, fp, fn);
}

export function scoreFollowUp(
  pred: Extraction["follow_up"],
  gold: Extraction["follow_up"],
): number {
  // Two halves: interval_days exact match, reason fuzzy.
  let intervalScore: number;
  if (pred.interval_days === null && gold.interval_days === null) intervalScore = 1;
  else if (pred.interval_days === null || gold.interval_days === null) intervalScore = 0;
  else intervalScore = pred.interval_days === gold.interval_days ? 1 : 0;
  let reasonScore: number;
  if (!pred.reason && !gold.reason) reasonScore = 1;
  else if (!pred.reason || !gold.reason) reasonScore = 0;
  else reasonScore = fuzzySim(pred.reason, gold.reason);
  return (intervalScore + reasonScore) / 2;
}

// -- Top-level scoring + grounding -------------------------------------------

export function scoreCase(pred: Extraction, gold: Extraction): FieldScores {
  const cc = scoreChiefComplaint(pred.chief_complaint, gold.chief_complaint);
  const v = scoreVitals(pred.vitals, gold.vitals);
  const meds = scoreMedications(pred.medications, gold.medications);
  const diags = scoreDiagnoses(pred.diagnoses, gold.diagnoses);
  const plan = scorePlan(pred.plan, gold.plan);
  const fu = scoreFollowUp(pred.follow_up, gold.follow_up);
  const meanF1 = (cc + v + meds.f1 + diags.f1 + plan.f1 + fu) / 6;
  return {
    chief_complaint: cc,
    vitals: v,
    medications: meds,
    diagnoses: diags,
    plan: plan,
    follow_up: fu,
    meanF1,
  };
}

// -- Hallucination detection -------------------------------------------------

const HALLUCINATION_FUZZY_THRESHOLD = 0.78;

/**
 * A predicted value is "grounded" if its normalised form is a substring of the normalised
 * transcript, OR a fuzzy match against a sliding window of the transcript clears the threshold.
 *
 * This is intentionally simple. False positives (grounded values flagged as hallucinated)
 * are tolerable because the dashboard shows the value next to the transcript so a human can
 * dismiss them. False negatives (real hallucinations slipping through) are worse — so the
 * fuzzy threshold is reasonably loose.
 */
export function isGrounded(value: string, transcript: string): boolean {
  const v = normalizeText(value);
  if (!v) return true;
  const t = normalizeText(transcript);
  if (!t) return false;
  if (t.includes(v)) return true;
  // Sliding window — check chunks around the value's length for fuzzy match.
  const len = v.length;
  const window = Math.max(len, 12);
  const step = Math.max(1, Math.floor(window / 2));
  for (let i = 0; i <= t.length - 1; i += step) {
    const slice = t.slice(i, i + window + 8);
    if (fuzzy(v, slice) >= HALLUCINATION_FUZZY_THRESHOLD) return true;
  }
  return false;
}

export function detectHallucinations(pred: Extraction, transcript: string): Hallucination[] {
  const out: Hallucination[] = [];

  // Vitals: any non-null vital must have its number in the transcript.
  const v = pred.vitals;
  if (v.bp) {
    // BP is often spoken as "128 over 82" rather than "128/82" — accept either.
    const slashForm = v.bp;
    const overForm = v.bp.replace("/", " over ");
    if (!isGrounded(slashForm, transcript) && !isGrounded(overForm, transcript)) {
      out.push({ path: "vitals.bp", value: v.bp, reason: "not in transcript" });
    }
  }
  if (v.hr !== null && v.hr !== undefined && !isGrounded(String(v.hr), transcript)) {
    out.push({ path: "vitals.hr", value: String(v.hr), reason: "not in transcript" });
  }
  if (v.spo2 !== null && v.spo2 !== undefined && !isGrounded(String(v.spo2), transcript)) {
    out.push({ path: "vitals.spo2", value: String(v.spo2), reason: "not in transcript" });
  }
  if (v.temp_f !== null && v.temp_f !== undefined) {
    // Allow either the F number, or a Celsius value that converts to it (within 0.3°F).
    const fStr = String(v.temp_f);
    let grounded = isGrounded(fStr, transcript);
    if (!grounded) {
      // Try Celsius: C = (F-32) * 5/9
      const c = (v.temp_f - 32) * (5 / 9);
      if (isGrounded(c.toFixed(1), transcript) || isGrounded(Math.round(c).toString(), transcript)) {
        grounded = true;
      }
    }
    if (!grounded) {
      out.push({ path: "vitals.temp_f", value: fStr, reason: "not in transcript" });
    }
  }

  // Medications: name + dose grounded.
  pred.medications.forEach((m, idx) => {
    if (!isGrounded(m.name, transcript)) {
      out.push({ path: `medications[${idx}].name`, value: m.name, reason: "med name not in transcript" });
    }
    if (m.dose && !isGrounded(m.dose, transcript)) {
      out.push({ path: `medications[${idx}].dose`, value: m.dose, reason: "dose not in transcript" });
    }
  });

  // Diagnoses: description grounded (fuzzy is fine — clinical paraphrasing).
  pred.diagnoses.forEach((d, idx) => {
    if (!isGrounded(d.description, transcript)) {
      out.push({
        path: `diagnoses[${idx}].description`,
        value: d.description,
        reason: "diagnosis not supported by transcript",
      });
    }
  });

  return out;
}

// -- Aggregation across cases ------------------------------------------------

export interface CaseEvaluation {
  transcriptId: string;
  scores: FieldScores;
  hallucinations: Hallucination[];
  schemaValid: boolean;
}

export interface AggregateScores {
  meanF1: number;
  fields: {
    chief_complaint: number;
    vitals: number;
    medications: number;
    diagnoses: number;
    plan: number;
    follow_up: number;
  };
  schemaInvalidRate: number;
  hallucinationRate: number;
  cases: number;
}

export function aggregate(evals: CaseEvaluation[]): AggregateScores {
  if (evals.length === 0) {
    return {
      meanF1: 0,
      fields: { chief_complaint: 0, vitals: 0, medications: 0, diagnoses: 0, plan: 0, follow_up: 0 },
      schemaInvalidRate: 0,
      hallucinationRate: 0,
      cases: 0,
    };
  }
  const valid = evals.filter((e) => e.schemaValid);
  const n = valid.length || 1;
  const sum = valid.reduce(
    (acc, e) => {
      acc.cc += e.scores.chief_complaint;
      acc.v += e.scores.vitals;
      acc.m += e.scores.medications.f1;
      acc.d += e.scores.diagnoses.f1;
      acc.p += e.scores.plan.f1;
      acc.f += e.scores.follow_up;
      return acc;
    },
    { cc: 0, v: 0, m: 0, d: 0, p: 0, f: 0 },
  );
  const cc = sum.cc / n;
  const v = sum.v / n;
  const m = sum.m / n;
  const d = sum.d / n;
  const p = sum.p / n;
  const f = sum.f / n;
  return {
    meanF1: (cc + v + m + d + p + f) / 6,
    fields: { chief_complaint: cc, vitals: v, medications: m, diagnoses: d, plan: p, follow_up: f },
    schemaInvalidRate: (evals.length - valid.length) / evals.length,
    hallucinationRate:
      evals.reduce((s, e) => s + (e.hallucinations.length > 0 ? 1 : 0), 0) / evals.length,
    cases: evals.length,
  };
}

export function sumTokens(...ts: Tokens[]): Tokens {
  return ts.reduce(
    (a, b) => ({
      input: a.input + b.input,
      output: a.output + b.output,
      cache_read: a.cache_read + b.cache_read,
      cache_write: a.cache_write + b.cache_write,
    }),
    { input: 0, output: 0, cache_read: 0, cache_write: 0 },
  );
}
