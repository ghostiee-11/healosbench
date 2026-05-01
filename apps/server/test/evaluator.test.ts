import { describe, expect, test } from "bun:test";
import {
  scoreCase,
  scoreMedications,
  medicationsMatch,
  scoreVitals,
  scorePlan,
  scoreFollowUp,
  detectHallucinations,
  isGrounded,
  normalizeFrequency,
  normalizeDose,
  aggregate,
} from "../src/services/evaluate.service";

describe("evaluator: medication matching with normalisation", () => {
  test("BID matches twice daily; mg formats normalise", () => {
    const a = { name: "Lisinopril", dose: "10 mg", frequency: "BID", route: "PO" };
    const b = { name: "Lisinopril", dose: "10mg", frequency: "twice daily", route: "PO" };
    expect(medicationsMatch(a, b)).toBe(true);
  });

  test("frequency normaliser: q6h, every 6 hours, four times daily are equivalent", () => {
    // The pipeline collapses these forms onto the same canonical phrase so set-F1 matching
    // doesn't penalise stylistic differences.
    const a = normalizeFrequency("q6h");
    const b = normalizeFrequency("every 6 hours");
    const c = normalizeFrequency("four times daily");
    expect(a).toBe(b);
    expect(b).toBe(c);
  });

  test("dose normaliser: '500mg' and '500 mg' compare equal", () => {
    expect(normalizeDose("500mg")).toBe(normalizeDose("500 mg"));
  });

  test("name fuzziness: typo'd brand name still matches", () => {
    const a = { name: "Acetaminophen", dose: "500 mg", frequency: "q6h", route: "PO" };
    const b = { name: "Acetaminophen ", dose: "500mg", frequency: "every 6 hours", route: "PO" };
    expect(medicationsMatch(a, b)).toBe(true);
  });

  test("dose mismatch fails the match", () => {
    const a = { name: "Metformin", dose: "500 mg", frequency: "BID", route: "PO" };
    const b = { name: "Metformin", dose: "1000 mg", frequency: "BID", route: "PO" };
    expect(medicationsMatch(a, b)).toBe(false);
  });
});

describe("evaluator: set F1 correctness", () => {
  test("perfect set match -> precision 1, recall 1, f1 1", () => {
    const meds = [
      { name: "Metformin", dose: "500 mg", frequency: "BID", route: "PO" },
      { name: "Lisinopril", dose: "10 mg", frequency: "QD", route: "PO" },
    ];
    const r = scoreMedications(meds, meds);
    expect(r.precision).toBe(1);
    expect(r.recall).toBe(1);
    expect(r.f1).toBe(1);
  });

  test("over-extracts one med -> precision drops, recall stays 1", () => {
    const gold = [{ name: "Metformin", dose: "500 mg", frequency: "BID", route: "PO" }];
    const pred = [
      { name: "Metformin", dose: "500 mg", frequency: "BID", route: "PO" },
      { name: "Aspirin", dose: "81 mg", frequency: "QD", route: "PO" },
    ];
    const r = scoreMedications(pred, gold);
    expect(r.recall).toBe(1);
    expect(r.precision).toBeCloseTo(0.5, 5);
    expect(r.f1).toBeCloseTo(2 / 3, 5);
  });

  test("misses one med -> recall drops, precision stays 1", () => {
    const gold = [
      { name: "Metformin", dose: "500 mg", frequency: "BID", route: "PO" },
      { name: "Lisinopril", dose: "10 mg", frequency: "QD", route: "PO" },
    ];
    const pred = [{ name: "Metformin", dose: "500 mg", frequency: "BID", route: "PO" }];
    const r = scoreMedications(pred, gold);
    expect(r.precision).toBe(1);
    expect(r.recall).toBe(0.5);
    expect(r.f1).toBeCloseTo(2 / 3, 5);
  });
});

describe("evaluator: vitals scoring with tolerance", () => {
  test("temperature within 0.2°F counts as match", () => {
    const pred = { bp: "120/80", hr: 70, temp_f: 98.7, spo2: 98 };
    const gold = { bp: "120/80", hr: 70, temp_f: 98.6, spo2: 98 };
    expect(scoreVitals(pred, gold)).toBe(1);
  });

  test("temperature 0.3°F off fails that field, others fine -> 3/4", () => {
    const pred = { bp: "120/80", hr: 70, temp_f: 99.0, spo2: 98 };
    const gold = { bp: "120/80", hr: 70, temp_f: 98.6, spo2: 98 };
    expect(scoreVitals(pred, gold)).toBeCloseTo(0.75, 5);
  });

  test("inventing a vital that gold says is null fails", () => {
    const pred = { bp: "120/80", hr: 70, temp_f: 98.6, spo2: 98 };
    const gold = { bp: null, hr: 70, temp_f: 98.6, spo2: 98 };
    expect(scoreVitals(pred, gold)).toBe(0.75);
  });
});

describe("evaluator: plan F1", () => {
  test("plan items match fuzzily", () => {
    const gold = ["Increase metformin AM dose to 1000 mg", "Continue lisinopril 20 mg daily"];
    const pred = ["Bump metformin morning dose to 1000mg", "Continue lisinopril 20mg daily"];
    const r = scorePlan(pred, gold);
    expect(r.f1).toBeGreaterThan(0.6);
  });
});

describe("evaluator: follow-up scoring", () => {
  test("interval matches and reason fuzzy matches -> ~1", () => {
    const r = scoreFollowUp(
      { interval_days: 90, reason: "A1c and BMP recheck" },
      { interval_days: 90, reason: "Recheck A1c and metabolic panel" },
    );
    expect(r).toBeGreaterThan(0.7);
  });
  test("wrong interval -> at most 0.5", () => {
    const r = scoreFollowUp(
      { interval_days: 7, reason: "x" },
      { interval_days: 14, reason: "x" },
    );
    expect(r).toBe(0.5);
  });
});

describe("hallucination detector", () => {
  const transcript = `Doctor: Vitals — BP 128 over 82, heart rate 78, oxygen 98 percent. I'd treat this as viral upper respiratory infection. Acetaminophen 500 mg every 6 hours. Come back in a week.`;

  test("positive: invented vital flagged", () => {
    const pred = {
      chief_complaint: "URI",
      vitals: { bp: "128/82", hr: 78, temp_f: 102.4, spo2: 98 }, // temp_f invented
      medications: [{ name: "Acetaminophen", dose: "500 mg", frequency: "q6h", route: "PO" }],
      diagnoses: [{ description: "Viral upper respiratory infection" }],
      plan: [],
      follow_up: { interval_days: 7, reason: null },
    };
    const h = detectHallucinations(pred, transcript);
    expect(h.find((x) => x.path === "vitals.temp_f")).toBeDefined();
  });

  test("negative: grounded values not flagged", () => {
    const pred = {
      chief_complaint: "URI",
      vitals: { bp: "128/82", hr: 78, temp_f: null, spo2: 98 },
      medications: [{ name: "Acetaminophen", dose: "500 mg", frequency: "q6h", route: "PO" }],
      diagnoses: [{ description: "Viral upper respiratory infection" }],
      plan: [],
      follow_up: { interval_days: 7, reason: null },
    };
    const h = detectHallucinations(pred, transcript);
    // BP, HR, SpO2 all grounded; med name and dose grounded; diagnosis grounded fuzzily.
    expect(h.length).toBe(0);
  });

  test("isGrounded handles fuzzy matches around the value", () => {
    expect(isGrounded("metformin", "Patient is on metaformin 500 mg")).toBe(true);
    expect(isGrounded("amoxicillin", "We discussed acetaminophen for the fever")).toBe(false);
  });
});

describe("aggregate over multiple cases", () => {
  test("schema-invalid case is excluded from numerator but counted in invalid rate", () => {
    const evals = [
      {
        transcriptId: "case_001",
        scores: {
          chief_complaint: 1,
          vitals: 1,
          medications: { precision: 1, recall: 1, f1: 1 },
          diagnoses: { precision: 1, recall: 1, f1: 1, icd10_bonus: 1 },
          plan: { precision: 1, recall: 1, f1: 1 },
          follow_up: 1,
          meanF1: 1,
        },
        hallucinations: [],
        schemaValid: true,
      },
      {
        transcriptId: "case_002",
        scores: {
          chief_complaint: 0,
          vitals: 0,
          medications: { precision: 0, recall: 0, f1: 0 },
          diagnoses: { precision: 0, recall: 0, f1: 0, icd10_bonus: 0 },
          plan: { precision: 0, recall: 0, f1: 0 },
          follow_up: 0,
          meanF1: 0,
        },
        hallucinations: [],
        schemaValid: false,
      },
    ];
    const a = aggregate(evals);
    expect(a.schemaInvalidRate).toBe(0.5);
    expect(a.meanF1).toBe(1); // valid case averaged
    expect(a.cases).toBe(2);
  });
});

describe("scoreCase end-to-end on a simple synthetic", () => {
  test("perfect prediction yields meanF1 = 1", () => {
    const gold = {
      chief_complaint: "Cough and sore throat for 3 days",
      vitals: { bp: "118/76", hr: 78, temp_f: 99.6, spo2: 98 },
      medications: [
        { name: "Acetaminophen", dose: "500 mg", frequency: "q6h", route: "PO" },
      ],
      diagnoses: [{ description: "Viral upper respiratory infection", icd10: "J06.9" }],
      plan: ["Salt-water gargles", "Increase fluids"],
      follow_up: { interval_days: 7, reason: "Re-evaluate" },
    };
    const r = scoreCase(gold, gold);
    expect(r.meanF1).toBe(1);
  });
});
