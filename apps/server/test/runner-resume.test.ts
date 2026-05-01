import { describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { nanoid } from "nanoid";
import { db } from "@test-evals/db";
import { run, caseResult, extractionCache } from "@test-evals/db/schema/eval";
import { _setAnthropicForTests } from "@test-evals/llm";
import Anthropic from "@anthropic-ai/sdk";
import { extractTool } from "@test-evals/llm";
import { executeRun, createRun } from "../src/services/runner.service";

/**
 * End-to-end test for resumability AND idempotency:
 *
 *   1. Mock Anthropic to return a valid tool_use immediately.
 *   2. Create a run, run it for 2 transcripts -> both completed.
 *   3. Manually flip one case_result back to pending (simulate a crash/abort).
 *   4. Re-run executeRun -> the pending one re-runs, but extractionCache means we DON'T
 *      hit the LLM again (call counter does not increase).
 *
 * This validates two hard requirements at once:
 *   - Resumable runs (case 5)
 *   - Idempotency by (strategy, model, prompt_hash, transcript_id) (case 6)
 */
function tu(input: unknown): Anthropic.Message {
  return {
    id: "msg",
    type: "message",
    role: "assistant",
    model: "claude-haiku-4-5-20251001",
    stop_reason: "tool_use",
    stop_sequence: null,
    content: [{ type: "tool_use", id: "tu", name: extractTool.name, input }],
    usage: {
      input_tokens: 100,
      output_tokens: 30,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 0,
      cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 0 },
      service_tier: "standard",
    } as never,
  } as Anthropic.Message;
}

const validPred = {
  chief_complaint: "Test complaint",
  vitals: { bp: null, hr: null, temp_f: null, spo2: null },
  medications: [],
  diagnoses: [{ description: "Test diagnosis" }],
  plan: ["Reassure"],
  follow_up: { interval_days: null, reason: null },
};

describe("runner: resumability + idempotency", () => {
  test("resumed run does not re-call the LLM for cases already in extractionCache", async () => {
    // Use a unique fake model name so the test has its own slot in extractionCache,
    // independent of any real-eval data already present in the DB.
    const TEST_MODEL = `test-mock-${nanoid()}`;
    let llmCalls = 0;
    _setAnthropicForTests({
      messages: {
        create: async () => {
          llmCalls++;
          return tu(validPred);
        },
      },
    } as unknown as Anthropic);

    const id = await createRun({
      strategy: "zero_shot",
      model: TEST_MODEL,
      datasetFilter: { limit: 2 },
    });
    await executeRun(id);
    const callsAfterFirst = llmCalls;
    expect(callsAfterFirst).toBeGreaterThan(0);

    // Verify cache was populated.
    const cache = await db.query.extractionCache.findMany();
    expect(cache.length).toBeGreaterThanOrEqual(2);

    // Simulate crash: flip one case to pending.
    const cases = await db.query.caseResult.findMany({ where: eq(caseResult.runId, id) });
    expect(cases.length).toBe(2);
    await db
      .update(caseResult)
      .set({ status: "pending", finishedAt: null })
      .where(eq(caseResult.id, cases[0]!.id));

    // Resume.
    await executeRun(id);
    const callsAfterResume = llmCalls;

    // No new LLM call — extractionCache served the resumed case.
    expect(callsAfterResume).toBe(callsAfterFirst);

    // Run is marked completed again.
    const r = await db.query.run.findFirst({ where: eq(run.id, id) });
    expect(r?.status).toBe("completed");

    // Clean up rows we created in this test.
    await db.delete(caseResult).where(eq(caseResult.runId, id));
    await db.delete(run).where(eq(run.id, id));
    // Don't truncate cache — other tests may not need a clean cache. Leave isolation soft.
  });
});
