import { eq } from "drizzle-orm";
import { db } from "@test-evals/db";
import { extractionCache } from "@test-evals/db/schema/eval";
import { extractWithRetry, getStrategy, cacheKey, type ExtractAttemptLog } from "@test-evals/llm";
import type { Strategy, Tokens } from "@test-evals/shared";
import { loadJsonSchema } from "../lib/dataset";

export interface ExtractServiceResult {
  prediction: unknown | null;
  schemaValid: boolean;
  attempts: number;
  attemptLogs: ExtractAttemptLog[];
  tokens: Tokens;
  costUsd: number;
  wallTimeMs: number;
  promptHash: string;
  fromCache: boolean;
}

export interface ExtractServiceOptions {
  strategy: Strategy;
  model: string;
  transcriptId: string;
  transcript: string;
  /** Skip the cache and always re-call. */
  force?: boolean;
  /** Hook to log every attempt to the DB. Called BEFORE the attempt is finalised. */
  onAttempt?: (a: ExtractAttemptLog) => Promise<void> | void;
}

/**
 * Run extraction for a single (strategy, model, transcript) tuple, with idempotent caching.
 *
 * Why we keep our own cache table on top of Anthropic prompt caching:
 *   - Anthropic prompt caching saves *tokens*, not *requests* — the request is still made.
 *   - Idempotency is a system-level guarantee: re-running the same eval shouldn't
 *     re-spend any money or wall time. The hash key (strategy, model, prompt_hash, txid)
 *     captures the exact unit of work.
 */
export async function extractCase(
  opts: ExtractServiceOptions,
): Promise<ExtractServiceResult> {
  const strategy = getStrategy(opts.strategy);
  const jsonSchema = loadJsonSchema();

  // Compute prompt hash up-front so we can probe the cache without making a request.
  // (extractWithRetry recomputes the same hash deterministically.)
  const { promptHash } = await import("@test-evals/llm");
  const hash = promptHash({
    system: strategy.system,
    fewShots: strategy.fewShots,
    toolSchema: (await import("@test-evals/llm")).extractTool.input_schema,
  });

  if (!opts.force) {
    const key = cacheKey(opts.strategy, opts.model, hash, opts.transcriptId);
    const cached = await db.query.extractionCache.findFirst({
      where: eq(extractionCache.id, key),
    });
    if (cached) {
      return {
        prediction: cached.prediction,
        schemaValid: cached.schemaValid,
        attempts: cached.attempts,
        attemptLogs: [],
        tokens: cached.tokens as Tokens,
        costUsd: cached.costUsd,
        wallTimeMs: cached.wallTimeMs,
        promptHash: cached.promptHash,
        fromCache: true,
      };
    }
  }

  const result = await extractWithRetry({
    strategy,
    model: opts.model,
    transcript: opts.transcript,
    jsonSchema,
    onAttempt: opts.onAttempt
      ? (a) => {
          void opts.onAttempt!(a);
        }
      : undefined,
  });

  // Cache only if schema-valid; invalid extractions are not worth caching since the next run
  // (perhaps with a fixed prompt) might do better.
  if (result.schemaValid) {
    const key = cacheKey(opts.strategy, opts.model, result.promptHash, opts.transcriptId);
    await db
      .insert(extractionCache)
      .values({
        id: key,
        strategy: opts.strategy,
        model: opts.model,
        promptHash: result.promptHash,
        transcriptId: opts.transcriptId,
        prediction: result.prediction,
        schemaValid: result.schemaValid,
        attempts: result.attempts.length,
        tokens: result.totalTokens,
        costUsd: result.totalCostUsd,
        wallTimeMs: result.totalWallTimeMs,
      })
      .onConflictDoNothing();
  }

  return {
    prediction: result.prediction,
    schemaValid: result.schemaValid,
    attempts: result.attempts.length,
    attemptLogs: result.attempts,
    tokens: result.totalTokens,
    costUsd: result.totalCostUsd,
    wallTimeMs: result.totalWallTimeMs,
    promptHash: result.promptHash,
    fromCache: false,
  };
}
