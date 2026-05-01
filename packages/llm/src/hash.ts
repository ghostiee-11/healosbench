import { createHash } from "node:crypto";

/**
 * Stable hash of the prompt content (system + few-shots + tool schema).
 * Used to:
 *   1. Pin "prompt v6 vs v7" in the run record (changing one character changes the hash).
 *   2. Idempotency cache key for (strategy, model, prompt_hash, transcript_id).
 */
export function promptHash(parts: {
  system: string;
  fewShots: Array<{ transcript: string; gold: unknown }>;
  toolSchema: unknown;
}): string {
  const stable = JSON.stringify({
    s: parts.system,
    f: parts.fewShots,
    t: parts.toolSchema,
  });
  return createHash("sha256").update(stable).digest("hex").slice(0, 16);
}

export function cacheKey(
  strategy: string,
  model: string,
  hash: string,
  transcriptId: string,
): string {
  return createHash("sha256")
    .update(`${strategy}|${model}|${hash}|${transcriptId}`)
    .digest("hex");
}
