import { z } from "zod";

/**
 * Source of truth for the extraction shape.
 *
 * The README says we may NOT modify data/schema.json (the JSON Schema), so this Zod schema
 * is intentionally a faithful TS-side mirror — used for parsing predictions in the dashboard
 * and as a single import for tools that don't want to load the JSON file.
 */
export const VitalsSchema = z.object({
  bp: z.string().regex(/^\d{2,3}\/\d{2,3}$/).nullable(),
  hr: z.number().int().min(20).max(250).nullable(),
  temp_f: z.number().min(90).max(110).nullable(),
  spo2: z.number().int().min(50).max(100).nullable(),
});

export const MedicationSchema = z.object({
  name: z.string().min(1),
  dose: z.string().nullable(),
  frequency: z.string().nullable(),
  route: z.string().nullable(),
});

export const DiagnosisSchema = z.object({
  description: z.string().min(1),
  icd10: z.string().regex(/^[A-Z][0-9]{2}(\.[0-9A-Z]{1,4})?$/).optional(),
});

export const FollowUpSchema = z.object({
  interval_days: z.number().int().min(0).max(730).nullable(),
  reason: z.string().nullable(),
});

export const ExtractionSchema = z.object({
  chief_complaint: z.string().min(1),
  vitals: VitalsSchema,
  medications: z.array(MedicationSchema),
  diagnoses: z.array(DiagnosisSchema),
  plan: z.array(z.string().min(1)),
  follow_up: FollowUpSchema,
});

export type Extraction = z.infer<typeof ExtractionSchema>;
export type Medication = z.infer<typeof MedicationSchema>;
export type Diagnosis = z.infer<typeof DiagnosisSchema>;

export const STRATEGIES = ["zero_shot", "few_shot", "cot"] as const;
export type Strategy = (typeof STRATEGIES)[number];

export const DEFAULT_MODEL = "claude-haiku-4-5-20251001";
