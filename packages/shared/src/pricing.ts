/**
 * Per-million-token prices in USD. Public Anthropic pricing for Claude 4.5 / 4.7 family
 * (Haiku 4.5 used as the default for HEALOSBENCH).
 *
 * If a model isn't listed, we fall back to "haiku" rates so cost computation never crashes
 * the runner — the eval still produces useful numbers, just an approximate dollar figure.
 */
export interface ModelPricing {
  inputPerMillion: number;
  outputPerMillion: number;
  cacheReadPerMillion: number;
  cacheWritePerMillion: number; // 5m TTL price
}

export const PRICING: Record<string, ModelPricing> = {
  "claude-haiku-4-5-20251001": {
    inputPerMillion: 1.0,
    outputPerMillion: 5.0,
    cacheReadPerMillion: 0.1,
    cacheWritePerMillion: 1.25,
  },
  "claude-sonnet-4-6-20250929": {
    inputPerMillion: 3.0,
    outputPerMillion: 15.0,
    cacheReadPerMillion: 0.3,
    cacheWritePerMillion: 3.75,
  },
};

const FALLBACK = PRICING["claude-haiku-4-5-20251001"]!;

export function priceFor(model: string): ModelPricing {
  return PRICING[model] ?? FALLBACK;
}

export interface UsageLike {
  input: number;
  output: number;
  cache_read: number;
  cache_write: number;
}

export function computeCost(model: string, u: UsageLike): number {
  const p = priceFor(model);
  return (
    (u.input * p.inputPerMillion) / 1_000_000 +
    (u.output * p.outputPerMillion) / 1_000_000 +
    (u.cache_read * p.cacheReadPerMillion) / 1_000_000 +
    (u.cache_write * p.cacheWritePerMillion) / 1_000_000
  );
}
