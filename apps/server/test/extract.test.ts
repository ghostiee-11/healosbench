import { describe, expect, test, beforeEach } from "bun:test";
import Anthropic from "@anthropic-ai/sdk";
import { extractWithRetry, _setAnthropicForTests, getStrategy, promptHash, extractTool } from "@test-evals/llm";

function fakeAnthropic(scripted: Array<() => Anthropic.Message | Promise<Anthropic.Message>>) {
  let call = 0;
  return {
    messages: {
      create: async () => {
        const fn = scripted[call];
        if (!fn) throw new Error(`No scripted response for call ${call}`);
        call++;
        return fn();
      },
    },
  } as unknown as Anthropic;
}

const validPrediction = {
  chief_complaint: "Sore throat for 3 days",
  vitals: { bp: "118/76", hr: 78, temp_f: 99.6, spo2: 98 },
  medications: [
    { name: "Acetaminophen", dose: "500 mg", frequency: "q6h", route: "PO" },
  ],
  diagnoses: [{ description: "Viral upper respiratory infection" }],
  plan: ["Increase fluids"],
  follow_up: { interval_days: 7, reason: "Re-evaluate if symptoms persist" },
};

function toolUseMessage(input: unknown, id = "tu_1"): Anthropic.Message {
  return {
    id: "msg_test",
    type: "message",
    role: "assistant",
    model: "claude-haiku-4-5-20251001",
    stop_reason: "tool_use",
    stop_sequence: null,
    content: [{ type: "tool_use", id, name: extractTool.name, input }],
    usage: {
      input_tokens: 100,
      output_tokens: 50,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 0,
      cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 0 },
      service_tier: "standard",
    } as never,
  } as Anthropic.Message;
}

const minimalSchema = {
  type: "object",
  required: ["chief_complaint", "vitals", "medications", "diagnoses", "plan", "follow_up"],
  properties: {
    chief_complaint: { type: "string", minLength: 1 },
    vitals: { type: "object" },
    medications: { type: "array" },
    diagnoses: { type: "array" },
    plan: { type: "array" },
    follow_up: { type: "object" },
  },
} as const;

describe("extractWithRetry", () => {
  beforeEach(() => _setAnthropicForTests(null));

  test("succeeds on first attempt when schema is valid", async () => {
    _setAnthropicForTests(fakeAnthropic([() => toolUseMessage(validPrediction)]));
    const r = await extractWithRetry({
      strategy: getStrategy("zero_shot"),
      model: "claude-haiku-4-5-20251001",
      transcript: "test",
      jsonSchema: minimalSchema,
    });
    expect(r.schemaValid).toBe(true);
    expect(r.attempts.length).toBe(1);
  });

  test("retries on schema-invalid output, succeeds on attempt 2", async () => {
    const invalid = { chief_complaint: 123 }; // wrong type, missing fields
    _setAnthropicForTests(
      fakeAnthropic([
        () => toolUseMessage(invalid, "tu_1"),
        () => toolUseMessage(validPrediction, "tu_2"),
      ]),
    );
    const r = await extractWithRetry({
      strategy: getStrategy("zero_shot"),
      model: "claude-haiku-4-5-20251001",
      transcript: "test",
      jsonSchema: minimalSchema,
    });
    expect(r.schemaValid).toBe(true);
    expect(r.attempts.length).toBe(2);
    expect(r.attempts[0]?.schemaErrors).not.toBeNull();
    expect(r.attempts[1]?.schemaErrors).toBeNull();
  });

  test("gives up after 3 invalid attempts and returns schemaValid=false", async () => {
    const invalid = { chief_complaint: 123 };
    _setAnthropicForTests(
      fakeAnthropic([
        () => toolUseMessage(invalid),
        () => toolUseMessage(invalid),
        () => toolUseMessage(invalid),
      ]),
    );
    const r = await extractWithRetry({
      strategy: getStrategy("zero_shot"),
      model: "claude-haiku-4-5-20251001",
      transcript: "test",
      jsonSchema: minimalSchema,
    });
    expect(r.schemaValid).toBe(false);
    expect(r.attempts.length).toBe(3);
  });

  test("rate-limit error triggers backoff and retry within the same attempt slot", async () => {
    let invocations = 0;
    const sleeps: number[] = [];
    // Construct a fake error that passes `instanceof Anthropic.APIError` without invoking the
    // (header-strict) constructor. Keeps the test independent of SDK internals.
    const fakeRateLimit = Object.create(Anthropic.APIError.prototype) as Anthropic.APIError;
    Object.assign(fakeRateLimit, { status: 429, message: "rate limited" });

    const client = {
      messages: {
        create: async () => {
          invocations++;
          if (invocations === 1) throw fakeRateLimit;
          return toolUseMessage(validPrediction);
        },
      },
    } as unknown as Anthropic;
    _setAnthropicForTests(client);
    const r = await extractWithRetry({
      strategy: getStrategy("zero_shot"),
      model: "claude-haiku-4-5-20251001",
      transcript: "test",
      jsonSchema: minimalSchema,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });
    expect(r.schemaValid).toBe(true);
    expect(invocations).toBe(2);
    expect(sleeps.length).toBe(1);
    // attempt count should remain 1 since the rate-limited call doesn't consume a retry slot
    expect(r.attempts.length).toBe(1);
  });
});

describe("prompt hash stability", () => {
  test("same prompt content -> same hash; different system text -> different hash", () => {
    const a = promptHash({
      system: "hello",
      fewShots: [{ transcript: "x", gold: { y: 1 } }],
      toolSchema: { type: "object" },
    });
    const aPrime = promptHash({
      system: "hello",
      fewShots: [{ transcript: "x", gold: { y: 1 } }],
      toolSchema: { type: "object" },
    });
    const b = promptHash({
      system: "hello.",
      fewShots: [{ transcript: "x", gold: { y: 1 } }],
      toolSchema: { type: "object" },
    });
    expect(a).toBe(aPrime);
    expect(a).not.toBe(b);
  });

  test("each strategy has a distinct prompt hash", () => {
    const z = promptHash({
      system: getStrategy("zero_shot").system,
      fewShots: getStrategy("zero_shot").fewShots,
      toolSchema: extractTool.input_schema,
    });
    const f = promptHash({
      system: getStrategy("few_shot").system,
      fewShots: getStrategy("few_shot").fewShots,
      toolSchema: extractTool.input_schema,
    });
    const c = promptHash({
      system: getStrategy("cot").system,
      fewShots: getStrategy("cot").fewShots,
      toolSchema: extractTool.input_schema,
    });
    expect(z).not.toBe(f);
    expect(f).not.toBe(c);
    expect(z).not.toBe(c);
  });
});
