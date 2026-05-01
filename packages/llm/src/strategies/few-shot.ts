import type { PromptStrategy } from "./index";
import { CLINICAL_STYLE_GUIDE } from "./style-guide";

const SYSTEM = `You are a clinical information extractor. Given a doctor-patient transcript, you call the \`record_clinical_extraction\` tool exactly once with the structured fields.

${CLINICAL_STYLE_GUIDE}

FEW-SHOT INSTRUCTION:
You will see two worked examples below. Mimic their level of detail, unit handling, and field discipline. Do not produce any prose outside the tool call.`;

/**
 * Two carefully chosen exemplars — one short visit (URI / common cold), one chronic-disease
 * follow-up (T2DM med adjustment) — to span the field-coverage cases without exploding the
 * prompt size. These are NOT drawn from the eval set; they are hand-written analogues so we
 * don't bias evaluation on the 50 cases.
 */
const FEW_SHOTS = [
  {
    transcript: `Doctor: Good morning, what brings you in today?
Patient: I've had a sore throat and runny nose for about three days. Some cough at night.
Doctor: Any fever?
Patient: I felt warm yesterday but didn't measure it. Today my temperature was 99.6.
Doctor: Vitals — BP 118 over 76, heart rate 78, oxygen 98 percent. Throat is mildly red, no exudate. I'd treat this as a viral upper respiratory infection. Plenty of fluids, acetaminophen 500 mg every six hours as needed for fever or aches, and salt-water gargles. Come back in a week if you're not better.`,
    gold: {
      chief_complaint: "Sore throat and runny nose with cough for 3 days",
      vitals: { bp: "118/76", hr: 78, temp_f: 99.6, spo2: 98 },
      medications: [
        { name: "Acetaminophen", dose: "500 mg", frequency: "every 6 hours as needed", route: "PO" },
      ],
      diagnoses: [{ description: "Viral upper respiratory infection", icd10: "J06.9" }],
      plan: ["Increase fluid intake", "Salt-water gargles", "Acetaminophen 500 mg q6h PRN"],
      follow_up: { interval_days: 7, reason: "Re-evaluate if symptoms persist" },
    },
  },
  {
    transcript: `Doctor: Mr. Patel, your A1c came back at 8.4 — up from 7.6 three months ago. How have you been with metformin?
Patient: I take 500 mg twice a day but I've been forgetting the evening dose.
Doctor: Let's bump the morning dose to 1000 mg and keep 500 in the evening. I'm also adding empagliflozin 10 mg once daily. BP today 138 over 84, heart rate 82, no fever, sat is 97. Continue lisinopril 20 mg daily. We'll recheck A1c and basic metabolic panel in three months.`,
    gold: {
      chief_complaint: "Type 2 diabetes follow-up with worsening A1c",
      vitals: { bp: "138/84", hr: 82, temp_f: null, spo2: 97 },
      medications: [
        { name: "Metformin", dose: "1000 mg AM / 500 mg PM", frequency: "twice daily", route: "PO" },
        { name: "Empagliflozin", dose: "10 mg", frequency: "once daily", route: "PO" },
        { name: "Lisinopril", dose: "20 mg", frequency: "once daily", route: "PO" },
      ],
      diagnoses: [
        { description: "Type 2 diabetes mellitus, uncontrolled", icd10: "E11.65" },
        { description: "Essential hypertension", icd10: "I10" },
      ],
      plan: [
        "Increase metformin AM dose to 1000 mg",
        "Start empagliflozin 10 mg daily",
        "Continue lisinopril 20 mg daily",
        "Recheck A1c and BMP in 3 months",
      ],
      follow_up: { interval_days: 90, reason: "A1c and BMP recheck" },
    },
  },
];

export const fewShot: PromptStrategy = {
  name: "few_shot",
  system: SYSTEM,
  fewShots: FEW_SHOTS,
  userMessage: (transcript: string) =>
    `Extract the clinical information from the transcript below, in the same style as the examples.\n\n<transcript>\n${transcript}\n</transcript>`,
};
