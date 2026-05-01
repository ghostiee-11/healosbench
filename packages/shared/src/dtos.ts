import { z } from "zod";
import { STRATEGIES } from "./schema";

export const TokensSchema = z.object({
  input: z.number().int().nonnegative(),
  output: z.number().int().nonnegative(),
  cache_read: z.number().int().nonnegative().default(0),
  cache_write: z.number().int().nonnegative().default(0),
});
export type Tokens = z.infer<typeof TokensSchema>;

export const StartRunRequest = z.object({
  strategy: z.enum(STRATEGIES),
  model: z.string().default("claude-haiku-4-5-20251001"),
  promptVersion: z.string().default("v1"),
  datasetFilter: z
    .object({
      only: z.array(z.string()).optional(),
      limit: z.number().int().positive().optional(),
    })
    .optional(),
  notes: z.string().optional(),
  force: z.boolean().default(false),
});
export type StartRunRequest = z.infer<typeof StartRunRequest>;

/** Per-field score on a single case. All values in [0,1]. */
export interface FieldScores {
  chief_complaint: number;
  vitals: number;
  medications: { precision: number; recall: number; f1: number };
  diagnoses: { precision: number; recall: number; f1: number; icd10_bonus: number };
  plan: { precision: number; recall: number; f1: number };
  follow_up: number;
  meanF1: number;
}

export interface Hallucination {
  path: string;
  value: string;
  reason: string;
}

export interface RunAggregate {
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

export interface RunTotals {
  tokens: Tokens;
  costUsd: number;
  wallTimeMs: number;
  cacheHitRate: number; // cache_read / (cache_read + input)
}

/** SSE event payload as the runner streams progress. */
export type RunEvent =
  | { type: "case.started"; transcriptId: string }
  | {
      type: "case.completed";
      transcriptId: string;
      meanF1: number;
      schemaValid: boolean;
      attempts: number;
    }
  | { type: "case.failed"; transcriptId: string; error: string }
  | { type: "run.completed"; runId: string };
