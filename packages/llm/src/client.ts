import Anthropic from "@anthropic-ai/sdk";

let cached: Anthropic | null = null;

export function getAnthropic(apiKey?: string): Anthropic {
  if (cached) return cached;
  const key = apiKey ?? process.env.ANTHROPIC_API_KEY;
  if (!key) throw new Error("ANTHROPIC_API_KEY is not set");
  cached = new Anthropic({ apiKey: key });
  return cached;
}

/** Replace the cached client (used by tests to inject a mock SDK). */
export function _setAnthropicForTests(client: Anthropic | null) {
  cached = client;
}
