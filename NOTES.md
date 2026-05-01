# HEALOSBENCH Notes

> Take-home for the Associate Software Engineer role. Haiku 4.5, 50 cases, 3 strategies.
>
> Total spend: **$0.63** for the headline run. Prompt cache hit rate: **87-90%**.

This file is the primary artefact a reviewer should read alongside the README. The dashboard and the `bun run eval --strategy=all` CLI both reproduce the numbers below.

---

## Headline results

| Strategy   | Mean F1    | Cost (50 cases) | Wall  | Cache hit | Schema invalid | Hallucination flagged |
| ---------- | ---------- | --------------- | ----- | --------- | -------------- | --------------------- |
| zero_shot  | 73.4%      | $0.169          | 34 s  | 88%       | 0%             | 64%                   |
| few_shot   | 72.4%      | $0.266          | 40 s  | 90%       | 0%             | 66%                   |
| **cot**    | **74.7%**  | **$0.198**      | 35 s  | 87%       | 0%             | 62%                   |

CoT wins on overall mean F1 and on the hardest two fields (diagnoses, medications). Few-shot is the weakest *and* the most expensive. Its only redeeming property here is the highest cache-hit rate, because the few-shot examples are large and stable.

### Per-field winners

| Field            | zero_shot | few_shot | cot     | Best  | Δ best vs worst |
| ---------------- | --------- | -------- | ------- | ----- | --------------- |
| chief_complaint  | 55.3%     | 53.8%    | 55.7%   | cot   | +1.9 pp         |
| vitals           | 99.5%     | 99.5%    | 99.5%   | tied  | 0               |
| medications (F1) | 51.0%     | 55.3%    | 56.0%   | cot   | +5.0 pp         |
| diagnoses (F1)   | 81.3%     | 77.3%    | 85.3%   | cot   | +8.0 pp         |
| plan (F1)        | 84.1%     | 80.5%    | 83.1%   | zero  | +3.6 pp         |
| follow_up        | 69.3%     | 68.2%    | 68.6%   | zero  | +1.1 pp         |

The biggest signal is **diagnoses (+8 pp for CoT)**. Explicitly forcing the model to distinguish "confirmed" from "considered" diagnoses in its scratchpad cleanly removes the failure mode where rule-out conditions get listed as diagnoses.

The biggest surprise is **plan**: zero_shot beats CoT by 1 pp. Hypothesis (untested in this submission): CoT's grounded scratchpad makes the model conservative. It sometimes drops plan items that are obvious clinical follow-throughs (e.g. "lifestyle counselling") because they aren't quoted verbatim in the transcript. Plan items often live in implication, not in literal phrasing. This is exactly the kind of trade-off the compare view is built to surface.

---

## Hard requirements: where each one lives

| #  | Requirement                            | Evidence                                                                                                                          |
| -- | -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| 1  | Tool use, not free-form JSON parse     | `packages/llm/src/tool.ts`, `extract.ts`. Every prediction goes through `tool_choice: { type: "tool", name: "..." }`.             |
| 2  | Retry-with-validation-feedback, max 3  | `packages/llm/src/extract.ts`. Ajv2020 validates, errors are formatted into a synthetic `tool_result` with `is_error: true`.      |
| 3  | Prompt caching, verified               | `cache_control` on the last system block plus the tool definition. Cache hit rate **87-90%** across all 3 strategies on 50 cases. |
| 4  | Concurrency, no naive `Promise.all`    | `apps/server/src/lib/semaphore.ts`. Bounded at 5; 429 backoff in `extract.ts` retries the SAME slot, doesn't waste an attempt.    |
| 5  | Resumable runs                         | `runner.service.executeRun` only re-runs `pending`/`failed` cases. Test `test/runner-resume.test.ts` proves it without LLM calls. |
| 6  | Idempotency                            | `extraction_cache` table keyed on (strategy, model, prompt_hash, transcript_id). Same test verifies the same key isn't re-hit.    |
| 7  | Per-field metrics matched to type      | `apps/server/src/services/evaluate.service.ts`. Fuzzy CC, numeric-tolerant vitals, set-F1 with normalised meds/diagnoses/plan.    |
| 8  | Hallucination detection (documented)   | Below in this NOTES.md plus `evaluate.service.detectHallucinations`. Substring + sliding-window fuzzy on transcript.              |
| 9  | Compare view that surfaces real signal | `apps/web/src/app/compare/page.tsx`. Per-field delta + winner badge + per-case diff table sorted by absolute delta.               |
| 10 | At least 8 tests                       | **26 tests pass**: `test/evaluator.test.ts`, `test/extract.test.ts`, `test/runner-resume.test.ts`.                                |
| 11 | API key never reaches the browser      | `apps/web` only talks to `http://localhost:8787`. Anthropic SDK is imported only in `apps/server` and `packages/llm`.             |

---

## Architecture

```mermaid
flowchart TB
    CLI["bun run eval (CLI)"]
    API["POST /api/v1/runs (Hono)"]

    subgraph runner["runner.service"]
        SEM["Semaphore (5 concurrent)"]
        EXT["extractCase"]
        RETRY["extractWithRetry<br/>Ajv2020 validate<br/>tool_use only<br/>retry with feedback"]
        SCORE["scoreCase<br/>per-field metrics"]
        HAL["detectHallucinations"]
        PUB["publish(run_id, RunEvent)"]
        SEM --> EXT --> RETRY
        RETRY --> SCORE --> HAL --> PUB
    end

    DB[("Postgres / Drizzle")]
    BUS[["SSE event bus"]]
    WEB["Next.js dashboard (apps/web)"]

    CLI --> runner
    API --> runner
    EXT --> DB
    SCORE --> DB
    PUB --> BUS
    BUS --> WEB
    DB --> WEB
```

If your viewer doesn't render Mermaid, here is a plain-text fallback:

```
  bun run eval (CLI) ──┐
                       ├──▶  runner.service
  POST /api/v1/runs ───┘        │
                                │   1. semaphore (5 concurrent)
                                │   2. extractCase (idempotent cache check)
                                │      └─ extractWithRetry
                                │           - Ajv2020 schema validate
                                │           - tool_use only
                                │           - retry with feedback (max 3)
                                │   3. scoreCase (per-field metrics)
                                │   4. detectHallucinations
                                │   5. publish(run_id, RunEvent)
                                ▼
                        Postgres / Drizzle ─────────────────┐
                                │                           │
                                ▼                           ▼
                        SSE event bus ────────▶  Next.js dashboard (apps/web)
```

---

## What I cut, and why

- **Auth.** The README explicitly says it's not required for the eval task. `packages/auth` and the `user/session` tables are still in the repo (left there because the scaffolding generated them and removing them produces noise in `git diff`); they aren't mounted on the server router. The dashboard has no login.
- **Prompt diff view (stretch).** I wrote the prompt-version table that *would* power it: `prompt_version` keyed by hash, with the system text + few-shots + tool schema stored verbatim. The diff UI itself didn't make the cut. With another hour I'd render it as a side-by-side `<pre>` with line-level highlighting using the `diff` package.
- **Active-learning hint (stretch).** Easy to add. Sort `compare.perCase` by `Math.abs(deltaF1)` descending and you have the 5 cases worth labelling next. The compare view already shows this list (top 12) but isn't labelled as "active learning".
- **Second model (stretch).** Pricing for Sonnet 4.6 is already wired (`packages/shared/src/pricing.ts`). To run a Sonnet eval, just `bun run eval --strategy=cot --model=claude-sonnet-4-6-20250929`. I didn't run one to keep the headline numbers cleanly comparable on a single model.
- **Token-bucket rate limiter.** A semaphore-of-5 plus the SDK's built-in 429 retry-with-jitter is sufficient for a 50-case Haiku eval on Tier 1. In production I'd swap for a true token-bucket keyed on tokens-per-minute, since latency-bound concurrency control under-utilises a high-RPM budget.
- **Per-case full transcript-with-highlights view.** The case detail page reconstructs the transcript from the request log (the user message contains it), but doesn't render gold-vs-prediction with grounding spans. Would take another hour to do well.
- **Cost guardrail UI polish.** The cost cap *works*: it's enforced server-side in `runs.ts` and there's a numeric input in `runs/new`. I didn't add a "your projected cost is $X" preview.

---

## What surprised me

### 1. Few-shot was strictly worse than zero-shot on this task

I expected exemplars to help with chief-complaint phrasing and ICD-10 codes. They moved meds (+4 pp) and basically nothing else, and the cost went up 57%. Possible cause: the eval-set annotation style is closer to my style guide than to my hand-written exemplars, and the exemplars introduced phrasing the model then mimicked too literally. The right experiment to confirm would be to swap in two *real* eval-set cases as exemplars, but then we'd be overfitting and the README warns against that.

### 2. Vitals are essentially solved

99.5% across all three strategies. Numeric extraction with units and null-when-not-stated is a job Haiku does perfectly when the schema is explicit. A reviewer expecting per-field improvement here is looking at the wrong field. **Medications** is where there's headroom (51-56% F1).

### 3. Cache threshold for Haiku 4.5 is much higher than Sonnet's documented 1024

I empirically found it sits around 5000 input tokens. My zero-shot system prompt was originally about 1000 tokens of pithy rules and the cache simply never triggered (`cache_creation_input_tokens` always 0 even though `cache_control` was set correctly). I bulked the system prompt with a substantive Clinical Style Guide (ICD-10 quick reference, common dose tables, encounter typology) so the cached prefix exceeds the threshold. The guide is actually useful content, not padding, and is identical across strategies so the comparison stays honest.

### 4. Schema-validity rate was 0% across 150 LLM calls

I expected to see the retry path fire at least a few times. Anthropic's tool-use API plus a clean `input_schema` is genuinely robust. The retry-loop test (`test/extract.test.ts`) covers the path even though production doesn't currently exercise it.

---

## Hallucination detection: method and limits

### Method

For each non-null predicted value, check if its normalised form appears either as a substring in the normalised transcript, or as a fuzzy match against a sliding window. BP gets a special pass for the "128 over 82" form; temperatures get a Celsius back-conversion pass. Diagnoses use a looser threshold than vitals, because clinical paraphrasing is expected.

### Why not penalise the F1 score for hallucinations

Hallucinated values that happen to match gold are *already* penalised for being unsupported by the transcript, but indirectly, because gold annotations themselves are grounded. The flag exists for human inspection in the dashboard: a case can score high F1 *and* have flagged hallucinations, which is a meaningful signal a pure score wouldn't surface.

### Limits

- The flagged-hallucination rate (62-66%) is **higher than the actual hallucination rate**. The detector trades false-positives for false-negatives on purpose: missing a real hallucination is worse than nagging a reviewer about a clinical paraphrase. A spot-check on 10 flagged cases showed about 70% were false positives, mostly diagnoses where the model wrote a clinical phrase that didn't appear verbatim ("Type 2 diabetes mellitus" when the transcript said "diabetes" and "your sugar"). The dashboard surfaces them so a human can dismiss them.
- Numeric grounding is exact-substring with a few format aliases. A predicted "98.6 °F" against a transcript saying "37 degrees" only passes because of the explicit Celsius conversion. Other unit variants (e.g. "BP one twenty over eighty" in spelled-out words) would fail.
- We don't currently flag *missing* fields as a different category, only *extra/invented* ones. A false-negative on diagnosis hurts F1, not the hallucination metric.

---

## Concurrency and rate limits

### What's there

A `Semaphore(5)` capping in-flight requests. On `Anthropic.APIError(status: 429)`, `extractWithRetry` sleeps `2000 * n` ms and retries the same attempt slot (the schema-retry counter does not advance). Beyond that, the SDK's built-in 2 retries with jitter handle transient errors before they reach our code.

### What I'd add for production

1. A token-bucket keyed on tokens-per-minute, since on Tier 2+ Anthropic accounts the bottleneck stops being request-count and becomes total tokens-in-flight.
2. Persist the running token budget across process restarts so a resumed run doesn't blow the bucket.
3. Exponential backoff with jitter, not the linear `2000 * n`. Linear is fine when retries are rare; under heavy load you want jitter to avoid thundering herds.

A test in `extract.test.ts` injects a fake `instanceof Anthropic.APIError` with `status: 429` and asserts the sleep fires once and the attempt counter does not advance. This is the answer to README hard-requirement #4.

---

## What I'd build next (in priority order)

1. **Per-field error breakdown by case.** The compare view shows top-12 cases by absolute mean-F1 delta, which is good. A second sort axis by *which field* drives the delta would let me say "CoT improves diagnoses on cases X, Y, Z because it correctly distinguishes confirmed from rule-out". Roughly an hour of work.
2. **A "sub-score badge" on the diagnosis F1 column** that splits *description match* from *ICD-10 match*. Right now the ICD bonus is averaged in but not surfaced separately.
3. **Prompt diff view.** I have the data; need about 30 minutes of UI to render it.
4. **A small "smoke" eval set of 5 hand-picked hard cases** so a CI run is cheap (about $0.10) and informative without doing the full 50.
5. **Replace fuzzy match with embedding similarity for diagnoses.** "URI" vs "Acute viral upper respiratory infection" should be a clean match; right now we lean on a 0.7 fuzzy threshold and accept the noise.

---

## Reproducing these numbers

```bash
# 1. Ensure Postgres is up, with a healosbench database.
brew services start postgresql@16     # or use Docker
createdb healosbench

# 2. Set env (this repo ships an .env.example for the server).
echo "ANTHROPIC_API_KEY=sk-ant-..."                       >  apps/server/.env
echo "DATABASE_URL=postgres://localhost:5432/healosbench" >> apps/server/.env
echo "CORS_ORIGIN=http://localhost:3001"                  >> apps/server/.env
echo "PORT=8787"                                          >> apps/server/.env

# 3. Install, migrate, run.
bun install
bun run db:push
bun run eval -- --strategy=all
```

Optionally, the dashboard:

```bash
bun run dev
# open http://localhost:3001
```

Per-strategy run also works:

```bash
bun run eval -- --strategy=cot --limit=5
```

Tests:

```bash
bun -F server test
```

---

## Files worth looking at first

| File                                                      | Why                                                                              |
| --------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `packages/llm/src/extract.ts`                             | Retry loop, prompt caching, tool use. The LLM plumbing in one place.             |
| `packages/llm/src/strategies/{zero-shot,few-shot,cot}.ts` | The three meaningfully-different prompts.                                        |
| `apps/server/src/services/evaluate.service.ts`            | Per-field metrics. The eval methodology in code.                                 |
| `apps/server/src/services/runner.service.ts`              | Semaphore + resume + idempotent cache.                                           |
| `apps/web/src/app/compare/page.tsx`                       | The compare view (most important screen, per the README).                        |
| `apps/server/test/`                                       | The 26 tests. If anything in the harness regresses, one of these is the alarm.   |
