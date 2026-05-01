"use client";

const BASE = process.env.NEXT_PUBLIC_SERVER_URL ?? "http://localhost:8787";

async function jsonOrThrow<T>(r: Response): Promise<T> {
  if (!r.ok) {
    const text = await r.text().catch(() => "");
    throw new Error(`${r.status} ${r.statusText}: ${text || "(no body)"}`);
  }
  return (await r.json()) as T;
}

export interface RunRow {
  id: string;
  strategy: string;
  model: string;
  promptHash: string;
  promptVersion: string;
  status: string;
  startedAt: string;
  finishedAt: string | null;
  aggregate: AggregateScores | null;
  totals: RunTotals | null;
  notes: string | null;
  createdAt: string;
}

export interface AggregateScores {
  meanF1: number;
  fields: Record<
    "chief_complaint" | "vitals" | "medications" | "diagnoses" | "plan" | "follow_up",
    number
  >;
  schemaInvalidRate: number;
  hallucinationRate: number;
  cases: number;
}

export interface RunTotals {
  tokens: { input: number; output: number; cache_read: number; cache_write: number };
  costUsd: number;
  wallTimeMs: number;
  cacheHitRate: number;
}

export interface CaseRow {
  id: string;
  runId: string;
  transcriptId: string;
  status: string;
  prediction: unknown | null;
  schemaValid: boolean | null;
  attempts: number;
  scores: Record<string, unknown> | null;
  hallucinations: Array<{ path: string; value: string; reason: string }> | null;
  tokens: RunTotals["tokens"] | null;
  costUsd: number | null;
  wallTimeMs: number | null;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface PromptVersionRow {
  hash: string;
  strategy: string;
  system: string;
  fewShots: Array<{ transcript: string; gold: unknown }>;
  toolSchema: unknown;
}

export const api = {
  listRuns: () => fetch(`${BASE}/api/v1/runs`).then((r) => jsonOrThrow<{ runs: RunRow[] }>(r)),
  getRun: (id: string) =>
    fetch(`${BASE}/api/v1/runs/${id}`).then((r) =>
      jsonOrThrow<{ run: RunRow; cases: CaseRow[]; prompt: PromptVersionRow | null }>(r),
    ),
  getCase: (runId: string, caseId: string) =>
    fetch(`${BASE}/api/v1/runs/${runId}/cases/${caseId}`).then((r) =>
      jsonOrThrow<{ caseResult: CaseRow; attempts: AttemptRow[] }>(r),
    ),
  startRun: (body: {
    strategy: "zero_shot" | "few_shot" | "cot";
    model: string;
    datasetFilter?: { only?: string[]; limit?: number };
    notes?: string;
    force?: boolean;
    costCapUsd?: number;
  }) =>
    fetch(`${BASE}/api/v1/runs`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).then((r) => jsonOrThrow<{ runId: string; projectedCostUsd: number; cases: number }>(r)),
  resumeRun: (id: string) =>
    fetch(`${BASE}/api/v1/runs/${id}/resume`, { method: "POST" }).then((r) =>
      jsonOrThrow<{ runId: string; resumed: boolean }>(r),
    ),
  compare: (a: string, b: string) =>
    fetch(`${BASE}/api/v1/runs/_/compare?a=${a}&b=${b}`).then((r) =>
      jsonOrThrow<{ a: RunRow; b: RunRow; perCase: Array<{ transcriptId: string; a: CaseRow | null; b: CaseRow | null }> }>(r),
    ),
};

export interface AttemptRow {
  id: string;
  caseResultId: string;
  attemptNum: number;
  request: unknown;
  response: unknown;
  parsed: unknown;
  schemaErrors: unknown;
  tokens: RunTotals["tokens"];
  costUsd: number;
  latencyMs: number;
  createdAt: string;
}

export function pct(n: number | null | undefined): string {
  if (n == null) return "—";
  return `${(n * 100).toFixed(1)}%`;
}
export function usd(n: number | null | undefined): string {
  if (n == null) return "—";
  return `$${n.toFixed(4)}`;
}
export function shortHash(h: string | null | undefined, n = 8): string {
  return h ? h.slice(0, n) : "—";
}
