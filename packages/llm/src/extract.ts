import Anthropic from "@anthropic-ai/sdk";
import Ajv2020, { type ErrorObject } from "ajv/dist/2020";
import addFormats from "ajv-formats";
import { computeCost, type Tokens } from "@test-evals/shared";
import { getAnthropic } from "./client";
import { extractTool } from "./tool";
import { promptHash } from "./hash";
import type { PromptStrategy } from "./strategies";

export interface ExtractAttemptLog {
  attemptNum: number;
  request: { system: unknown; messages: unknown; tools: unknown; model: string };
  response: unknown;
  parsed: unknown;
  schemaErrors: ErrorObject[] | null;
  tokens: Tokens;
  costUsd: number;
  latencyMs: number;
}

export interface ExtractResult {
  prediction: unknown | null;
  schemaValid: boolean;
  attempts: ExtractAttemptLog[];
  totalTokens: Tokens;
  totalCostUsd: number;
  totalWallTimeMs: number;
  promptHash: string;
}

export interface ExtractOptions {
  strategy: PromptStrategy;
  model: string;
  transcript: string;
  jsonSchema: object; // canonical data/schema.json
  maxAttempts?: number; // default 3
  onAttempt?: (a: ExtractAttemptLog) => void;
  /** For tests / rate-limit handling — sleep function (ms). */
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function buildSystemBlocks(strategy: PromptStrategy): Anthropic.TextBlockParam[] {
  // System + few-shots are stable across cases → cache_control on the LAST cached block.
  const blocks: Anthropic.TextBlockParam[] = [{ type: "text", text: strategy.system }];

  for (const ex of strategy.fewShots) {
    blocks.push({
      type: "text",
      text: `EXAMPLE TRANSCRIPT:\n${ex.transcript}\n\nEXAMPLE EXTRACTION (for reference; the tool call format is identical):\n${JSON.stringify(ex.gold, null, 2)}`,
    });
  }

  // Mark the last system block as cacheable so the entire system+few-shots prefix is cached.
  if (blocks.length > 0) {
    const last = blocks[blocks.length - 1]!;
    (last as Anthropic.TextBlockParam & { cache_control?: { type: "ephemeral" } }).cache_control = {
      type: "ephemeral",
    };
  }
  return blocks;
}

function tokensFromUsage(u: Anthropic.Usage | undefined): Tokens {
  return {
    input: u?.input_tokens ?? 0,
    output: u?.output_tokens ?? 0,
    cache_read: u?.cache_read_input_tokens ?? 0,
    cache_write: u?.cache_creation_input_tokens ?? 0,
  };
}

function makeAjv(jsonSchema: object): (v: unknown) => ErrorObject[] | null {
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  addFormats(ajv as never);
  const validate = ajv.compile(jsonSchema);
  return (v: unknown) => (validate(v) ? null : (validate.errors as ErrorObject[]));
}

function findToolUse(message: Anthropic.Message): Anthropic.ToolUseBlock | null {
  for (const block of message.content) {
    if (block.type === "tool_use" && block.name === extractTool.name) return block;
  }
  return null;
}

function formatErrors(errs: ErrorObject[]): string {
  return errs
    .slice(0, 10)
    .map((e) => `- path "${e.instancePath || "/"}": ${e.message ?? "invalid"} (${JSON.stringify(e.params)})`)
    .join("\n");
}

/**
 * Run a single extraction with up to N attempts.
 *
 * Attempt 1: send transcript, model emits tool_use → validate against canonical JSON schema.
 * Attempt 2/3: if invalid, append a user message with the validation errors, ask the model
 *              to call the tool again with fixes. Conversation history (and thus the
 *              previous assistant tool_use + a synthetic tool_result) is preserved so the
 *              model has full context.
 *
 * Rate limits: we let the SDK do its built-in retries (default 2). On Anthropic 429 with a
 * `retry-after` header the SDK respects it. If the SDK throws after retries we propagate.
 */
export async function extractWithRetry(opts: ExtractOptions): Promise<ExtractResult> {
  const { strategy, model, transcript, jsonSchema } = opts;
  const maxAttempts = opts.maxAttempts ?? 3;
  const sleep = opts.sleep ?? defaultSleep;

  const validate = makeAjv(jsonSchema);
  const client = getAnthropic();
  const system = buildSystemBlocks(strategy);
  const messages: Anthropic.MessageParam[] = [
    { role: "user", content: strategy.userMessage(transcript) },
  ];

  const attempts: ExtractAttemptLog[] = [];
  const totalTokens: Tokens = { input: 0, output: 0, cache_read: 0, cache_write: 0 };
  let totalCost = 0;
  const t0 = Date.now();
  let schemaValid = false;
  let prediction: unknown = null;

  for (let n = 1; n <= maxAttempts; n++) {
    const reqStart = Date.now();
    let response: Anthropic.Message;
    try {
      // We mark BOTH the last system block AND the tool as cacheable. The cached prefix is
      // [system + few-shots + tool schema], which:
      //   1. clears the 2048-token minimum even for zero-shot (the tool schema is hefty), and
      //   2. is identical across cases so we get genuine cache_read on every case after the first.
      const toolWithCache = {
        ...extractTool,
        cache_control: { type: "ephemeral" as const },
      };
      response = await client.messages.create({
        model,
        max_tokens: 2048,
        system,
        messages,
        tools: [toolWithCache],
        tool_choice: { type: "tool", name: extractTool.name },
      });
    } catch (err) {
      // Rate-limit or transient — sleep with backoff and try again as part of THIS attempt.
      // We treat SDK-thrown errors after its internal retries as terminal for this attempt.
      const isRateLimit =
        err instanceof Anthropic.APIError && err.status === 429;
      if (isRateLimit && n < maxAttempts) {
        await sleep(2000 * n);
        n--; // retry the same attempt slot
        continue;
      }
      throw err;
    }
    const latencyMs = Date.now() - reqStart;

    const tokens = tokensFromUsage(response.usage);
    const costUsd = computeCost(model, tokens);
    totalTokens.input += tokens.input;
    totalTokens.output += tokens.output;
    totalTokens.cache_read += tokens.cache_read;
    totalTokens.cache_write += tokens.cache_write;
    totalCost += costUsd;

    const tool = findToolUse(response);
    let parsed: unknown = null;
    let schemaErrors: ErrorObject[] | null = null;

    if (!tool) {
      // Model declined to call the tool — count as schema-invalid for retry purposes.
      schemaErrors = [
        {
          instancePath: "",
          schemaPath: "",
          keyword: "tool_use",
          params: {},
          message: "Model did not call the record_clinical_extraction tool.",
        } as ErrorObject,
      ];
    } else {
      parsed = tool.input;
      schemaErrors = validate(parsed);
    }

    const log: ExtractAttemptLog = {
      attemptNum: n,
      request: { system, messages: [...messages], tools: [extractTool], model },
      response,
      parsed,
      schemaErrors,
      tokens,
      costUsd,
      latencyMs,
    };
    attempts.push(log);
    opts.onAttempt?.(log);

    if (schemaErrors === null) {
      schemaValid = true;
      prediction = parsed;
      break;
    }

    if (n === maxAttempts) {
      // Out of retries — return the last (invalid) prediction so the evaluator can still score
      // partial fields if it wants (it currently doesn't — schema_invalid is its own metric).
      prediction = parsed;
      schemaValid = false;
      break;
    }

    // Append assistant turn (its tool_use), a synthetic tool_result with the errors, and ask
    // again. The user-feedback message is human-language so the model can reason about fixes.
    if (tool) {
      messages.push({ role: "assistant", content: response.content });
      messages.push({
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: tool.id,
            is_error: true,
            content: `Your previous extraction failed JSON Schema validation:\n${formatErrors(schemaErrors)}\n\nCall the tool again with the fixes applied. Do not invent values to satisfy the schema — leave fields null/empty if the transcript doesn't support them.`,
          },
        ],
      });
    } else {
      messages.push({
        role: "user",
        content:
          "You did not call the record_clinical_extraction tool. Please call it now with the structured extraction.",
      });
    }
  }

  return {
    prediction,
    schemaValid,
    attempts,
    totalTokens,
    totalCostUsd: totalCost,
    totalWallTimeMs: Date.now() - t0,
    promptHash: promptHash({
      system: strategy.system,
      fewShots: strategy.fewShots,
      toolSchema: extractTool.input_schema,
    }),
  };
}
