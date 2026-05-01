import { zeroShot } from "./zero-shot";
import { fewShot } from "./few-shot";
import { cot } from "./cot";
import type { Strategy } from "@test-evals/shared";

export interface PromptStrategy {
  name: Strategy;
  /** System prompt, identical across all cases (cacheable). */
  system: string;
  /** Few-shot exemplars, identical across all cases (cacheable). Empty for zero-shot. */
  fewShots: Array<{ transcript: string; gold: unknown }>;
  /**
   * Build the user-message text for a single transcript.
   * For CoT this includes a "think first, then call the tool" instruction.
   */
  userMessage: (transcript: string) => string;
}

export const STRATEGY_REGISTRY: Record<Strategy, PromptStrategy> = {
  zero_shot: zeroShot,
  few_shot: fewShot,
  cot: cot,
};

export function getStrategy(name: Strategy): PromptStrategy {
  const s = STRATEGY_REGISTRY[name];
  if (!s) throw new Error(`Unknown strategy: ${name}`);
  return s;
}

export { zeroShot, fewShot, cot };
