import { nanoid } from "nanoid";
import { eq, and } from "drizzle-orm";
import { db } from "@test-evals/db";
import { run, caseResult, attempt, promptVersion } from "@test-evals/db/schema/eval";
import { extractTool, getStrategy, promptHash as computePromptHash } from "@test-evals/llm";
import type { Strategy, RunEvent, Tokens } from "@test-evals/shared";
import { computeCost } from "@test-evals/shared";
import { loadCases } from "../lib/dataset";
import { extractCase } from "./extract.service";
import {
  scoreCase,
  detectHallucinations,
  aggregate,
  sumTokens,
  type CaseEvaluation,
} from "./evaluate.service";
import { Semaphore } from "../lib/semaphore";
import { publish } from "../lib/event-bus";

const CONCURRENCY = 5;

export interface StartRunInput {
  strategy: Strategy;
  model: string;
  promptVersion?: string;
  datasetFilter?: { only?: string[]; limit?: number };
  notes?: string;
  /** Skip the per-case extraction cache. */
  force?: boolean;
}

/** Persist the prompt content the first time we see this hash so we can diff later. */
async function ensurePromptVersion(strategy: Strategy, hash: string) {
  const existing = await db.query.promptVersion.findFirst({
    where: eq(promptVersion.hash, hash),
  });
  if (existing) return;
  const s = getStrategy(strategy);
  await db
    .insert(promptVersion)
    .values({
      hash,
      strategy,
      system: s.system,
      fewShots: s.fewShots,
      toolSchema: extractTool.input_schema,
    })
    .onConflictDoNothing();
}

/** Create the run row + per-case rows up-front so we can resume cleanly. */
export async function createRun(input: StartRunInput): Promise<string> {
  const s = getStrategy(input.strategy);
  const hash = computePromptHash({
    system: s.system,
    fewShots: s.fewShots,
    toolSchema: extractTool.input_schema,
  });
  await ensurePromptVersion(input.strategy, hash);

  const cases = loadCases(input.datasetFilter);
  const runId = nanoid();
  await db.insert(run).values({
    id: runId,
    strategy: input.strategy,
    model: input.model,
    promptHash: hash,
    promptVersion: input.promptVersion ?? "v1",
    datasetFilter: input.datasetFilter ?? null,
    status: "pending",
    notes: input.notes ?? null,
  });
  await db.insert(caseResult).values(
    cases.map((c) => ({
      id: nanoid(),
      runId,
      transcriptId: c.id,
      status: "pending" as const,
    })),
  );
  return runId;
}

/**
 * Resumable execution.
 *   - Pulls all `pending`/`failed` case rows for this run and re-runs them.
 *   - `completed` cases are left alone.
 *   - The per-case extraction cache means even a "force-resume" of completed cases is cheap.
 *
 * If the process is killed mid-run, restarting and calling `executeRun(runId)` continues
 * from the last completed case. The Run row's `status` is set to `running` while in flight.
 */
export async function executeRun(
  runId: string,
  opts: { force?: boolean } = {},
): Promise<void> {
  const r = await db.query.run.findFirst({ where: eq(run.id, runId) });
  if (!r) throw new Error(`Run ${runId} not found`);

  await db
    .update(run)
    .set({ status: "running", startedAt: r.startedAt ?? new Date() })
    .where(eq(run.id, runId));

  const todo = await db.query.caseResult.findMany({
    where: and(eq(caseResult.runId, runId)),
  });
  const pending = todo.filter((c) => c.status !== "completed");

  const sem = new Semaphore(CONCURRENCY);
  const t0 = Date.now();

  const cases = loadCases();
  const byId = new Map(cases.map((c) => [c.id, c]));

  await Promise.all(
    pending.map(async (cr) => {
      const release = await sem.acquire();
      try {
        const datasetCase = byId.get(cr.transcriptId);
        if (!datasetCase) throw new Error(`Transcript ${cr.transcriptId} missing from dataset`);
        await db
          .update(caseResult)
          .set({ status: "in_progress", startedAt: new Date() })
          .where(eq(caseResult.id, cr.id));
        publish(runId, { type: "case.started", transcriptId: cr.transcriptId });

        const result = await extractCase({
          strategy: r.strategy as Strategy,
          model: r.model,
          transcriptId: cr.transcriptId,
          transcript: datasetCase.transcript,
          force: opts.force,
          onAttempt: async (a) => {
            await db.insert(attempt).values({
              id: nanoid(),
              caseResultId: cr.id,
              attemptNum: a.attemptNum,
              request: a.request as object,
              response: a.response as object,
              parsed: a.parsed as object,
              schemaErrors: a.schemaErrors,
              tokens: a.tokens,
              costUsd: a.costUsd,
              latencyMs: a.latencyMs,
            });
          },
        });

        let scores: ReturnType<typeof scoreCase> | null = null;
        let hallucinations: ReturnType<typeof detectHallucinations> = [];
        if (result.schemaValid && result.prediction) {
          scores = scoreCase(
            result.prediction as Parameters<typeof scoreCase>[0],
            datasetCase.gold as Parameters<typeof scoreCase>[1],
          );
          hallucinations = detectHallucinations(
            result.prediction as Parameters<typeof detectHallucinations>[0],
            datasetCase.transcript,
          );
        }

        await db
          .update(caseResult)
          .set({
            status: "completed",
            prediction: result.prediction as object | null,
            schemaValid: result.schemaValid,
            attempts: result.attempts,
            scores: scores as unknown as object | null,
            hallucinations,
            tokens: result.tokens,
            costUsd: result.costUsd,
            wallTimeMs: result.wallTimeMs,
            finishedAt: new Date(),
          })
          .where(eq(caseResult.id, cr.id));

        publish(runId, {
          type: "case.completed",
          transcriptId: cr.transcriptId,
          meanF1: scores?.meanF1 ?? 0,
          schemaValid: result.schemaValid,
          attempts: result.attempts,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        await db
          .update(caseResult)
          .set({ status: "failed", error: msg, finishedAt: new Date() })
          .where(eq(caseResult.id, cr.id));
        publish(runId, { type: "case.failed", transcriptId: cr.transcriptId, error: msg });
      } finally {
        release();
      }
    }),
  );

  // Aggregate everything (including previously-completed rows for resumed runs).
  const all = await db.query.caseResult.findMany({ where: eq(caseResult.runId, runId) });
  const evals: CaseEvaluation[] = all
    .filter((c) => c.status === "completed")
    .map((c) => ({
      transcriptId: c.transcriptId,
      scores: (c.scores as CaseEvaluation["scores"]) ?? {
        chief_complaint: 0,
        vitals: 0,
        medications: { precision: 0, recall: 0, f1: 0 },
        diagnoses: { precision: 0, recall: 0, f1: 0, icd10_bonus: 0 },
        plan: { precision: 0, recall: 0, f1: 0 },
        follow_up: 0,
        meanF1: 0,
      },
      hallucinations: (c.hallucinations as CaseEvaluation["hallucinations"]) ?? [],
      schemaValid: !!c.schemaValid,
    }));

  const agg = aggregate(evals);
  const totalTokens = sumTokens(
    ...all.map((c) => (c.tokens as Tokens) ?? { input: 0, output: 0, cache_read: 0, cache_write: 0 }),
  );
  const totalCost = all.reduce((s, c) => s + (c.costUsd ?? 0), 0);
  const wallTime = Date.now() - t0;
  const cacheHitRate =
    totalTokens.cache_read + totalTokens.input === 0
      ? 0
      : totalTokens.cache_read / (totalTokens.cache_read + totalTokens.input);

  await db
    .update(run)
    .set({
      status: "completed",
      finishedAt: new Date(),
      aggregate: agg,
      totals: {
        tokens: totalTokens,
        costUsd: totalCost,
        wallTimeMs: wallTime,
        cacheHitRate,
      },
    })
    .where(eq(run.id, runId));

  publish(runId, { type: "run.completed", runId });
}

/** Convenience: create + execute. Used by the CLI. */
export async function startAndAwait(input: StartRunInput): Promise<string> {
  const id = await createRun(input);
  await executeRun(id, { force: input.force });
  return id;
}

/** Used by the resume endpoint. */
export async function resumeRun(runId: string): Promise<void> {
  await executeRun(runId, { force: false });
}

// Lightweight cost-cap stretch goal — projected cost for an N-case run on the prompt size.
const APPROX_PROMPT_TOKENS = 1500;
const APPROX_OUTPUT_TOKENS = 400;
export function projectedCost(model: string, nCases: number): number {
  return computeCost(model, {
    input: APPROX_PROMPT_TOKENS * nCases,
    output: APPROX_OUTPUT_TOKENS * nCases,
    cache_read: 0,
    cache_write: 0,
  });
}

export type RunEventTyped = RunEvent;
