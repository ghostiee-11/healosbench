#!/usr/bin/env bun
/**
 * `bun run eval -- --strategy=cot --model=claude-haiku-4-5-20251001`
 *
 * Required by the README submission instructions. Runs a full eval over the (filtered)
 * dataset and prints a summary table. Also writes results to `results/<runId>.json` so the
 * NOTES.md / submission package contains a reproducible artefact.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { eq } from "drizzle-orm";
import { db } from "@test-evals/db";
import { run, caseResult } from "@test-evals/db/schema/eval";
import { STRATEGIES, type Strategy } from "@test-evals/shared";
import { startAndAwait } from "../services/runner.service";
import { findDataDir } from "../lib/dataset";

interface CliArgs {
  strategy: Strategy | "all";
  model: string;
  limit?: number;
  only?: string[];
  out?: string;
  force: boolean;
}

function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = {
    strategy: "zero_shot",
    model: "claude-haiku-4-5-20251001",
    force: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a.startsWith("--strategy=")) {
      const v = a.slice("--strategy=".length);
      if (v !== "all" && !STRATEGIES.includes(v as Strategy)) {
        throw new Error(`Unknown strategy: ${v}`);
      }
      args.strategy = v as CliArgs["strategy"];
    } else if (a.startsWith("--model=")) {
      args.model = a.slice("--model=".length);
    } else if (a.startsWith("--limit=")) {
      args.limit = Number.parseInt(a.slice("--limit=".length), 10);
    } else if (a.startsWith("--only=")) {
      args.only = a.slice("--only=".length).split(",");
    } else if (a.startsWith("--out=")) {
      args.out = a.slice("--out=".length);
    } else if (a === "--force") {
      args.force = true;
    } else if (a === "--help" || a === "-h") {
      console.log(
        `Usage: bun run eval -- --strategy=<zero_shot|few_shot|cot|all> [--model=...] [--limit=N] [--only=case_001,...] [--force] [--out=results/]`,
      );
      process.exit(0);
    }
  }
  return args;
}

function fmtPct(n: number): string {
  return `${(n * 100).toFixed(1).padStart(5)}%`;
}

function fmtUsd(n: number): string {
  return `$${n.toFixed(4)}`;
}

async function runOne(args: CliArgs, strategy: Strategy): Promise<{ runId: string }> {
  console.log(`\n>> Running strategy=${strategy} model=${args.model}`);
  const id = await startAndAwait({
    strategy,
    model: args.model,
    promptVersion: "v1",
    datasetFilter: { only: args.only, limit: args.limit },
    force: args.force,
  });
  return { runId: id };
}

async function summarize(runId: string) {
  const r = await db.query.run.findFirst({ where: eq(run.id, runId) });
  if (!r) throw new Error("run missing");
  const cases = await db.query.caseResult.findMany({
    where: eq(caseResult.runId, runId),
    orderBy: [caseResult.transcriptId],
  });
  const agg = (r.aggregate ?? {}) as Record<string, unknown>;
  const totals = (r.totals ?? {}) as {
    tokens?: { input: number; output: number; cache_read: number; cache_write: number };
    costUsd?: number;
    wallTimeMs?: number;
    cacheHitRate?: number;
  };
  console.log(`\n  ┌─ Run ${runId} (${r.strategy} / ${r.model})`);
  console.log(`  │  prompt_hash: ${r.promptHash}`);
  console.log(`  │  cases: ${cases.length}, status: ${r.status}`);
  if (agg.fields) {
    const f = agg.fields as Record<string, number>;
    console.log(`  │  per-field F1:`);
    console.log(`  │     chief_complaint  ${fmtPct(f.chief_complaint ?? 0)}`);
    console.log(`  │     vitals           ${fmtPct(f.vitals ?? 0)}`);
    console.log(`  │     medications      ${fmtPct(f.medications ?? 0)}`);
    console.log(`  │     diagnoses        ${fmtPct(f.diagnoses ?? 0)}`);
    console.log(`  │     plan             ${fmtPct(f.plan ?? 0)}`);
    console.log(`  │     follow_up        ${fmtPct(f.follow_up ?? 0)}`);
    console.log(`  │  meanF1: ${fmtPct((agg.meanF1 as number) ?? 0)}`);
    console.log(`  │  schema-invalid rate: ${fmtPct((agg.schemaInvalidRate as number) ?? 0)}`);
    console.log(`  │  hallucination rate:  ${fmtPct((agg.hallucinationRate as number) ?? 0)}`);
  }
  if (totals.tokens) {
    console.log(
      `  │  tokens: in=${totals.tokens.input}  out=${totals.tokens.output}  cache_read=${totals.tokens.cache_read}  cache_write=${totals.tokens.cache_write}`,
    );
    console.log(`  │  cost:  ${fmtUsd(totals.costUsd ?? 0)}`);
    console.log(`  │  wall:  ${(totals.wallTimeMs ?? 0) / 1000}s`);
    console.log(`  │  cache hit rate: ${fmtPct(totals.cacheHitRate ?? 0)}`);
  }
  console.log(`  └──`);
  return { run: r, cases };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const targets: Strategy[] =
    args.strategy === "all" ? [...STRATEGIES] : [args.strategy];

  const out = args.out ?? join(findDataDir(), "..", "results");
  mkdirSync(out, { recursive: true });

  const runIds: string[] = [];
  for (const s of targets) {
    const { runId } = await runOne(args, s);
    const { run: r, cases } = await summarize(runId);
    const path = join(out, `${runId}_${s}.json`);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify({ run: r, cases }, null, 2));
    console.log(`  → wrote ${path}`);
    runIds.push(runId);
  }
  console.log(`\nDone. Run IDs: ${runIds.join(", ")}`);
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
