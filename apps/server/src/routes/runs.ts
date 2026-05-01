import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { eq, desc } from "drizzle-orm";
import { z } from "zod";
import { db } from "@test-evals/db";
import { run, caseResult, attempt, promptVersion } from "@test-evals/db/schema/eval";
import { STRATEGIES } from "@test-evals/shared";
import { listCaseIds } from "../lib/dataset";
import { createRun, executeRun, projectedCost, resumeRun } from "../services/runner.service";
import { subscribe } from "../lib/event-bus";

const StartReq = z.object({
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
  /** If projected cost exceeds this in USD, refuse to start. Stretch goal #3. */
  costCapUsd: z.number().positive().optional(),
});

const COST_CAP_DEFAULT = 1.0;

export const runsRoutes = new Hono();

runsRoutes.post("/", async (c) => {
  const body = await c.req.json();
  const parsed = StartReq.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: "invalid_request", issues: parsed.error.issues }, 400);
  }
  const input = parsed.data;
  const cap = input.costCapUsd ?? COST_CAP_DEFAULT;

  const ids = listCaseIds();
  const limit = input.datasetFilter?.limit ?? ids.length;
  const onlyCount = input.datasetFilter?.only?.length;
  const n = onlyCount ?? Math.min(limit, ids.length);
  const projected = projectedCost(input.model, n);
  if (projected > cap) {
    return c.json(
      {
        error: "cost_cap_exceeded",
        projectedCostUsd: projected,
        capUsd: cap,
        cases: n,
      },
      400,
    );
  }

  const id = await createRun(input);
  // Fire and forget — execution streams via SSE.
  executeRun(id, { force: input.force }).catch((err) => {
    console.error(`Run ${id} failed:`, err);
  });
  return c.json({ runId: id, projectedCostUsd: projected, cases: n });
});

runsRoutes.get("/", async (c) => {
  const rows = await db.query.run.findMany({
    orderBy: [desc(run.createdAt)],
    limit: 100,
  });
  return c.json({ runs: rows });
});

runsRoutes.get("/:id", async (c) => {
  const id = c.req.param("id");
  const r = await db.query.run.findFirst({ where: eq(run.id, id) });
  if (!r) return c.json({ error: "not_found" }, 404);
  const cases = await db.query.caseResult.findMany({
    where: eq(caseResult.runId, id),
    orderBy: [caseResult.transcriptId],
  });
  const pv = await db.query.promptVersion.findFirst({ where: eq(promptVersion.hash, r.promptHash) });
  return c.json({ run: r, cases, prompt: pv ?? null });
});

runsRoutes.get("/:id/cases/:caseId", async (c) => {
  const cId = c.req.param("caseId");
  const cr = await db.query.caseResult.findFirst({ where: eq(caseResult.id, cId) });
  if (!cr) return c.json({ error: "not_found" }, 404);
  const attempts = await db.query.attempt.findMany({
    where: eq(attempt.caseResultId, cId),
    orderBy: [attempt.attemptNum],
  });
  return c.json({ caseResult: cr, attempts });
});

runsRoutes.post("/:id/resume", async (c) => {
  const id = c.req.param("id");
  resumeRun(id).catch((err) => console.error(`Resume ${id} failed:`, err));
  return c.json({ runId: id, resumed: true });
});

/** SSE stream of progress events for a run. */
runsRoutes.get("/:id/events", (c) => {
  const id = c.req.param("id");
  return streamSSE(c, async (stream) => {
    let cleanup = () => {};
    const closed = new Promise<void>((resolve) => {
      cleanup = subscribe(id, (e) => {
        stream.writeSSE({ event: e.type, data: JSON.stringify(e) }).catch(() => resolve());
        if (e.type === "run.completed") resolve();
      });
    });
    // Send a hello event so the client knows the stream is live.
    await stream.writeSSE({ event: "hello", data: JSON.stringify({ runId: id }) });
    await closed;
    cleanup();
  });
});

/** Compare two runs at field granularity. */
runsRoutes.get("/_/compare", async (c) => {
  const a = c.req.query("a");
  const b = c.req.query("b");
  if (!a || !b) return c.json({ error: "missing a or b run id" }, 400);
  const [runA, runB] = await Promise.all([
    db.query.run.findFirst({ where: eq(run.id, a) }),
    db.query.run.findFirst({ where: eq(run.id, b) }),
  ]);
  if (!runA || !runB) return c.json({ error: "not_found" }, 404);
  const [casesA, casesB] = await Promise.all([
    db.query.caseResult.findMany({ where: eq(caseResult.runId, a) }),
    db.query.caseResult.findMany({ where: eq(caseResult.runId, b) }),
  ]);
  const mapA = new Map(casesA.map((c) => [c.transcriptId, c]));
  const mapB = new Map(casesB.map((c) => [c.transcriptId, c]));
  const ids = Array.from(new Set([...mapA.keys(), ...mapB.keys()])).sort();
  const perCase = ids.map((id) => ({
    transcriptId: id,
    a: mapA.get(id) ?? null,
    b: mapB.get(id) ?? null,
  }));
  return c.json({ a: runA, b: runB, perCase });
});
