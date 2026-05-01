import { relations } from "drizzle-orm";
import {
  pgTable,
  text,
  timestamp,
  integer,
  jsonb,
  doublePrecision,
  index,
  uniqueIndex,
  boolean,
} from "drizzle-orm/pg-core";

/**
 * A "run" = one (strategy, model, prompt_hash) sweep over a set of transcripts.
 * Resumability + idempotency live here.
 */
export const run = pgTable(
  "run",
  {
    id: text("id").primaryKey(),
    strategy: text("strategy").notNull(), // zero_shot | few_shot | cot
    model: text("model").notNull(),
    promptHash: text("prompt_hash").notNull(),
    promptVersion: text("prompt_version").notNull(), // human label, e.g. "v1"
    datasetFilter: jsonb("dataset_filter"), // { only?: string[]; limit?: number }
    status: text("status").notNull().default("pending"), // pending|running|completed|failed|cancelled
    startedAt: timestamp("started_at").defaultNow().notNull(),
    finishedAt: timestamp("finished_at"),
    aggregate: jsonb("aggregate"), // per-field F1, mean F1, hallucination rate, schema-fail rate
    totals: jsonb("totals"), // tokens, cost USD, wall_time_ms
    notes: text("notes"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => ({
    byStatus: index("run_status_idx").on(t.status),
    byCreated: index("run_created_idx").on(t.createdAt),
  }),
);

/**
 * One row per (run, transcript). Stores final prediction + scores + grounding.
 * Idempotency key: (strategy, model, prompt_hash, transcript_id) — see caseResult below.
 */
export const caseResult = pgTable(
  "case_result",
  {
    id: text("id").primaryKey(),
    runId: text("run_id")
      .notNull()
      .references(() => run.id, { onDelete: "cascade" }),
    transcriptId: text("transcript_id").notNull(),
    status: text("status").notNull().default("pending"), // pending|in_progress|completed|failed
    prediction: jsonb("prediction"),
    schemaValid: boolean("schema_valid"),
    attempts: integer("attempts").default(0).notNull(),
    scores: jsonb("scores"), // per-field scores + meanF1
    hallucinations: jsonb("hallucinations"), // [{path, value, reason}]
    tokens: jsonb("tokens"), // { input, output, cache_read, cache_write }
    costUsd: doublePrecision("cost_usd"),
    wallTimeMs: integer("wall_time_ms"),
    error: text("error"),
    startedAt: timestamp("started_at"),
    finishedAt: timestamp("finished_at"),
  },
  (t) => ({
    byRun: index("case_result_run_idx").on(t.runId),
    byRunTranscript: uniqueIndex("case_result_run_transcript_idx").on(t.runId, t.transcriptId),
  }),
);

/**
 * Cache table for idempotency: same (strategy, model, prompt_hash, transcript_id)
 * across runs returns the cached prediction without re-calling the LLM.
 */
export const extractionCache = pgTable(
  "extraction_cache",
  {
    id: text("id").primaryKey(), // sha256(strategy|model|prompt_hash|transcript_id)
    strategy: text("strategy").notNull(),
    model: text("model").notNull(),
    promptHash: text("prompt_hash").notNull(),
    transcriptId: text("transcript_id").notNull(),
    prediction: jsonb("prediction").notNull(),
    schemaValid: boolean("schema_valid").notNull(),
    attempts: integer("attempts").notNull(),
    tokens: jsonb("tokens").notNull(),
    costUsd: doublePrecision("cost_usd").notNull(),
    wallTimeMs: integer("wall_time_ms").notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => ({
    byKey: uniqueIndex("extraction_cache_key_idx").on(
      t.strategy,
      t.model,
      t.promptHash,
      t.transcriptId,
    ),
  }),
);

/**
 * Every LLM attempt (request + response) for full audit trail.
 * Drives the "trace view" in the dashboard.
 */
export const attempt = pgTable(
  "attempt",
  {
    id: text("id").primaryKey(),
    caseResultId: text("case_result_id")
      .notNull()
      .references(() => caseResult.id, { onDelete: "cascade" }),
    attemptNum: integer("attempt_num").notNull(),
    request: jsonb("request").notNull(), // { system, messages, tools, model }
    response: jsonb("response"), // raw API response (stop_reason, content, usage)
    parsed: jsonb("parsed"), // tool_use input, if any
    schemaErrors: jsonb("schema_errors"), // ajv errors, if invalid
    tokens: jsonb("tokens"), // { input, output, cache_read, cache_write }
    costUsd: doublePrecision("cost_usd"),
    latencyMs: integer("latency_ms"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => ({
    byCase: index("attempt_case_idx").on(t.caseResultId),
  }),
);

/** Stores prompt content keyed by hash so we can show a diff between two runs. */
export const promptVersion = pgTable("prompt_version", {
  hash: text("hash").primaryKey(),
  strategy: text("strategy").notNull(),
  system: text("system").notNull(),
  fewShots: jsonb("few_shots"), // array of {transcript, gold}
  toolSchema: jsonb("tool_schema"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const runRelations = relations(run, ({ many }) => ({
  caseResults: many(caseResult),
}));

export const caseResultRelations = relations(caseResult, ({ one, many }) => ({
  run: one(run, { fields: [caseResult.runId], references: [run.id] }),
  attempts: many(attempt),
}));

export const attemptRelations = relations(attempt, ({ one }) => ({
  caseResult: one(caseResult, {
    fields: [attempt.caseResultId],
    references: [caseResult.id],
  }),
}));
